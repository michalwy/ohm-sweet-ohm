import "server-only";

import { hkdfSync } from "node:crypto";

/**
 * The installation's secret, `BETTER_AUTH_SECRET`: Better Auth signs sessions with it, and OSO derives
 * its own keys from it (`deriveKey`). Every copy of the app reads the same value from the
 * environment, so what one copy signs another accepts (#550).
 */
export function getAuthSecret() {
  const secret = process.env.BETTER_AUTH_SECRET;

  if (secret) {
    return secret;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("BETTER_AUTH_SECRET is required in production.");
  }

  return "ohm-sweet-ohm-local-development-auth-secret";
}

/**
 * A 32-byte key for one purpose, derived from the installation's secret (HKDF-SHA256): the same in
 * every copy of the app and across restarts, different for each purpose, and no new setting.
 */
export function deriveKey(purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", getAuthSecret(), "ohm-sweet-ohm", purpose, 32));
}
