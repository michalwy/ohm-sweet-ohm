import "server-only";

import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";

import {
  CLIENT_METADATA_MAX_BYTES,
  CLIENT_METADATA_TIMEOUT_MS,
  clientMetadataCacheLifetimeMs,
  isSpecialUseAddress,
  parseClientIdUrl,
  parseClientMetadataDocument,
  type ClientMetadata,
  type ClientMetadataError
} from "@/server/oauth/clientMetadataValues";

/**
 * Fetching Client ID Metadata Documents (#358, ADR 0031 as amended), protected against server-side
 * request forgery as the draft's § 10 requires:
 *
 * - only `https`, and never this app's own origin (`parseClientIdUrl`);
 * - the host is resolved first, and **every** address it resolves to must be public
 *   (`isSpecialUseAddress`); the connection then goes to the address that was checked, so a second
 *   DNS answer cannot point it elsewhere;
 * - redirects are not followed, only a 200 is a document, at most 5 KB is read, and the whole fetch
 *   has 5 seconds;
 * - only a valid document is cached, for as long as its `Cache-Control` allows (at most a day).
 */

export type ResolvedAddress = { address: string; family: number };

export type ClientMetadataResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Uint8Array>;
};

function headerValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value.join(", ") : value;
}

/**
 * The network, in one object so the integration suite can stand in for it (`t.mock.method`): the
 * address lookup, and one GET to an address that was already checked.
 */
export const clientMetadataNetwork = {
  async lookup(hostname: string): Promise<ResolvedAddress[]> {
    return dnsLookup(hostname, { all: true, verbatim: true });
  },

  get(url: URL, target: ResolvedAddress, signal: AbortSignal): Promise<ClientMetadataResponse> {
    // The connection goes to the checked address only; the host name still names the server for
    // TLS (SNI and certificate check) and in the Host header.
    const pinned = ((_hostname, options, callback) => {
      if (options?.all) {
        callback(null, [{ address: target.address, family: target.family }]);
      } else {
        callback(null, target.address, target.family);
      }
    }) as LookupFunction;

    return new Promise((resolve, reject) => {
      const request = httpsRequest(
        {
          protocol: "https:",
          hostname: url.hostname.replace(/^\[|\]$/g, ""),
          port: url.port || 443,
          path: `${url.pathname}${url.search}`,
          method: "GET",
          headers: { accept: "application/json", "user-agent": "OhmSweetOhm" },
          lookup: pinned,
          agent: false,
          signal
        },
        (response) => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: response })
      );

      request.on("error", reject);
      request.end();
    });
  }
};

const cache = new Map<string, { metadata: ClientMetadata; expiresAt: number }>();
const CACHE_MAX_ENTRIES = 200;

export type ClientMetadataResult =
  | { ok: true; metadata: ClientMetadata }
  | { ok: false; error: ClientMetadataError };

/**
 * The metadata of the client identified by `clientId`, a client identifier URL: from the cache, or
 * fetched and validated. Never throws.
 */
export async function loadClientMetadata(
  clientId: string,
  baseUrl: string,
  now: number = Date.now()
): Promise<ClientMetadataResult> {
  const url = parseClientIdUrl(clientId, baseUrl);

  if (!url) {
    return { ok: false, error: "client-metadata-forbidden" };
  }

  const cached = cache.get(clientId);

  if (cached && cached.expiresAt > now) {
    return { ok: true, metadata: cached.metadata };
  }

  cache.delete(clientId);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLIENT_METADATA_TIMEOUT_MS);

  try {
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    let addresses: ResolvedAddress[];

    try {
      // An IP address in the URL is checked as it is; a name is resolved first.
      addresses = isIP(hostname)
        ? [{ address: hostname, family: isIP(hostname) }]
        : await withAbort(clientMetadataNetwork.lookup(hostname), controller.signal);
    } catch {
      return { ok: false, error: "client-metadata-unreachable" };
    }

    if (addresses.length === 0 || addresses.some(({ address }) => isSpecialUseAddress(address))) {
      return { ok: false, error: "client-metadata-forbidden" };
    }

    let response: ClientMetadataResponse;
    const chunks: Uint8Array[] = [];
    let size = 0;

    try {
      response = await clientMetadataNetwork.get(url, addresses[0], controller.signal);

      if (response.status !== 200) {
        return { ok: false, error: "client-metadata-unreachable" };
      }

      if (Number(headerValue(response.headers["content-length"]) ?? 0) > CLIENT_METADATA_MAX_BYTES) {
        return { ok: false, error: "client-metadata-invalid" };
      }

      for await (const chunk of response.body) {
        size += chunk.byteLength;

        if (size > CLIENT_METADATA_MAX_BYTES) {
          return { ok: false, error: "client-metadata-invalid" };
        }

        chunks.push(chunk);
      }
    } catch {
      return { ok: false, error: "client-metadata-unreachable" };
    }

    let json: unknown;

    try {
      json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return { ok: false, error: "client-metadata-invalid" };
    }

    const metadata = parseClientMetadataDocument(clientId, json);

    if (!metadata) {
      return { ok: false, error: "client-metadata-invalid" };
    }

    const lifetime = clientMetadataCacheLifetimeMs(headerValue(response.headers["cache-control"]));

    if (lifetime > 0) {
      if (cache.size >= CACHE_MAX_ENTRIES) {
        cache.delete(cache.keys().next().value as string);
      }

      cache.set(clientId, { metadata, expiresAt: now + lifetime });
    }

    return { ok: true, metadata };
  } finally {
    clearTimeout(timer);
    // Ends a response body that was not read to its end (too large, wrong status).
    controller.abort();
  }
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("aborted"));
      return;
    }

    const onAbort = () => reject(new Error("aborted"));

    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
}
