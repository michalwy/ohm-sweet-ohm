import "server-only";

import { betterAuth, type BetterAuthOptions } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, isAPIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { genericOAuth, type GenericOAuthConfig } from "better-auth/plugins/generic-oauth";
import { decodeJwt } from "jose";

import { getAuthSecret } from "@/server/auth/authSecret";
import { checkAdmission, currentArrivalHeaders, releaseStaleEmail, type Arrival } from "@/server/auth/admission";
import { ADMISSION_ERROR_CODES } from "@/server/auth/admissionPolicy";
import {
  discoveryUrl,
  EXTERNAL_PROVIDER_ID,
  EXTERNAL_SESSION_SECONDS,
  externalAccountKey,
  getIdentityConfig,
  type ExternalIdentityConfig
} from "@/server/auth/identitySource";
import { canCreateAccount } from "@/server/auth/registration";
import { hasClaimedInvitation } from "@/server/auth/signUpInvitations";
import { prisma } from "@/server/db/prisma";
import { acceptInvitationsOnArrival } from "@/server/members/workspaceInvitations";
import { reportError } from "@/server/telemetry/telemetry";

/**
 * The sign-in library (ADR 0006), configured when the process starts for the installation's identity
 * source (ADR 0045 § 10). Local mode's configuration is as it always was; external mode signs people
 * in through one OpenID Connect provider and keeps no credentials of its own.
 */

const identity = getIdentityConfig();
const external = identity.source === "external" ? identity : null;

const sharedOptions = {
  baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
  secret: getAuthSecret(),
  database: prismaAdapter(prisma, {
    provider: "postgresql"
  }),
  user: {
    modelName: "User"
  },
  session: {
    modelName: "Session"
  },
  account: {
    modelName: "Account"
  },
  verification: {
    modelName: "Verification"
  },
  // Better Auth's own limits (on in production) are counted in the database, so every copy of the
  // app counts the same requests (#550, ADR 0046); its default is the process's memory.
  rateLimit: {
    storage: "database",
    modelName: "RateLimit"
  },
  onAPIError: {
    // What the library would log itself without this; a refusal is no error of ours.
    onError: (error) => {
      if (!isAPIError(error) || error.status === "INTERNAL_SERVER_ERROR") {
        console.error("Unexpected error in the sign-in library", error);
        reportError(error, { route: "/api/auth/[...all]" });
      }
    }
  }
} satisfies BetterAuthOptions;

/** A deleted account (#513) gets no session, whatever way of signing in asked for one. */
const refuseDeletedAccountSession = async (session: { userId: string }) => {
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { deletedAt: true } });

  if (user?.deletedAt) {
    throw new APIError("FORBIDDEN", { message: "This account is deleted." });
  }
};

const localOptions = {
  ...sharedOptions,
  emailAndPassword: {
    enabled: true
  },
  databaseHooks: {
    user: {
      create: {
        // Registration is closed by default (#323); this guards the sign-up API as well as the page.
        // A sign-up the page runs for a claimed invitation (#439, or a workspace invitation link,
        // #58) is let through.
        before: async () => {
          if (!hasClaimedInvitation() && !(await canCreateAccount())) {
            throw new APIError("FORBIDDEN", { message: "Registration is closed." });
          }
        }
      }
    },
    session: {
      create: {
        // The sign-in page answers this as it answers a wrong password.
        before: refuseDeletedAccountSession
      }
    }
  },
  plugins: [nextCookies()]
} satisfies BetterAuthOptions;

/**
 * The library's endpoints that external mode switches off (ADR 0045 § 5): passwords, registration,
 * changing an account's email or name, deleting it, linking or unlinking a provider, and the
 * provider's tokens. `/sign-in/social` is not served either: a sign-in starts only at
 * `/sign-in/start`, which asks the library itself, so no caller chooses the provider, the return
 * address or a sign-in by a bare ID token.
 */
export const EXTERNAL_DISABLED_PATHS = [
  "/sign-in/email",
  "/sign-in/social",
  "/sign-up/email",
  "/request-password-reset",
  "/reset-password",
  "/verify-password",
  "/send-verification-email",
  "/verify-email",
  "/change-email",
  "/change-password",
  "/update-user",
  "/delete-user",
  "/delete-user/callback",
  "/link-social",
  "/unlink-account",
  "/get-access-token",
  "/refresh-token",
  "/account-info"
];

function externalProviderConfig(config: ExternalIdentityConfig): GenericOAuthConfig {
  return {
    providerId: EXTERNAL_PROVIDER_ID,
    discoveryUrl: discoveryUrl(config.issuer),
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    scopes: ["openid", "email", "profile"],
    pkce: true,
    // No provider is registered whose ID tokens cannot be verified against its published keys.
    requireIdTokenVerification: true,
    // The row follows the provider at every sign-in (§ 3).
    overrideUserInfo: true,
    postLogoutRedirectURI: "/signed-out",
    accountSubject: ({ profile }) => externalAccountKey(config.issuer, String(profile.sub ?? "")),
    // Runs after the library has verified the ID token's signature, issuer, audience and nonce.
    getUserInfo: async (tokens) => {
      const arrival = arrivalFromIdToken(config, tokens.idToken);

      if (!arrival) {
        return null;
      }

      // The admission rule runs here first, so that a refused person causes no write at all (the
      // stale address step below writes), and again in the library's gate before a row or a
      // session is made.
      const decision = await checkAdmission(arrival);

      if (!decision.admitted) {
        throw refusalRedirect(ADMISSION_ERROR_CODES[decision.reason]);
      }

      // Before the library looks the person up by email, an address a stale row still holds is
      // freed (§ 3, § External facts).
      await releaseStaleEmail(arrival);

      return {
        id: arrival.subject,
        sub: arrival.subject,
        email: arrival.email ?? undefined,
        emailVerified: arrival.emailVerified,
        name: arrival.name
      };
    }
  };
}

type ArrivalWithName = Arrival & { name: string | undefined };

/**
 * Who arrives, from an ID token the library has already verified. Null when there is no ID token or
 * it lacks what the app requires (§ 2), which the library shows as a failed sign-in.
 */
function arrivalFromIdToken(config: ExternalIdentityConfig, idToken: string | undefined): ArrivalWithName | null {
  if (!idToken) {
    return null;
  }

  const claims = decodeJwt(idToken);

  if (claims.iss !== config.issuer || typeof claims.sub !== "string" || claims.sub === "") {
    return null;
  }

  const email = typeof claims.email === "string" && claims.email.trim() ? claims.email.trim().toLowerCase() : null;
  const name = typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : undefined;

  return {
    issuer: config.issuer,
    subject: claims.sub,
    email,
    emailVerified: claims.email_verified === true,
    name,
    requestHeaders: currentArrivalHeaders()
  };
}

/**
 * A redirect to the refusal page, thrown from inside the library's callback; the same address the
 * library's own error redirect builds from the sign-in's `errorCallbackURL`.
 */
function refusalRedirect(code: string) {
  const location = `/sign-in/refused?error=${encodeURIComponent(code)}`;
  return new APIError("FOUND", undefined, new Headers({ location }));
}

function externalOptions(config: ExternalIdentityConfig) {
  return {
    ...sharedOptions,
    baseURL: config.publicUrl,
    emailAndPassword: {
      enabled: false
    },
    disabledPaths: EXTERNAL_DISABLED_PATHS,
    user: {
      ...sharedOptions.user,
      // The library's gate before a row is created and at each returning sign-in (§ 4). It fails
      // closed: a thrown error refuses too.
      validateUserInfo: async ({ source }) => {
        if (source.method !== "oauth" || source.oauth?.providerId !== EXTERNAL_PROVIDER_ID) {
          return { error: ADMISSION_ERROR_CODES["no-access"] };
        }

        if (source.action !== "create-user" && source.action !== "sign-in") {
          return { error: ADMISSION_ERROR_CODES["no-access"] };
        }

        const profile = source.oauth.profile ?? {};
        const subject = typeof profile.sub === "string" ? profile.sub : "";

        if (!subject) {
          return { error: ADMISSION_ERROR_CODES["no-access"] };
        }

        const decision = await checkAdmission({
          issuer: config.issuer,
          subject,
          email: typeof profile.email === "string" ? profile.email : null,
          emailVerified: profile.emailVerified === true,
          requestHeaders: currentArrivalHeaders()
        });

        return decision.admitted ? undefined : { error: ADMISSION_ERROR_CODES[decision.reason] };
      }
    },
    session: {
      ...sharedOptions.session,
      // A day from sign-in, never extended: the app hears nothing from the provider between
      // sign-ins (§ 5).
      expiresIn: EXTERNAL_SESSION_SECONDS,
      disableSessionRefresh: true
    },
    account: {
      ...sharedOptions.account,
      // A row is found by issuer and subject and never by email (§ 3).
      accountLinking: {
        enabled: false
      }
    },
    databaseHooks: {
      session: {
        create: {
          before: refuseDeletedAccountSession,
          // A person admitted because of a workspace invitation becomes a member at this arrival
          // (#58, ADR 0045 § 4). A failure leaves the invitation on the workspace picker; it never
          // undoes the sign-in.
          after: async (session) => {
            try {
              await acceptInvitationsOnArrival(session.userId);
            } catch (error) {
              console.error("Workspace invitations could not be accepted at sign-in", error);
              reportError(error);
            }
          }
        }
      }
    },
    plugins: [genericOAuth({ config: [externalProviderConfig(config)] }), nextCookies()]
  } satisfies BetterAuthOptions;
}

export const auth = betterAuth<BetterAuthOptions>(external ? externalOptions(external) : localOptions);

/**
 * The session of a page, a read or a save, **never renewed here** (#702, ADR 0051 point 8). A renewal writes a cookie,
 * and in a server action Next.js takes that for a change of the page: one from before an update then loads again in
 * full, over whatever was typed. The page asks for the renewal itself, by a plain call (`page-renewal-provider.tsx`).
 */
export function readSession(headers: Headers) {
  return auth.api.getSession({ headers, query: { disableRefresh: true } });
}

const PROVIDER_RETRY_MS = 30_000;
let lastProviderAttempt = 0;

/**
 * Whether the external provider is known to the sign-in library, trying again to read its discovery
 * document when it is not (ADR 0045 § 5). The library reads discovery once, when the process starts,
 * and leaves the provider out for the life of the process when that read fails; this registers it
 * once the provider answers, so that sign-in recovers by itself. At most one attempt in 30 seconds.
 */
export async function ensureExternalProvider(): Promise<boolean> {
  if (!external) {
    return false;
  }

  const context = await auth.$context;

  if (context.socialProviders.some((provider) => provider.id === EXTERNAL_PROVIDER_ID)) {
    return true;
  }

  const now = Date.now();

  if (now - lastProviderAttempt < PROVIDER_RETRY_MS) {
    return false;
  }

  lastProviderAttempt = now;

  const plugin = genericOAuth({ config: [externalProviderConfig(external)] });
  const result = await plugin.init?.(context);
  const provider = result?.context?.socialProviders?.find(({ id }) => id === EXTERNAL_PROVIDER_ID);

  if (!provider) {
    return false;
  }

  if (!context.socialProviders.some(({ id }) => id === EXTERNAL_PROVIDER_ID)) {
    context.socialProviders.push(provider);
  }

  return true;
}

/** The provider's sign-out address for a person with no session here (*Use another account*). */
export async function externalEndSessionUrl(): Promise<string | null> {
  if (!external || !(await ensureExternalProvider())) {
    return null;
  }

  const context = await auth.$context;
  const provider = context.socialProviders.find(({ id }) => id === EXTERNAL_PROVIDER_ID);
  const url = await provider?.createEndSessionURL?.({ postLogoutRedirectURI: "/signed-out" });

  return url ? url.toString() : null;
}
