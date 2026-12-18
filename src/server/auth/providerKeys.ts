import "server-only";

import { createRemoteJWKSet, type JWTVerifyGetKey } from "jose";

import { discoveryUrl, type ExternalIdentityConfig } from "@/server/auth/identitySource";

/**
 * The external provider's published signing keys (ADR 0045 § 6, § 7), for verifying what the
 * provider signs without a call to it per token: the address of its keys comes from its discovery
 * document, the keys are kept for ten minutes, and a token that names a key the app does not have
 * makes it fetch them again at once, though never more than once in 30 seconds.
 */

const KEY_CACHE_MS = 10 * 60 * 1000;
const KEY_REFETCH_COOLDOWN_MS = 30 * 1000;
const FETCH_TIMEOUT_MS = 5 * 1000;

/** The algorithms a provider may sign with; never `none`, never a shared secret. */
export const PROVIDER_SIGNING_ALGORITHMS = ["RS256", "PS256", "ES256", "EdDSA"];

/** Thrown when the provider's discovery document cannot be read or does not match its issuer. */
export class ProviderUnavailableError extends Error {
  readonly code = "provider-unavailable";

  constructor(message: string) {
    super(message);
    this.name = "ProviderUnavailableError";
  }
}

let cached: { issuer: string; keys: JWTVerifyGetKey } | null = null;

/** The provider's key set, reading its discovery document the first time it is asked for. */
export async function providerKeySet(config: ExternalIdentityConfig): Promise<JWTVerifyGetKey> {
  if (cached?.issuer === config.issuer) {
    return cached.keys;
  }

  let document: unknown;

  try {
    const response = await fetch(discoveryUrl(config.issuer), {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });

    if (!response.ok) {
      throw new ProviderUnavailableError(`discovery answered ${response.status}`);
    }

    document = await response.json();
  } catch (error) {
    throw error instanceof ProviderUnavailableError
      ? error
      : new ProviderUnavailableError("discovery could not be read");
  }

  const { issuer, jwks_uri: jwksUri } = (document ?? {}) as { issuer?: unknown; jwks_uri?: unknown };

  if (issuer !== config.issuer || typeof jwksUri !== "string") {
    throw new ProviderUnavailableError("discovery does not match the configured issuer");
  }

  let keysUrl: URL;

  try {
    keysUrl = new URL(jwksUri);
  } catch {
    throw new ProviderUnavailableError("discovery names no usable jwks_uri");
  }

  const keys = createRemoteJWKSet(keysUrl, {
    cacheMaxAge: KEY_CACHE_MS,
    cooldownDuration: KEY_REFETCH_COOLDOWN_MS,
    timeoutDuration: FETCH_TIMEOUT_MS
  });
  cached = { issuer: config.issuer, keys };

  return keys;
}
