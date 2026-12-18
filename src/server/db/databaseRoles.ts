import { createHash, createHmac, hkdfSync, pbkdf2Sync, randomBytes } from "node:crypto";

/**
 * The two database roles of an installation (#554, ADR 0047), read from its configuration. Pure:
 * no connection is made here, so the unit tests and the migration step can load it.
 *
 * - **The migration role** owns the schema. `DATABASE_URL` names it, as it always has; only the
 *   migration step (`pnpm migrate`) connects with it.
 * - **The app's role** can read and write rows and nothing else: it cannot change the schema and
 *   cannot bypass row-level security. The web process and the worker connect with it.
 *
 * Where the app's role comes from:
 *
 * - `OSO_APP_DATABASE_URL` set: that connection string, as it is. The operator names the role and
 *   its password; the migration step creates it only if it does not exist yet.
 * - otherwise it is derived from `DATABASE_URL`: the same server and database, the role
 *   `OSO_APP_DATABASE_ROLE` (default: the database's name followed by `_app`), and a password
 *   derived from the migration role's. The migration step creates the role and keeps its password in
 *   step, so an installation that only ever had `DATABASE_URL` needs no change.
 *
 * No name is fixed by the app: several installations may share one PostgreSQL server, where roles
 * are the server's, not the database's. The default follows the database's name because that is
 * what a server keeps unique: installations that share a server, and even the role that owns their
 * schemas, still get an app role each.
 */

const DEVELOPMENT_DATABASE_URL =
  "postgresql://oso:oso_dev_password@localhost:5432/ohm_sweet_ohm?schema=public";

/** PostgreSQL cuts identifiers at 63 bytes; a longer name would silently become another role. */
const MAX_ROLE_NAME_BYTES = 63;

export type Environment = Readonly<Record<string, string | undefined>>;

export type AppDatabaseRole = {
  /** The connection string the web process and the worker use. */
  url: string;
  name: string;
  password: string;
  /** `explicit`: `OSO_APP_DATABASE_URL`. `derived`: built from `DATABASE_URL`. */
  source: "explicit" | "derived";
};

export class DatabaseConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatabaseConfigurationError";
  }
}

function parseConnectionString(value: string, setting: string): URL {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new DatabaseConfigurationError(`${setting} is not a valid connection string.`);
  }

  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new DatabaseConfigurationError(`${setting} must start with postgresql://.`);
  }

  return url;
}

function databaseName(url: URL) {
  return decodeURIComponent(url.pathname.replace(/^\//, ""));
}

/** The connection string of the migration role: `DATABASE_URL`, or the local development default. */
export function getMigrationDatabaseUrl(env: Environment = process.env): string {
  return env.DATABASE_URL || DEVELOPMENT_DATABASE_URL;
}

/** The migration role's name and the database it owns. */
export function getMigrationDatabaseRole(env: Environment = process.env) {
  const url = parseConnectionString(getMigrationDatabaseUrl(env), "DATABASE_URL");

  return { name: decodeURIComponent(url.username), database: databaseName(url) };
}

function checkRoleName(name: string, setting: string) {
  if (!name) {
    throw new DatabaseConfigurationError(`${setting} names no database role.`);
  }

  if (Buffer.byteLength(name, "utf8") > MAX_ROLE_NAME_BYTES) {
    throw new DatabaseConfigurationError(
      `${setting} names a database role longer than ${MAX_ROLE_NAME_BYTES} bytes; set a shorter one.`
    );
  }

  return name;
}

/**
 * The derived role's password: HKDF-SHA256 of the migration role's password, bound to the database
 * and the role's name. Whoever knows the migration role's password could do more already, so this
 * gives nothing away; and nothing new has to be stored or kept in step by hand.
 */
function deriveAppPassword(migrationPassword: string, database: string, role: string) {
  return Buffer.from(
    hkdfSync("sha256", migrationPassword, "ohm-sweet-ohm database app role", `${database}\n${role}`, 32)
  ).toString("base64url");
}

/** The role the app connects with, and its connection string. Throws `DatabaseConfigurationError`. */
export function getAppDatabaseRole(env: Environment = process.env): AppDatabaseRole {
  if (env.OSO_APP_DATABASE_URL) {
    const url = parseConnectionString(env.OSO_APP_DATABASE_URL, "OSO_APP_DATABASE_URL");

    return {
      url: env.OSO_APP_DATABASE_URL,
      name: checkRoleName(decodeURIComponent(url.username), "OSO_APP_DATABASE_URL"),
      password: decodeURIComponent(url.password),
      source: "explicit"
    };
  }

  const url = parseConnectionString(getMigrationDatabaseUrl(env), "DATABASE_URL");
  const migrationRole = checkRoleName(decodeURIComponent(url.username), "DATABASE_URL");
  const migrationPassword = decodeURIComponent(url.password);
  // A connection string without a database connects to the one named like its role.
  const database = databaseName(url) || migrationRole;
  const name = checkRoleName(
    env.OSO_APP_DATABASE_ROLE || `${database}_app`,
    env.OSO_APP_DATABASE_ROLE ? "OSO_APP_DATABASE_ROLE" : "DATABASE_URL (the database's name with _app added)"
  );

  if (name === migrationRole) {
    throw new DatabaseConfigurationError(
      `The app's database role would be "${name}", the role in DATABASE_URL, which owns the schema; set OSO_APP_DATABASE_ROLE to another name.`
    );
  }

  if (!migrationPassword) {
    throw new DatabaseConfigurationError(
      "DATABASE_URL carries no password to derive the app's role from; set OSO_APP_DATABASE_URL to the app's own role."
    );
  }

  const password = deriveAppPassword(migrationPassword, database, name);

  url.username = encodeURIComponent(name);
  url.password = encodeURIComponent(password);

  return { url: url.toString(), name, password, source: "derived" };
}

/** The connection string the web process and the worker use. */
export function getAppDatabaseUrl(env: Environment = process.env): string {
  return getAppDatabaseRole(env).url;
}

/**
 * A password as PostgreSQL stores it for SCRAM-SHA-256 (RFC 5803), so that `CREATE ROLE … PASSWORD`
 * never carries the password itself: a statement may be written to the server's log.
 */
export function scramSha256Verifier(password: string, salt: Buffer = randomBytes(16), iterations = 4096) {
  const salted = pbkdf2Sync(password.normalize("NFKC"), salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();

  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}
