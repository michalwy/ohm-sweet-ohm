/**
 * Which identity source this installation has (ADR 0045 § 1): `local` accounts (the default) or one
 * `external` OpenID Connect provider. It is configuration, read once when the process starts; no
 * screen and no database row changes it. A wrong configuration stops the process with a message that
 * names the setting; it never falls back to local.
 *
 * Pure: no Prisma or server infrastructure, so it is unit-testable and the proxy can read it.
 * Everything else asks `getIdentityConfig()` or `isExternalIdentity()`.
 */

export type LocalIdentityConfig = { source: "local" };

export type ExternalIdentityConfig = {
  source: "external";
  /** The provider's issuer address, exactly as configured (`OSO_OIDC_ISSUER`). */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Where a person manages their account at the provider (`OSO_OIDC_ACCOUNT_URL`, § 8). */
  accountUrl: string;
  /** Where *New workspace* leads (`OSO_OIDC_NEW_WORKSPACE_URL`, § 6); null hides the control. */
  newWorkspaceUrl: string | null;
  /** The person's full list of workspaces at the provider (`OSO_OIDC_WORKSPACES_URL`, § 6), if any. */
  workspacesUrl: string | null;
  /**
   * The provider sends mail about a person's feedback reports (`OSO_OIDC_FEEDBACK_MAIL`, #655). The app
   * sends none itself; it only says so on My feedback, with the way to turn it off.
   */
  feedbackMail: boolean;
  /** One more audience accepted on access tokens (`OSO_OIDC_API_AUDIENCE`, § 7). */
  apiAudience: string | null;
  /** The app's public address (`BETTER_AUTH_URL`), without a trailing slash. */
  publicUrl: string;
};

export type IdentityConfig = LocalIdentityConfig | ExternalIdentityConfig;

/** The provider id the sign-in library knows the external provider by (ADR 0045 § 3). */
export const EXTERNAL_PROVIDER_ID = "oidc";

/** How long a session lives in external mode, from sign-in, never extended (ADR 0045 § 5). */
export const EXTERNAL_SESSION_SECONDS = 24 * 60 * 60;

/** Thrown for a configuration the process must not start with. The message names the setting. */
export class IdentityConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IdentityConfigError";
  }
}

type Env = Record<string, string | undefined>;

/** Reads and checks the identity configuration. Throws `IdentityConfigError` when it is wrong. */
export function readIdentityConfig(env: Env): IdentityConfig {
  const source = (env.OSO_IDENTITY_SOURCE ?? "").trim();

  if (source === "" || source === "local") {
    return { source: "local" };
  }

  if (source !== "external") {
    throw new IdentityConfigError(
      `OSO_IDENTITY_SOURCE must be "local" or "external" (or left empty for local), not "${source}".`
    );
  }

  const issuer = required(env, "OSO_OIDC_ISSUER");
  checkAddress("OSO_OIDC_ISSUER", issuer);

  const publicUrl = required(env, "BETTER_AUTH_URL").replace(/\/+$/, "");
  checkWebAddress("BETTER_AUTH_URL", publicUrl);

  const accountUrl = required(env, "OSO_OIDC_ACCOUNT_URL");
  checkWebAddress("OSO_OIDC_ACCOUNT_URL", accountUrl);

  const newWorkspaceUrl = optional(env, "OSO_OIDC_NEW_WORKSPACE_URL");

  if (newWorkspaceUrl) {
    checkWebAddress("OSO_OIDC_NEW_WORKSPACE_URL", newWorkspaceUrl);
  }

  const workspacesUrl = optional(env, "OSO_OIDC_WORKSPACES_URL");

  if (workspacesUrl) {
    checkWebAddress("OSO_OIDC_WORKSPACES_URL", workspacesUrl);
  }

  return {
    source: "external",
    issuer,
    clientId: required(env, "OSO_OIDC_CLIENT_ID"),
    clientSecret: required(env, "OSO_OIDC_CLIENT_SECRET"),
    accountUrl,
    newWorkspaceUrl,
    workspacesUrl,
    feedbackMail: flag(env, "OSO_OIDC_FEEDBACK_MAIL"),
    apiAudience: optional(env, "OSO_OIDC_API_AUDIENCE"),
    publicUrl
  };
}

let cached: IdentityConfig | null = null;

/**
 * The installation's identity configuration, read from the environment the first time it is asked
 * for and kept for the life of the process.
 */
export function getIdentityConfig(): IdentityConfig {
  cached ??= readIdentityConfig(process.env);
  return cached;
}

/** Whether this installation takes identity from an external OpenID Connect provider. */
export function isExternalIdentity(): boolean {
  return getIdentityConfig().source === "external";
}

/** The external configuration, or null in local mode. */
export function getExternalIdentityConfig(): ExternalIdentityConfig | null {
  const config = getIdentityConfig();
  return config.source === "external" ? config : null;
}

/**
 * The key of a person's account row in external mode (ADR 0045 § 3): the issuer, a space and the
 * `sub`. A `sub` is unique only within its issuer, so a row made for one issuer never answers to
 * another. Sign-in and token verification share this one function.
 */
export function externalAccountKey(issuer: string, subject: string): string {
  return `${issuer} ${subject}`;
}

/** The OpenID Connect discovery address of an issuer (Discovery 1.0 § 4). */
export function discoveryUrl(issuer: string): string {
  return `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
}

function required(env: Env, name: string): string {
  const value = optional(env, name);

  if (!value) {
    throw new IdentityConfigError(`${name} is required when OSO_IDENTITY_SOURCE is "external".`);
  }

  return value;
}

function optional(env: Env, name: string): string | null {
  const value = env[name]?.trim();
  return value ? value : null;
}

/** A setting that is on with `1` and off with `0` or nothing; any other value is a mistake. */
function flag(env: Env, name: string): boolean {
  const value = optional(env, name) ?? "0";

  if (value !== "0" && value !== "1") {
    throw new IdentityConfigError(`${name} must be "1" (or left out), not "${value}".`);
  }

  return value === "1";
}

/** An absolute `http` or `https` address. */
function checkWebAddress(name: string, value: string): URL {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new IdentityConfigError(`${name} must be an absolute address, not "${value}".`);
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new IdentityConfigError(`${name} must be an http or https address.`);
  }

  return url;
}

/** The issuer: `https`, or plain `http` on a loopback address only (tests and development). */
function checkAddress(name: string, value: string) {
  const url = checkWebAddress(name, value);

  if (url.protocol === "https:") {
    return;
  }

  if (url.protocol === "http:" && isLoopback(url.hostname)) {
    return;
  }

  throw new IdentityConfigError(`${name} must use https (plain http only on a loopback address).`);
}

function isLoopback(hostname: string) {
  return hostname === "localhost" || hostname === "[::1]" || /^127(\.\d{1,3}){3}$/.test(hostname);
}
