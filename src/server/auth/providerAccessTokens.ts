import "server-only";

import { jwtVerify } from "jose";

import type { User } from "@/generated/prisma/client";
import { openScopedConnection, type ScopedConnection } from "@/server/access-control/workspaceScope";
import { resolveApiTokenPermissions } from "@/server/api-tokens/apiTokenPermissions";
import { checkAdmission, releaseStaleEmail, type Arrival } from "@/server/auth/admission";
import {
  EXTERNAL_PROVIDER_ID,
  externalAccountKey,
  getExternalIdentityConfig,
  type ExternalIdentityConfig
} from "@/server/auth/identitySource";
import { PROVIDER_SIGNING_ALGORITHMS, providerKeySet } from "@/server/auth/providerKeys";
import {
  ACCESS_TOKEN_TYPE,
  acceptedAudiences,
  PROVIDER_TOKEN_CLOCK_TOLERANCE_SECONDS,
  PROVIDER_TOKEN_MAX_LENGTH,
  readProviderTokenClaims,
  type ProviderTokenClaims,
  type TokenSurface
} from "@/server/auth/providerTokenPolicy";
import { prisma, userDb } from "@/server/db/prisma";
import { acceptInvitationsOnArrival } from "@/server/members/workspaceInvitations";

/**
 * The provider's access tokens as the credential of MCP and the REST API in external identity mode
 * (ADR 0045 § 7). A token is checked without a call to the provider per token: its signature
 * against the provider's published keys (`providerKeys.ts`), then its issuer, audience, type, life
 * and claims (`providerTokenPolicy.ts`).
 *
 * It then becomes a scoped connection of ADR 0032 § 3, exactly like a connected app's grant or a
 * personal API token (`workspaceScope.ts`): its user is the row found by issuer and `sub`, its scope
 * the workspaces it names (or all of them), its permission set the access level's preset, and every
 * call acts in exactly one workspace with that set intersected with the person's roles there. The
 * app keeps nothing per token.
 */

/**
 * The connection of a provider's access token presented to `surface`; null for anything that is
 * not a valid token for it, for a deleted account and for a person the admission rule refuses. A
 * token whose scope reaches no active workspace of its person is a valid one that reaches none: each
 * call that needs a workspace says why (#586). Null in local mode.
 */
export async function resolveProviderTokenConnection(
  token: string,
  surface: TokenSurface,
  now: Date = new Date()
): Promise<ScopedConnection | null> {
  const config = getExternalIdentityConfig();

  if (!config || token.length > PROVIDER_TOKEN_MAX_LENGTH) {
    return null;
  }

  const claims = await verifyProviderToken(config, token, surface, now);

  if (!claims) {
    return null;
  }

  const user = await findTokenPerson(config, claims);

  if (!user) {
    return null;
  }

  const connection = await openTokenConnection(user, claims);

  if (connection.reachable.length > 0) {
    return connection;
  }

  // A person with no membership left joins what they are invited to, as at a sign-in (#58,
  // ADR 0045 § 4); someone who is still a member somewhere accepts on the workspace picker instead.
  await acceptInvitationsOnArrival(user.id);

  return openTokenConnection(user, claims);
}

/** The token's claims once its signature and every rule of § 7 hold; null otherwise. */
async function verifyProviderToken(
  config: ExternalIdentityConfig,
  token: string,
  surface: TokenSurface,
  now: Date
): Promise<ProviderTokenClaims | null> {
  try {
    const { payload } = await jwtVerify(token, await providerKeySet(config), {
      issuer: config.issuer,
      audience: acceptedAudiences(config, surface),
      typ: ACCESS_TOKEN_TYPE,
      algorithms: PROVIDER_SIGNING_ALGORITHMS,
      clockTolerance: PROVIDER_TOKEN_CLOCK_TOLERANCE_SECONDS,
      currentDate: now,
      requiredClaims: ["sub", "iat", "exp"]
    });

    return readProviderTokenClaims(payload, Math.floor(now.getTime() / 1000));
  } catch {
    // Not a valid token, or the provider's keys could not be read: refused alike. Keys already
    // fetched keep being used while the provider is away (`providerKeys.ts`).
    return null;
  }
}

/**
 * The person behind a token: the row found by issuer and `sub` (ADR 0045 § 3), never by email.
 * A deleted row is refused. Without a row, the admission rule applies as at a first sign-in
 * (§ 4): an invitation for the token's verified email is the only ground a token can bring, and a
 * person it refuses gets no row.
 */
async function findTokenPerson(config: ExternalIdentityConfig, claims: ProviderTokenClaims): Promise<User | null> {
  const key = externalAccountKey(config.issuer, claims.subject);
  const account = await prisma.account.findUnique({
    where: { providerId_accountId: { providerId: EXTERNAL_PROVIDER_ID, accountId: key } },
    select: { user: true }
  });

  if (account) {
    return account.user.deletedAt ? null : followProvider(config, account.user, claims);
  }

  const arrival: Arrival = {
    issuer: config.issuer,
    subject: claims.subject,
    email: claims.email,
    emailVerified: claims.emailVerified,
    // A grant arrives only in the browser: a token never brings one.
    requestHeaders: null
  };
  const decision = await checkAdmission(arrival);

  if (!decision.admitted || !claims.email) {
    return null;
  }

  await releaseStaleEmail(arrival);

  try {
    return await prisma.user.create({
      data: {
        email: claims.email,
        emailVerified: true,
        name: claims.name,
        accounts: { create: { providerId: EXTERNAL_PROVIDER_ID, accountId: key } }
      }
    });
  } catch (error) {
    if (!isUniqueViolation(error)) {
      throw error;
    }

    // Two first arrivals of one person at the same moment: the other one made the row.
    const made = await prisma.account.findUnique({
      where: { providerId_accountId: { providerId: EXTERNAL_PROVIDER_ID, accountId: key } },
      select: { user: true }
    });

    return made && !made.user.deletedAt ? made.user : null;
  }
}

/**
 * The row follows the provider (ADR 0045 § 3): a token that carries a verified email or a name
 * different from the row's overwrites them, freeing the address from a stale row first. An address
 * the token does not report as verified changes nothing. A write that fails (the address is held by
 * a row that does not sign in through the provider) leaves the row as it was and the call goes on.
 */
async function followProvider(config: ExternalIdentityConfig, user: User, claims: ProviderTokenClaims): Promise<User> {
  const email = claims.emailVerified && claims.email !== user.email ? claims.email : null;
  const name = claims.name !== null && claims.name !== user.name ? claims.name : null;

  if (!email && !name) {
    return user;
  }

  try {
    if (email) {
      await releaseStaleEmail({
        issuer: config.issuer,
        subject: claims.subject,
        email,
        emailVerified: true,
        requestHeaders: null
      });
    }

    return await prisma.user.update({
      where: { id: user.id },
      data: {
        ...(email ? { email, emailVerified: true } : {}),
        ...(name ? { name } : {})
      }
    });
  } catch (error) {
    if (!isUniqueViolation(error)) {
      throw error;
    }

    return user;
  }
}

/** The token as a scoped connection of ADR 0032 § 3. */
async function openTokenConnection(user: User, claims: ProviderTokenClaims): Promise<ScopedConnection> {
  return openScopedConnection({
    user,
    permissions: resolveApiTokenPermissions(claims.access, []),
    allWorkspaces: claims.allWorkspaces,
    workspaceIds: claims.allWorkspaces ? [] : await memberWorkspaceIds(user.id, claims.workspaceSlugs)
  });
}

/**
 * The workspaces the slugs name among the person's own. A slug that names no workspace of the
 * person adds nothing and breaks nothing.
 */
async function memberWorkspaceIds(userId: string, slugs: readonly string[]): Promise<string[]> {
  const memberships = await userDb(userId).workspaceMember.findMany({
    where: { userId, workspace: { slug: { in: [...slugs] } } },
    select: { workspaceId: true }
  });

  return memberships.map(({ workspaceId }) => workspaceId);
}

function isUniqueViolation(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}
