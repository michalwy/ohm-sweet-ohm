import assert from "node:assert/strict";
import { createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { describe, test } from "node:test";

import {
  DatabaseConfigurationError,
  getAppDatabaseRole,
  getAppDatabaseUrl,
  getMigrationDatabaseRole,
  getMigrationDatabaseUrl,
  scramSha256Verifier
} from "../../src/server/db/databaseRoles";

const OWNER_URL = "postgresql://workshop:s3cret@db.example.test:5432/workshop_db?schema=public";

describe("the migration role (#554, ADR 0047)", () => {
  test("DATABASE_URL names it, as it always has", () => {
    assert.equal(getMigrationDatabaseUrl({ DATABASE_URL: OWNER_URL }), OWNER_URL);
    assert.deepEqual(getMigrationDatabaseRole({ DATABASE_URL: OWNER_URL }), {
      name: "workshop",
      database: "workshop_db"
    });
  });

  test("without DATABASE_URL it is the local development database", () => {
    assert.deepEqual(getMigrationDatabaseRole({}), { name: "oso", database: "ohm_sweet_ohm" });
  });
});

describe("the app's role, derived from DATABASE_URL", () => {
  test("is the database's name with _app, on the same server and database", () => {
    const role = getAppDatabaseRole({ DATABASE_URL: OWNER_URL });
    const url = new URL(role.url);

    assert.equal(role.source, "derived");
    assert.equal(role.name, "workshop_db_app");
    assert.equal(url.username, "workshop_db_app");
    assert.equal(url.host, "db.example.test:5432");
    assert.equal(url.pathname, "/workshop_db");
    assert.equal(url.searchParams.get("schema"), "public");
    assert.equal(decodeURIComponent(url.password), role.password);
    assert.equal(getAppDatabaseUrl({ DATABASE_URL: OWNER_URL }), role.url);
  });

  test("its password is not the migration role's, and every process derives the same one", () => {
    const first = getAppDatabaseRole({ DATABASE_URL: OWNER_URL });
    const second = getAppDatabaseRole({ DATABASE_URL: OWNER_URL });

    assert.equal(first.password, second.password);
    assert.notEqual(first.password, "s3cret");
    assert.ok(!first.url.includes("s3cret"));
    assert.match(first.password, /^[A-Za-z0-9_-]{43}$/);
  });

  test("the password depends on the migration role's password, the database and the role's name", () => {
    const base = getAppDatabaseRole({ DATABASE_URL: OWNER_URL }).password;
    const otherPassword = OWNER_URL.replace("s3cret", "other");
    const otherDatabase = OWNER_URL.replace("workshop_db", "second_db");

    assert.notEqual(getAppDatabaseRole({ DATABASE_URL: otherPassword }).password, base);
    assert.notEqual(getAppDatabaseRole({ DATABASE_URL: otherDatabase }).password, base);
    assert.notEqual(
      getAppDatabaseRole({ DATABASE_URL: OWNER_URL, OSO_APP_DATABASE_ROLE: "workshop_web" }).password,
      base
    );
  });

  test("two installations that share a server and the role that owns their schemas still get a role each", () => {
    const first = getAppDatabaseRole({ DATABASE_URL: OWNER_URL });
    const second = getAppDatabaseRole({ DATABASE_URL: OWNER_URL.replace("workshop_db", "second_db") });

    assert.equal(second.name, "second_db_app");
    assert.notEqual(first.name, second.name);
  });

  test("a connection string without a database means the database named like its role", () => {
    const role = getAppDatabaseRole({ DATABASE_URL: "postgresql://workshop:s3cret@db.example.test:5432" });

    assert.equal(role.name, "workshop_app");
  });

  test("OSO_APP_DATABASE_ROLE names it instead", () => {
    const role = getAppDatabaseRole({ DATABASE_URL: OWNER_URL, OSO_APP_DATABASE_ROLE: "bench web" });

    assert.equal(role.name, "bench web");
    assert.equal(decodeURIComponent(new URL(role.url).username), "bench web");
  });

  test("a name that is the migration role's, or too long for the server, is refused", () => {
    assert.throws(
      () => getAppDatabaseRole({ DATABASE_URL: OWNER_URL, OSO_APP_DATABASE_ROLE: "workshop" }),
      DatabaseConfigurationError
    );
    assert.throws(
      () => getAppDatabaseRole({ DATABASE_URL: OWNER_URL, OSO_APP_DATABASE_ROLE: "r".repeat(64) }),
      DatabaseConfigurationError
    );
    assert.throws(
      () => getAppDatabaseRole({ DATABASE_URL: OWNER_URL.replace("workshop_db", "d".repeat(60)) }),
      DatabaseConfigurationError
    );
    // A database named so that its default app role is the role that owns it.
    assert.throws(
      () => getAppDatabaseRole({ DATABASE_URL: OWNER_URL.replace("workshop:", "workshop_db_app:") }),
      /OSO_APP_DATABASE_ROLE/
    );
  });

  test("a DATABASE_URL without a password has nothing to derive from", () => {
    assert.throws(
      () => getAppDatabaseRole({ DATABASE_URL: "postgresql://workshop@db.example.test/workshop_db" }),
      /OSO_APP_DATABASE_URL/
    );
  });

  test("a DATABASE_URL that is no connection string is refused without being echoed", () => {
    assert.throws(() => getAppDatabaseRole({ DATABASE_URL: "not a url with s3cret" }), (error: unknown) => {
      assert.ok(error instanceof DatabaseConfigurationError);
      assert.ok(!error.message.includes("s3cret"));
      return true;
    });
    assert.throws(() => getAppDatabaseRole({ DATABASE_URL: "mysql://a:b@c/d" }), DatabaseConfigurationError);
  });
});

describe("the app's role, named by OSO_APP_DATABASE_URL", () => {
  const APP_URL = "postgresql://bench_web:p%40ss@db.example.test:5432/workshop_db?schema=public";

  test("is used as it is, and DATABASE_URL is not needed to read it", () => {
    const role = getAppDatabaseRole({ OSO_APP_DATABASE_URL: APP_URL });

    assert.deepEqual(role, { url: APP_URL, name: "bench_web", password: "p@ss", source: "explicit" });
    assert.equal(getAppDatabaseRole({ DATABASE_URL: OWNER_URL, OSO_APP_DATABASE_URL: APP_URL }).url, APP_URL);
  });

  test("must be a connection string with a role", () => {
    assert.throws(() => getAppDatabaseRole({ OSO_APP_DATABASE_URL: "nonsense" }), DatabaseConfigurationError);
    assert.throws(
      () => getAppDatabaseRole({ OSO_APP_DATABASE_URL: "postgresql://db.example.test/workshop_db" }),
      DatabaseConfigurationError
    );
  });
});

describe("scramSha256Verifier", () => {
  test("is the verifier PostgreSQL stores for the password (RFC 5803), not the password", () => {
    const salt = Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64");
    const verifier = scramSha256Verifier("pencil", salt, 4096);
    const salted = pbkdf2Sync("pencil", salt, 4096, 32, "sha256");
    const storedKey = createHash("sha256")
      .update(createHmac("sha256", salted).update("Client Key").digest())
      .digest("base64");
    const serverKey = createHmac("sha256", salted).update("Server Key").digest("base64");

    assert.equal(verifier, `SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$${storedKey}:${serverKey}`);
    assert.ok(!verifier.includes("pencil"));
  });

  test("uses a fresh salt each time", () => {
    assert.notEqual(scramSha256Verifier("pencil"), scramSha256Verifier("pencil"));
    assert.match(scramSha256Verifier("pencil"), /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  });
});
