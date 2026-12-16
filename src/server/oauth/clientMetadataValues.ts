import { BlockList, isIP } from "node:net";

import { isAllowedRedirectUri, normalizeBaseUrl } from "@/server/oauth/oauthValues";

/**
 * The pure pieces of Client ID Metadata Documents (#358, ADR 0031 as amended): a client that has
 * never registered identifies itself by an `https` URL, its **client identifier URL**, where it
 * publishes its metadata as JSON (draft-ietf-oauth-client-id-metadata-document, the MCP
 * authorization specification of 2026-07-28). The authorization server fetches that document while
 * a signed-in user looks at the consent screen; nothing is stored before the user approves.
 *
 * No Prisma, no network: the fetch is `clientMetadataFetch.ts`. Unit tests load this file.
 */

/** The most the server reads of a document; the specification recommends 5 kilobytes. */
export const CLIENT_METADATA_MAX_BYTES = 5 * 1024;
/** The whole fetch — address lookup, connection and body — must finish within this. */
export const CLIENT_METADATA_TIMEOUT_MS = 5_000;
/** A valid document is kept this long when its response says nothing about caching. */
export const CLIENT_METADATA_DEFAULT_CACHE_MS = 5 * 60 * 1000;
/** …and never longer than this, whatever the response says. */
export const CLIENT_METADATA_MAX_CACHE_MS = 24 * 60 * 60 * 1000;

const CLIENT_ID_URL_MAX_LENGTH = 2000;
const CLIENT_NAME_MAX_LENGTH = 200;

/**
 * Why a client identified by a metadata document is refused. Each is a consent-screen error code:
 * the browser is never sent back to such a client, since its return address is not trusted.
 *
 * - `client-metadata-forbidden`: the URL is not a valid client identifier URL, or it points at an
 *   address the app must not fetch (this app itself, a private network, loopback, …).
 * - `client-metadata-unreachable`: the document could not be fetched (network error, timeout, any
 *   status but 200 — redirects are not followed).
 * - `client-metadata-invalid`: it was fetched but cannot be used (too large, not JSON, `client_id`
 *   not its own URL, a shared secret, no usable return address, …).
 */
export type ClientMetadataError =
  | "client-metadata-forbidden"
  | "client-metadata-unreachable"
  | "client-metadata-invalid";

/** What the authorization server keeps of a valid document. */
export type ClientMetadata = {
  clientId: string;
  /** The document's `client_name`, else the URL's host. Self-asserted: show the host beside it. */
  name: string;
  /** The URL's host, shown on the consent screen as the app's identity. */
  host: string;
  /** The `redirect_uris` this server accepts (https, or http on loopback); never empty. */
  redirectUris: string[];
};

/**
 * Whether a `client_id` is URL-shaped, so it names a metadata document rather than a registered
 * client (`osoci_…`). An `http://` one is URL-shaped too, and is then refused, never fetched.
 */
export function isClientIdUrlForm(clientId: string | null | undefined): clientId is string {
  return typeof clientId === "string" && /^https?:\/\//i.test(clientId);
}

/**
 * Checks a client identifier URL (the draft's § 2): `https`, no userinfo, a path other than `/`, no
 * dot segments, no fragment; a port is allowed. It must also already be in its normalized form
 * (`new URL(value).href === value`), so the document's `client_id` is compared, as the draft
 * requires, by simple string comparison with exactly the URL that was fetched. An identifier on
 * this app's own origin is refused: no client document is served here, and the app never fetches
 * itself.
 */
export function parseClientIdUrl(value: string, baseUrl: string): URL | null {
  if (value.length > CLIENT_ID_URL_MAX_LENGTH) {
    return null;
  }

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (
    url.href !== value ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    value.includes("#") ||
    url.pathname === "/" ||
    url.pathname.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    return null;
  }

  if (url.origin === new URL(normalizeBaseUrl(baseUrl)).origin) {
    return null;
  }

  return url;
}

// --- Addresses the app must not fetch (special-use addresses, RFC 6890 and its updates) ---------

const specialUseIpv4 = new BlockList();

for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // shared address space (carrier-grade NAT)
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata services
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.31.196.0", 24], // AS112
  ["192.52.193.0", 24], // AMT
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["192.175.48.0", 24], // AS112 direct delegation
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4] // reserved, and the limited broadcast address
] as const) {
  specialUseIpv4.addSubnet(network, prefix, "ipv4");
}

/** IPv6 global unicast; everything outside it (loopback, link-local, unique-local, mapped IPv4, …) is special-use. */
const globalUnicastIpv6 = new BlockList();
globalUnicastIpv6.addSubnet("2000::", 3, "ipv6");

const specialUseIpv6 = new BlockList();

for (const [network, prefix] of [
  ["2001::", 23], // IETF protocol assignments, Teredo included
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4
  ["3fff::", 20] // documentation
] as const) {
  specialUseIpv6.addSubnet(network, prefix, "ipv6");
}

/**
 * Whether an IP address is one the app must never fetch a client document from: anything but a
 * public unicast address. Not an IP address at all counts as special-use too.
 */
export function isSpecialUseAddress(address: string) {
  const version = isIP(address);

  if (version === 4) {
    return specialUseIpv4.check(address, "ipv4");
  }

  if (version === 6) {
    return !globalUnicastIpv6.check(address, "ipv6") || specialUseIpv6.check(address, "ipv6");
  }

  return true;
}

// --- The document ------------------------------------------------------------------------------

/** Token endpoint authentication based on a shared secret: never in a public document (the draft's § 3.1). */
const SHARED_SECRET_AUTH_METHODS = ["client_secret_post", "client_secret_basic", "client_secret_jwt"];

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * Validates a fetched document for `clientId` and returns what the server keeps of it, or `null`
 * for an unusable one. Only public clients are accepted — token endpoint method `none`, PKCE
 * protecting the code — since a document cannot carry a secret and this server has no
 * `private_key_jwt`. Return addresses this server would not accept from a registering client are
 * left out rather than refusing the whole document, which other servers read too.
 */
export function parseClientMetadataDocument(clientId: string, raw: unknown): ClientMetadata | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }

  const document = raw as Record<string, unknown>;

  if (document.client_id !== clientId) {
    return null;
  }

  if ("client_secret" in document || "client_secret_expires_at" in document) {
    return null;
  }

  // The draft's § 4: `token_endpoint_auth_methods_supported` wins; the singular property is read
  // when it is absent; with neither, the method is `none` (never RFC 7591's default).
  const supported = document.token_endpoint_auth_methods_supported;
  const single = document.token_endpoint_auth_method;

  if (supported !== undefined && !isStringArray(supported)) {
    return null;
  }

  if (single !== undefined && typeof single !== "string") {
    return null;
  }

  if (supported && single !== undefined && !supported.includes(single)) {
    return null;
  }

  const methods = supported ?? (single !== undefined ? [single] : ["none"]);

  if (methods.some((method) => SHARED_SECRET_AUTH_METHODS.includes(method)) || !methods.includes("none")) {
    return null;
  }

  const grantTypes = document.grant_types ?? ["authorization_code"];
  const responseTypes = document.response_types ?? ["code"];

  if (
    !isStringArray(grantTypes) ||
    !grantTypes.includes("authorization_code") ||
    !isStringArray(responseTypes) ||
    !responseTypes.includes("code")
  ) {
    return null;
  }

  if (!isStringArray(document.redirect_uris)) {
    return null;
  }

  const redirectUris = [...new Set(document.redirect_uris.filter((uri) => isAllowedRedirectUri(uri)))];

  if (redirectUris.length === 0) {
    return null;
  }

  const host = new URL(clientId).host;
  const rawName = typeof document.client_name === "string" ? document.client_name.trim() : "";

  return {
    clientId,
    name: (rawName || host).slice(0, CLIENT_NAME_MAX_LENGTH),
    host,
    redirectUris
  };
}

/**
 * How long a valid document may be reused (RFC 9111): `no-store` or `no-cache` → not at all;
 * `max-age` → that long, at most a day; nothing said → five minutes.
 */
export function clientMetadataCacheLifetimeMs(cacheControl: string | null | undefined) {
  const directives = (cacheControl ?? "")
    .toLowerCase()
    .split(",")
    .map((directive) => directive.trim());

  if (directives.some((directive) => directive === "no-store" || directive === "no-cache")) {
    return 0;
  }

  const maxAge = directives.find((directive) => directive.startsWith("max-age="));

  if (maxAge) {
    const seconds = Number(maxAge.slice("max-age=".length).replace(/^"|"$/g, ""));

    return Number.isFinite(seconds) && seconds > 0
      ? Math.min(seconds * 1000, CLIENT_METADATA_MAX_CACHE_MS)
      : 0;
  }

  return CLIENT_METADATA_DEFAULT_CACHE_MS;
}
