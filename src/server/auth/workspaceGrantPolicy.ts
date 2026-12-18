import { decodeJwt } from "jose";

/**
 * The workspace creation grant of external identity mode (ADR 0045 § 6), as pure rules: no Prisma or
 * server infrastructure here, so it is unit-testable and the proxy can read it. Verifying a grant's
 * signature against the provider's keys, and the checks that need the database, are in
 * `workspaceGrant.ts`.
 *
 * A grant is a signed token the provider issues for one person. It fixes the workspace's slug, may
 * carry its name, lives ten minutes at most and is spent once.
 */

/** The grant's header `typ`, so that no other token of the provider passes for one. */
export const WORKSPACE_GRANT_TYPE = "oso-workspace-grant+jwt";

/** The longest a grant may live (`exp` − `iat`). */
export const WORKSPACE_GRANT_MAX_LIFETIME_SECONDS = 10 * 60;

/** How far the provider's clock and the app's may differ. */
export const GRANT_CLOCK_TOLERANCE_SECONDS = 60;

/** The page a grant arrives at, as `?grant=<grant>`. */
export const WORKSPACE_GRANT_PATH = "/workspaces/new";

/** The cookie that holds a grant between its arrival and the workspace's creation. */
export const WORKSPACE_GRANT_COOKIE = "oso_workspace_grant";

/** The longest slug a grant may fix. */
export const WORKSPACE_SLUG_MAX_LENGTH = 63;

/**
 * Why a grant is refused. Each is a domain error code, so the screen, the API and MCP name it alike.
 *
 * - `workspace-grant-required`: no grant was presented;
 * - `workspace-grant-invalid`: signature, issuer, audience, type, a missing claim, a slug of the
 *   wrong shape, or a grant that lives longer than ten minutes;
 * - `workspace-grant-expired`: past its end;
 * - `workspace-grant-other-person`: issued for someone other than the signed-in person;
 * - `workspace-grant-spent`: already used;
 * - `workspace-slug-taken`: the slug names a workspace of this installation already.
 */
export type WorkspaceGrantError =
  | "workspace-grant-required"
  | "workspace-grant-invalid"
  | "workspace-grant-expired"
  | "workspace-grant-other-person"
  | "workspace-grant-spent"
  | "workspace-slug-taken";

/** A grant whose signature and claims have been checked. */
export type WorkspaceGrant = {
  /** The grant's own identifier, spent once. */
  jti: string;
  /** The person it is for, as the provider's `sub`. */
  subject: string;
  slug: string;
  /** The workspace's name, when the provider fixed it; null lets the person choose. */
  name: string | null;
  /** When the grant ends. */
  expiresAt: Date;
};

export type GrantClaimsResult =
  | { ok: true; grant: WorkspaceGrant }
  | { ok: false; error: WorkspaceGrantError };

/** A slug of the shape a grant may fix: lower-case letters and digits, single hyphens between them. */
export function isGrantableWorkspaceSlug(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= WORKSPACE_SLUG_MAX_LENGTH &&
    /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value)
  );
}

/**
 * The claims of a grant whose signature, issuer, audience and type have already been verified,
 * checked against the rest of § 6. `nowSeconds` is the app's clock.
 */
export function readWorkspaceGrantClaims(payload: Record<string, unknown>, nowSeconds: number): GrantClaimsResult {
  const { sub, jti, iat, exp, oso_workspace_slug: slug, oso_workspace_name: name } = payload;

  if (
    typeof sub !== "string" ||
    sub === "" ||
    typeof jti !== "string" ||
    jti === "" ||
    typeof iat !== "number" ||
    typeof exp !== "number" ||
    !Number.isFinite(iat) ||
    !Number.isFinite(exp)
  ) {
    return { ok: false, error: "workspace-grant-invalid" };
  }

  if (exp - iat > WORKSPACE_GRANT_MAX_LIFETIME_SECONDS || exp <= iat) {
    return { ok: false, error: "workspace-grant-invalid" };
  }

  if (exp + GRANT_CLOCK_TOLERANCE_SECONDS < nowSeconds) {
    return { ok: false, error: "workspace-grant-expired" };
  }

  if (!isGrantableWorkspaceSlug(slug)) {
    return { ok: false, error: "workspace-grant-invalid" };
  }

  if (name !== undefined && name !== null && typeof name !== "string") {
    return { ok: false, error: "workspace-grant-invalid" };
  }

  const trimmedName = typeof name === "string" ? name.trim() : "";

  return {
    ok: true,
    grant: {
      jti,
      subject: sub,
      slug,
      name: trimmedName === "" ? null : trimmedName,
      expiresAt: new Date(exp * 1000)
    }
  };
}

/**
 * How long the cookie that holds `token` lives: until the grant ends (with the clock tolerance),
 * never longer than a grant may live. The token is decoded without being verified, only to size the
 * cookie; whatever it says is verified again before it admits anyone or creates anything. A token
 * that cannot be decoded or has already ended is kept for a minute, so the page can say why it is
 * refused.
 */
export function workspaceGrantCookieMaxAge(token: string, nowSeconds: number): number {
  const fallback = GRANT_CLOCK_TOLERANCE_SECONDS;
  let exp: unknown;

  try {
    exp = decodeJwt(token).exp;
  } catch {
    return fallback;
  }

  if (typeof exp !== "number" || !Number.isFinite(exp)) {
    return fallback;
  }

  const remaining = Math.ceil(exp + GRANT_CLOCK_TOLERANCE_SECONDS - nowSeconds);

  if (remaining <= 0) {
    return fallback;
  }

  return Math.min(remaining, WORKSPACE_GRANT_MAX_LIFETIME_SECONDS + GRANT_CLOCK_TOLERANCE_SECONDS);
}

/** The words the screen shows for each refusal. */
export const workspaceGrantErrorCopy: Record<WorkspaceGrantError, string> = {
  "workspace-grant-required":
    "A new workspace is set up through your account at your sign-in provider. Start there, and you will come back here to finish.",
  "workspace-grant-invalid": "This link to create a workspace is not valid. Start again from your account.",
  "workspace-grant-expired": "This link to create a workspace has expired. Start again from your account.",
  "workspace-grant-other-person":
    "This link to create a workspace was issued for another account. Sign in with that account, or start again from yours.",
  "workspace-grant-spent": "This link to create a workspace has already been used. Start again from your account.",
  "workspace-slug-taken":
    "A workspace with this address already exists here. Start again from your account and choose another address."
};

export function isWorkspaceGrantError(code: unknown): code is WorkspaceGrantError {
  return typeof code === "string" && Object.hasOwn(workspaceGrantErrorCopy, code);
}
