import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * How a workspace's supplier credentials are written in the database (#715, ADR 0052): encrypted with
 * a secret from the environment, or as entered when the installation has none.
 *
 * Pure: no connection and no `server-only`, so the unit tests and the migration step can load it.
 */

export const CREDENTIALS_SECRET_SETTING = "OSO_SUPPLIER_CREDENTIALS_SECRET";
export const OTHER_CREDENTIALS_SECRET_SETTING = "OSO_SUPPLIER_CREDENTIALS_OTHER_SECRET";

const MIN_SECRET_LENGTH = 32;

/** An encrypted value: `enc:v1:<key id>:<base64url of nonce, ciphertext and tag>`. */
const FORM = /^enc:v1:([0-9a-f]{16}):([A-Za-z0-9_-]+)$/;
/** What starts like one is never taken for text somebody entered, also when the rest is damaged. */
const PREFIX = "enc:";

const NONCE_BYTES = 12;
const TAG_BYTES = 16;

type Env = Readonly<Record<string, string | undefined>>;

/** Which supplier a row belongs to; part of what a value is bound to, so never rename one. */
export type CredentialProvider = "DIGIKEY" | "TME";

export type SupplierCredentials = { clientId: string; clientSecret: string };

type CredentialKey = {
  /** Says which key a value was made with. Derived from the secret; it does not give it away. */
  id: string;
  key: Buffer;
};

export type CredentialKeys = {
  /** What is saved is encrypted with it; null: saved as entered. */
  current: CredentialKey | null;
  /** The keys a stored value may have been made with, the current one included. */
  readable: CredentialKey[];
};

/** Thrown for a setting the process must not start with. The message names the setting, never its value. */
export class CredentialConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialConfigError";
  }
}

/** Reads and checks the two settings. Throws `CredentialConfigError` when one is set but too short. */
export function readCredentialKeys(env: Env = process.env): CredentialKeys {
  const current = keyFrom(env, CREDENTIALS_SECRET_SETTING);
  const other = keyFrom(env, OTHER_CREDENTIALS_SECRET_SETTING);

  return { current, readable: [current, other].filter((key) => key !== null) };
}

function keyFrom(env: Env, setting: string): CredentialKey | null {
  const secret = env[setting]?.trim();

  if (!secret) {
    return null;
  }

  if (secret.length < MIN_SECRET_LENGTH) {
    throw new CredentialConfigError(`${setting} must be at least ${MIN_SECRET_LENGTH} characters long (or left empty).`);
  }

  const derive = (purpose: string, bytes: number) =>
    Buffer.from(hkdfSync("sha256", secret, "ohm-sweet-ohm", purpose, bytes));

  return {
    id: derive("supplier-credentials-key-id", 8).toString("hex"),
    key: derive("supplier-credentials", 32)
  };
}

/** Where a value stands. It opens only there: copied to another row or field, it does not. */
type Place = { workspaceId: string; provider: CredentialProvider };

function additionalData(place: Place, field: keyof SupplierCredentials) {
  return Buffer.from(JSON.stringify(["supplier-credentials", place.workspaceId, place.provider, field]), "utf8");
}

function encrypt(value: string, key: CredentialKey, place: Place, field: keyof SupplierCredentials): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key.key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(additionalData(place, field));
  const sealed = Buffer.concat([nonce, cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]);

  return `enc:v1:${key.id}:${sealed.toString("base64url")}`;
}

/** The value as entered, or null when it cannot be read with the keys at hand. */
function decrypt(stored: string, keys: CredentialKeys, place: Place, field: keyof SupplierCredentials): string | null {
  if (!stored.startsWith(PREFIX)) {
    return stored;
  }

  const [, keyId, encoded] = FORM.exec(stored) ?? [];
  const key = keys.readable.find(({ id }) => id === keyId);
  const sealed = Buffer.from(encoded ?? "", "base64url");

  if (!key || sealed.length < NONCE_BYTES + TAG_BYTES) {
    return null;
  }

  const decipher = createDecipheriv("aes-256-gcm", key.key, sealed.subarray(0, NONCE_BYTES), {
    authTagLength: TAG_BYTES
  });
  decipher.setAAD(additionalData(place, field));
  decipher.setAuthTag(sealed.subarray(-TAG_BYTES));

  try {
    return Buffer.concat([
      decipher.update(sealed.subarray(NONCE_BYTES, -TAG_BYTES)),
      decipher.final()
    ]).toString("utf8");
  } catch {
    // Changed, or moved here from another row or field.
    return null;
  }
}

/** The credentials as the row holds them: encrypted, or as entered without a current key. */
export function sealCredentials(credentials: SupplierCredentials, keys: CredentialKeys, place: Place): SupplierCredentials {
  const { current } = keys;

  if (!current) {
    return { clientId: credentials.clientId, clientSecret: credentials.clientSecret };
  }

  return {
    clientId: encrypt(credentials.clientId, current, place, "clientId"),
    clientSecret: encrypt(credentials.clientSecret, current, place, "clientSecret")
  };
}

/** The credentials as entered, from a row in either form; null when one half cannot be read. */
export function openCredentials(
  stored: SupplierCredentials,
  keys: CredentialKeys,
  place: Place
): SupplierCredentials | null {
  const clientId = decrypt(stored.clientId, keys, place, "clientId");
  const clientSecret = decrypt(stored.clientSecret, keys, place, "clientSecret");

  return clientId === null || clientSecret === null ? null : { clientId, clientSecret };
}

/** Whether a row is already written the way `sealCredentials` would write it now. */
export function isSealedAsConfigured(stored: SupplierCredentials, keys: CredentialKeys): boolean {
  return [stored.clientId, stored.clientSecret].every((value) =>
    keys.current ? FORM.exec(value)?.[1] === keys.current.id : !value.startsWith(PREFIX)
  );
}
