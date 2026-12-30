import "server-only";

import { errors, jwtVerify } from "jose";

import type { Arrival } from "@/server/auth/admission";
import {
  EXTERNAL_PROVIDER_ID,
  externalAccountKey,
  getExternalIdentityConfig,
  type ExternalIdentityConfig
} from "@/server/auth/identitySource";
import { PROVIDER_SIGNING_ALGORITHMS, providerKeySet } from "@/server/auth/providerKeys";
import {
  GRANT_CLOCK_TOLERANCE_SECONDS,
  readWorkspaceGrantClaims,
  WORKSPACE_GRANT_COOKIE,
  WORKSPACE_GRANT_TYPE,
  type GrantClaimsResult,
  type WorkspaceGrant,
  type WorkspaceGrantError
} from "@/server/auth/workspaceGrantPolicy";
import { instanceTaskDb, prisma } from "@/server/db/prisma";
import { reportError } from "@/server/telemetry/telemetry";

/**
 * Verifying the provider's workspace creation grant (ADR 0045 § 6) and checking it against this
 * installation. Reads only: the grant is spent where the workspace is created
 * (`src/server/workspaces/grantedWorkspace.ts`).
 */

export type GrantCheck = { ok: true; grant: WorkspaceGrant } | { ok: false; error: WorkspaceGrantError };

/**
 * Verifies a grant's signature against the provider's published keys, its issuer, audience and
 * type, then its claims. A grant is refused in local mode, where grants mean nothing.
 */
export async function verifyWorkspaceGrant(token: string, now = new Date()): Promise<GrantCheck> {
  const config = getExternalIdentityConfig();

  if (!config || token === "") {
    return { ok: false, error: config ? "workspace-grant-required" : "workspace-grant-invalid" };
  }

  return verifyWithConfig(config, token, now);
}

async function verifyWithConfig(config: ExternalIdentityConfig, token: string, now: Date): Promise<GrantCheck> {
  let payload: Record<string, unknown>;

  try {
    const verified = await jwtVerify(token, await providerKeySet(config), {
      issuer: config.issuer,
      audience: config.clientId,
      typ: WORKSPACE_GRANT_TYPE,
      algorithms: PROVIDER_SIGNING_ALGORITHMS,
      clockTolerance: GRANT_CLOCK_TOLERANCE_SECONDS,
      currentDate: now,
      requiredClaims: ["sub", "jti", "iat", "exp"]
    });
    payload = verified.payload;
  } catch (error) {
    if (error instanceof errors.JWTExpired) {
      return { ok: false, error: "workspace-grant-expired" };
    }

    if (!(error instanceof errors.JOSEError)) {
      // The provider could not be asked for its keys: a grant that cannot be checked admits nobody.
      console.error("A workspace grant could not be verified", error instanceof Error ? error.message : error);
      reportError(error);
    }

    return { ok: false, error: "workspace-grant-invalid" };
  }

  return readWorkspaceGrantClaims(payload, Math.floor(now.getTime() / 1000)) satisfies GrantClaimsResult;
}

/**
 * A verified grant checked against this installation: for the person with the provider's `subject`,
 * not spent, and naming a slug no workspace here has. Reads only.
 */
export async function checkWorkspaceGrantFor(token: string, subject: string, now = new Date()): Promise<GrantCheck> {
  const verified = await verifyWorkspaceGrant(token, now);
  return verified.ok ? checkVerifiedGrant(verified.grant, subject) : verified;
}

async function checkVerifiedGrant(grant: WorkspaceGrant, subject: string | null): Promise<GrantCheck> {
  if (!subject || grant.subject !== subject) {
    return { ok: false, error: "workspace-grant-other-person" };
  }

  const [spent, taken] = await Promise.all([
    prisma.spentWorkspaceGrant.findUnique({ where: { jti: grant.jti }, select: { jti: true } }),
    // Whether the address is taken, by whichever workspace: a named read across workspaces (#554).
    instanceTaskDb("workspace-address").workspace.findUnique({ where: { slug: grant.slug }, select: { id: true } })
  ]);

  if (spent) {
    return { ok: false, error: "workspace-grant-spent" };
  }

  if (taken) {
    return { ok: false, error: "workspace-slug-taken" };
  }

  return { ok: true, grant };
}

/**
 * The provider's `sub` of a signed-in user, read from their account row, or null for a user who
 * does not sign in through the provider. A row is keyed by issuer and subject (ADR 0045 § 3).
 */
export async function providerSubjectOf(userId: string): Promise<string | null> {
  const config = getExternalIdentityConfig();

  if (!config) {
    return null;
  }

  const prefix = externalAccountKey(config.issuer, "");
  const accounts = await prisma.account.findMany({
    where: { userId, providerId: EXTERNAL_PROVIDER_ID, accountId: { startsWith: prefix } },
    select: { accountId: true }
  });
  const subject = accounts[0]?.accountId.slice(prefix.length);

  return subject ? subject : null;
}

/** A grant checked for a signed-in user (the creation page and its action). Reads only. */
export async function checkWorkspaceGrantForUser(token: string, userId: string, now = new Date()): Promise<GrantCheck> {
  const verified = await verifyWorkspaceGrant(token, now);
  return verified.ok ? checkVerifiedGrant(verified.grant, await providerSubjectOf(userId)) : verified;
}

/** The grant a request carries in its cookie, or null. */
export function grantFromHeaders(headers: Headers | null): string | null {
  const cookie = headers?.get("cookie");

  if (!cookie) {
    return null;
  }

  for (const part of cookie.split(";")) {
    const index = part.indexOf("=");

    if (index > 0 && part.slice(0, index).trim() === WORKSPACE_GRANT_COOKIE) {
      const value = part.slice(index + 1).trim();
      return value === "" ? null : value;
    }
  }

  return null;
}

/**
 * The grant as a ground for admission (ADR 0045 § 4): a valid grant for this person, presented with
 * this arrival in its cookie. A grant cannot come with an access token, so an arrival without request
 * headers never has one.
 */
export async function hasPresentedWorkspaceGrant(arrival: Arrival): Promise<boolean> {
  const token = grantFromHeaders(arrival.requestHeaders);

  if (!token) {
    return false;
  }

  const config = getExternalIdentityConfig();

  if (!config || arrival.issuer !== config.issuer) {
    return false;
  }

  return (await checkWorkspaceGrantFor(token, arrival.subject)).ok;
}
