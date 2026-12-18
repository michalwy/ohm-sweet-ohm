import type { ExternalIdentityConfig } from "./identitySource";

/**
 * The provider's access tokens for MCP and the REST API in external identity mode (ADR 0045 § 7),
 * as pure rules: no Prisma or server infrastructure here, so they are unit-testable. Verifying a
 * token's signature against the provider's keys, and finding the person behind it, are in
 * `providerAccessTokens.ts`.
 *
 * A token is a JWT access token after RFC 9068. It names the person (`sub`), the workspaces it
 * reaches (`oso_workspaces`: `"*"` or a list of slugs) and the access level (`oso_access`), and lives
 * an hour at most.
 */

/** The header `typ` of an access token (RFC 9068 § 2.1). An ID token or a grant is never one. */
export const ACCESS_TOKEN_TYPE = "at+jwt";

/** The longest a token may live (`exp` − `iat`), whatever its `exp` says. */
export const PROVIDER_TOKEN_MAX_LIFETIME_SECONDS = 60 * 60;

/** How far the provider's clock and the app's may differ. */
export const PROVIDER_TOKEN_CLOCK_TOLERANCE_SECONDS = 60;

/** A bearer value longer than this is not read at all. */
export const PROVIDER_TOKEN_MAX_LENGTH = 16 * 1024;

/** The most workspace slugs a token may name. */
export const PROVIDER_TOKEN_MAX_WORKSPACES = 1000;

/** The access levels a token may carry: the presets of ADR 0031. */
export const PROVIDER_TOKEN_ACCESS_LEVELS = ["read-only", "read-write"] as const;

export type ProviderTokenAccess = (typeof PROVIDER_TOKEN_ACCESS_LEVELS)[number];

/** The surface a token is presented to; each has its own audience. */
export type TokenSurface = "mcp" | "api";

/** The address of a surface: what a token for it carries in `aud` (RFC 8707). */
export function surfaceResource(publicUrl: string, surface: TokenSurface): string {
  const base = publicUrl.replace(/\/+$/, "");
  return surface === "mcp" ? `${base}/api/mcp` : `${base}/api/v1`;
}

/**
 * The audiences a token presented to `surface` may carry, any one being enough: the surface's own
 * address and, when configured, `OSO_OIDC_API_AUDIENCE`, accepted on both surfaces.
 */
export function acceptedAudiences(
  config: Pick<ExternalIdentityConfig, "publicUrl" | "apiAudience">,
  surface: TokenSurface
): string[] {
  return [surfaceResource(config.publicUrl, surface), ...(config.apiAudience ? [config.apiAudience] : [])];
}

/** What a verified token says, once its claims passed the rules below. */
export type ProviderTokenClaims = {
  subject: string;
  /** True for `"*"`: every workspace the person is a member of when the call is made. */
  allWorkspaces: boolean;
  /** The slugs named, when not `allWorkspaces`. */
  workspaceSlugs: string[];
  access: ProviderTokenAccess;
  /** The reported email, lower-cased; null when the token carries none. */
  email: string | null;
  emailVerified: boolean;
  /** The reported name; null when the token carries none. */
  name: string | null;
};

/**
 * The claims of a token whose signature, issuer, audience, type and `exp` were already verified,
 * checked against the rest of ADR 0045 § 7: a `sub`, an `iat` not in the future, a life of one hour
 * at most, a workspace scope and an access level. Null when any of them fails; the caller answers
 * that like any other invalid token, without saying which check failed.
 */
export function readProviderTokenClaims(
  payload: Record<string, unknown>,
  nowSeconds: number
): ProviderTokenClaims | null {
  const { sub, iat, exp } = payload;

  if (typeof sub !== "string" || sub === "") {
    return null;
  }

  if (typeof iat !== "number" || typeof exp !== "number" || !Number.isFinite(iat) || !Number.isFinite(exp)) {
    return null;
  }

  if (exp - iat > PROVIDER_TOKEN_MAX_LIFETIME_SECONDS || iat > nowSeconds + PROVIDER_TOKEN_CLOCK_TOLERANCE_SECONDS) {
    return null;
  }

  const access = payload.oso_access;

  if (!(PROVIDER_TOKEN_ACCESS_LEVELS as readonly unknown[]).includes(access)) {
    return null;
  }

  const scope = readWorkspaceScope(payload.oso_workspaces);

  if (!scope) {
    return null;
  }

  const email = typeof payload.email === "string" && payload.email.trim() ? payload.email.trim().toLowerCase() : null;
  const name = typeof payload.name === "string" && payload.name.trim() ? payload.name.trim() : null;

  return {
    subject: sub,
    ...scope,
    access: access as ProviderTokenAccess,
    email,
    emailVerified: email !== null && payload.email_verified === true,
    name
  };
}

function readWorkspaceScope(value: unknown): Pick<ProviderTokenClaims, "allWorkspaces" | "workspaceSlugs"> | null {
  if (value === "*") {
    return { allWorkspaces: true, workspaceSlugs: [] };
  }

  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > PROVIDER_TOKEN_MAX_WORKSPACES ||
    value.some((slug) => typeof slug !== "string" || slug === "")
  ) {
    return null;
  }

  return { allWorkspaces: false, workspaceSlugs: [...new Set(value as string[])] };
}
