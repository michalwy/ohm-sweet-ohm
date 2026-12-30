import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";

import { Client } from "pg";

import { getAppDatabaseRole, getMigrationDatabaseRole } from "../../src/server/db/databaseRoles";
import { createPrismaClient } from "../../src/server/db/prisma";
import { provisionDatabaseRoles } from "../../src/server/db/provisionDatabaseRoles";
import { prisma } from "./ownerPrisma";

/**
 * The database roles of an installation (#554, ADR 0047), on a PostgreSQL server that several
 * installations share: the suite's own database is the first of them.
 *
 * - A second installation, with a role that owns its database and an app role under names of its
 *   own, is made by the migration step on an empty database; it passes the direct database test and
 *   the isolation suite, and neither installation's roles can connect to the other's database.
 * - The manual route: where the migration role may not create roles, the step says what to do, and
 *   takes the role the operator made by hand.
 * - An installation at the previous release's schema, with data in it, is updated by the same step;
 *   the previous release's code, which connects as the owner and sets nothing, keeps working.
 *
 * Serial: it runs two suites of its own, and the migration step several times. The role of the
 * suite's `DATABASE_URL` creates the databases and their owners, so here it is the server's
 * superuser, as in the test database's container; the other installations' owners are ordinary
 * roles.
 */

const serverUrl = process.env.DATABASE_URL;

if (!serverUrl) {
  throw new Error("DATABASE_URL is required");
}

const NEW_MIGRATION = "20261218180000_row_level_security";
const suffix = randomBytes(4).toString("hex");
const main = { app: getAppDatabaseRole(), owner: getMigrationDatabaseRole() };

function quote(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

/** A connection string for `role` on `database` of the suite's server. */
function urlFor(role: string, password: string, database: string) {
  const url = new URL(serverUrl as string);

  url.username = encodeURIComponent(role);
  url.password = encodeURIComponent(password);
  url.pathname = `/${database}`;

  return url.toString();
}

function pgClient(connectionString: string) {
  const url = new URL(connectionString);

  // Prisma's parameter, unknown to the server.
  url.searchParams.delete("schema");

  return new Client({ connectionString: url.toString() });
}

/** `connected`, or the SQLSTATE the server refused the connection with. */
async function connecting(connectionString: string): Promise<string> {
  const client = pgClient(connectionString);

  try {
    await client.connect();

    return "connected";
  } catch (error) {
    return String((error as { code?: string }).code ?? error);
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function query<Row extends Record<string, unknown>>(connectionString: string, sql: string, params: unknown[] = []) {
  const client = pgClient(connectionString);

  await client.connect();

  try {
    return (await client.query<Row>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

/** Runs a command of the repository to its end, in an installation's environment. */
async function run(command: string, args: string[], env: Record<string, string>) {
  const inherited = { ...process.env };

  // The child reports for itself, and reads no other installation's settings.
  delete inherited.NODE_TEST_CONTEXT;
  delete inherited.OSO_APP_DATABASE_URL;
  delete inherited.OSO_APP_DATABASE_ROLE;

  const child = spawn(command, args, { env: { ...inherited, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const output: string[] = [];
  const collect = (chunk: Buffer) => output.push(chunk.toString());

  child.stdout.on("data", collect);
  child.stderr.on("data", collect);

  const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));

  return { code, output: output.join("") };
}

type RolesEvent = {
  event: string;
  appRole?: string;
  migrationRole?: string;
  database?: string;
  created?: boolean;
  passwordSet?: boolean;
  databaseClosed?: boolean;
  error?: string;
};

/** The migration step as an installation runs it, and what its last part reported. */
async function migrate(env: Record<string, string>) {
  const { code, output } = await run("pnpm", ["migrate"], env);
  const events = output
    .split("\n")
    .filter((line) => line.startsWith('{"event":"database-roles-'))
    .map((line) => JSON.parse(line) as RolesEvent);

  return { code, output, roles: events.at(-1) };
}

type Installation = { database: string; owner: string; ownerPassword: string; ownerUrl: string };

const databases: string[] = [];
const roles: string[] = [];

/** An empty database of its own, owned by an ordinary role. */
async function createInstallation(label: string, { createRole }: { createRole: boolean }): Promise<Installation> {
  const database = `oso_${label}_${suffix}`;
  const owner = `oso_${label}_${suffix}_owner`;
  const ownerPassword = randomBytes(12).toString("hex");

  await prisma.$executeRawUnsafe(
    `CREATE ROLE ${quote(owner)} LOGIN ${createRole ? "CREATEROLE" : "NOCREATEROLE"} PASSWORD '${ownerPassword}'`
  );
  roles.push(owner);
  await prisma.$executeRawUnsafe(`CREATE DATABASE ${quote(database)} OWNER ${quote(owner)}`);
  databases.push(database);

  return { database, owner, ownerPassword, ownerUrl: urlFor(owner, ownerPassword, database) };
}

async function roleAttributes(name: string) {
  const rows = await prisma.$queryRaw<
    { rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolcanlogin: boolean }[]
  >`SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin FROM pg_roles WHERE rolname = ${name}`;

  return rows[0] ?? null;
}

const ORDINARY = { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolcanlogin: true };
const NO_CONNECT = "42501";

after(async () => {
  for (const database of databases) {
    await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${quote(database)} WITH (FORCE)`);
  }

  // The app roles first: their owners hold the right to administer them.
  for (const role of roles.reverse()) {
    await prisma.$executeRawUnsafe(`DROP ROLE IF EXISTS ${quote(role)}`);
  }

  await prisma.$disconnect();
});

describe("a second installation on the same server, under role names of its own", () => {
  // A name that needs quoting everywhere it is used.
  const appRole = `Bench ${suffix} web`;
  let bench: Installation;
  let env: Record<string, string>;
  let app: ReturnType<typeof getAppDatabaseRole>;

  test("the migration step makes both roles work on an empty database", async () => {
    bench = await createInstallation("bench", { createRole: true });
    env = { DATABASE_URL: bench.ownerUrl, OSO_APP_DATABASE_ROLE: appRole };
    app = getAppDatabaseRole(env);
    roles.push(appRole);

    const first = await migrate(env);

    assert.equal(first.code, 0, first.output.slice(-2000));
    assert.deepEqual(first.roles, {
      event: "database-roles-ready",
      appRole,
      migrationRole: bench.owner,
      database: bench.database,
      created: true,
      passwordSet: true,
      databaseClosed: true
    });
    assert.deepEqual(await roleAttributes(appRole), ORDINARY);
    assert.notEqual(app.name, main.app.name);
    assert.notEqual(bench.owner, main.owner.name);

    // Run again, as every update does: nothing is created or changed.
    const again = await provisionDatabaseRoles(env);

    assert.deepEqual(
      { created: again.created, passwordSet: again.passwordSet, databaseClosed: again.databaseClosed },
      { created: false, passwordSet: false, databaseClosed: true }
    );
  });

  test("neither installation's roles can connect to the other's database", async () => {
    assert.equal(await connecting(app.url), "connected");
    assert.equal(await connecting(main.app.url), "connected");

    assert.equal(await connecting(urlFor(app.name, app.password, main.owner.database)), NO_CONNECT);
    assert.equal(await connecting(urlFor(bench.owner, bench.ownerPassword, main.owner.database)), NO_CONNECT);
    assert.equal(await connecting(urlFor(main.app.name, main.app.password, bench.database)), NO_CONNECT);

    // Nor can a role that belongs to neither.
    const stranger = `oso_stranger_${suffix}`;

    await prisma.$executeRawUnsafe(`CREATE ROLE ${quote(stranger)} LOGIN PASSWORD 'stranger-${suffix}'`);
    roles.push(stranger);
    assert.equal(await connecting(urlFor(stranger, `stranger-${suffix}`, bench.database)), NO_CONNECT);
    assert.equal(await connecting(urlFor(stranger, `stranger-${suffix}`, main.owner.database)), NO_CONNECT);
  });

  test("another installation's role is refused as this one's app role, and gets nothing here", async () => {
    await assert.rejects(
      provisionDatabaseRoles({ DATABASE_URL: bench.ownerUrl, OSO_APP_DATABASE_ROLE: main.app.name }),
      /already belongs to another database of this server/
    );

    const [rights] = await query<{ connect: boolean; read: boolean }>(
      bench.ownerUrl,
      `SELECT has_database_privilege($1, current_database(), 'CONNECT') AS connect,
              has_table_privilege($1, '"Part"', 'SELECT') AS read`,
      [main.app.name]
    );

    assert.deepEqual(rights, { connect: false, read: false });
  });

  test("its suites pass: the direct database test and the isolation suite", async () => {
    // An installation in use has an operator's account before anyone else's: the first account of
    // an instance administers it, and the suites' people must not.
    await query(
      bench.ownerUrl,
      `INSERT INTO "User" ("id", "email", "name", "isInstanceAdmin", "updatedAt") VALUES ($1, $2, 'Operator', true, now())`,
      [`operator-${suffix}`, `operator-${suffix}@example.test`]
    );

    const suites = await run(
      "pnpm",
      [
        "exec",
        "tsx",
        "--tsconfig",
        "tests/integration/tsconfig.json",
        "--test",
        "--test-concurrency=1",
        "tests/integration/row-security.serial.ts",
        "tests/integration/workspace-isolation.serial.ts"
      ],
      env
    );
    const summary = Object.fromEntries(
      [...suites.output.matchAll(/^ℹ (tests|pass|fail|cancelled|skipped) (\d+)$/gm)].map(([, key, value]) => [key, Number(value)])
    );

    assert.equal(suites.code, 0, suites.output.slice(-6000));
    assert.ok(summary.tests > 100, JSON.stringify(summary));
    assert.deepEqual(
      { pass: summary.pass, fail: summary.fail, cancelled: summary.cancelled, skipped: summary.skipped },
      { pass: summary.tests, fail: 0, cancelled: 0, skipped: 0 }
    );
  });

  test("a new password of the migration role moves the app role's, and the step brings it back in step", async () => {
    const newPassword = randomBytes(12).toString("hex");

    await prisma.$executeRawUnsafe(`ALTER ROLE ${quote(bench.owner)} PASSWORD '${newPassword}'`);

    const moved = { ...env, DATABASE_URL: urlFor(bench.owner, newPassword, bench.database) };
    const next = getAppDatabaseRole(moved);

    assert.notEqual(next.password, app.password);
    assert.equal(await connecting(next.url), "28P01", "the role still has its old password");

    const result = await provisionDatabaseRoles(moved);

    assert.deepEqual({ created: result.created, passwordSet: result.passwordSet }, { created: false, passwordSet: true });
    assert.equal(await connecting(next.url), "connected");
    assert.equal(await connecting(app.url), "28P01");
  });
});

describe("the manual route: an app role made by hand", () => {
  const appRole = `oso_manual_${suffix}_web`;
  const appPassword = randomBytes(12).toString("hex");
  let manual: Installation;
  let appUrl: string;

  test("without the right to create roles, the step says what to do and leaves the migrations applied", async () => {
    manual = await createInstallation("manual", { createRole: false });
    appUrl = urlFor(appRole, appPassword, manual.database);

    const derived = await migrate({ DATABASE_URL: manual.ownerUrl });

    assert.equal(derived.code, 1);
    assert.equal(derived.roles?.event, "database-roles-failed");
    assert.match(derived.roles?.error ?? "", /does not exist, and "oso_manual_\w+_owner" may not create roles/);
    assert.match(derived.roles?.error ?? "", /CREATE ROLE "oso_manual_\w+_app" LOGIN PASSWORD/);
    assert.match(derived.roles?.error ?? "", /OSO_APP_DATABASE_URL/);
    assert.match(derived.roles?.error ?? "", /docs\/user-guide\/deployment\.md, "Database roles"/);
    assert.ok(!derived.output.includes(manual.ownerPassword), "no password in the step's output");

    const [{ applied }] = await query<{ applied: string }>(
      manual.ownerUrl,
      `SELECT count(*) AS applied FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND migration_name = $1`,
      [NEW_MIGRATION]
    );

    assert.equal(Number(applied), 1);

    // The same answer for the role the operator named and has not made yet.
    await assert.rejects(
      provisionDatabaseRoles({ DATABASE_URL: manual.ownerUrl, OSO_APP_DATABASE_URL: appUrl }),
      /does not exist, and .* may not create roles/
    );
  });

  test("the step takes the role the operator made, and gives it its rights", async () => {
    await prisma.$executeRawUnsafe(`CREATE ROLE ${quote(appRole)} LOGIN PASSWORD '${appPassword}'`);
    roles.push(appRole);

    const result = await migrate({ DATABASE_URL: manual.ownerUrl, OSO_APP_DATABASE_URL: appUrl });

    assert.equal(result.code, 0, result.output.slice(-2000));
    assert.deepEqual(result.roles, {
      event: "database-roles-ready",
      appRole,
      migrationRole: manual.owner,
      database: manual.database,
      created: false,
      passwordSet: false,
      databaseClosed: true
    });
    assert.ok(!result.output.includes(appPassword), "no password in the step's output");

    const client = pgClient(appUrl);

    await client.connect();

    try {
      assert.equal(Number((await client.query(`SELECT count(*) AS count FROM "Workspace"`)).rows[0].count), 0);
      await assert.rejects(client.query(`CREATE TABLE "ManualProbe" ("id" text)`), { code: "42501" });
      await assert.rejects(client.query(`TRUNCATE "Part" CASCADE`), { code: "42501" });
    } finally {
      await client.end();
    }
  });

  test("a wrong password is reported, and the operator's role is never altered", async () => {
    await assert.rejects(
      provisionDatabaseRoles({
        DATABASE_URL: manual.ownerUrl,
        OSO_APP_DATABASE_URL: urlFor(appRole, "not-the-password", manual.database)
      }),
      /OSO_APP_DATABASE_URL does not log in/
    );
    assert.equal(await connecting(appUrl), "connected");
  });

  test("a role that row-level security would not bind is refused", async () => {
    const provision = () => provisionDatabaseRoles({ DATABASE_URL: manual.ownerUrl, OSO_APP_DATABASE_URL: appUrl });

    await prisma.$executeRawUnsafe(`ALTER ROLE ${quote(appRole)} BYPASSRLS`);
    await assert.rejects(provision(), /superuser or has BYPASSRLS/);
    await prisma.$executeRawUnsafe(`ALTER ROLE ${quote(appRole)} NOBYPASSRLS`);

    await prisma.$executeRawUnsafe(`GRANT ${quote(manual.owner)} TO ${quote(appRole)}`);
    await assert.rejects(provision(), /is a member of .*which owns the schema/);
    await prisma.$executeRawUnsafe(`REVOKE ${quote(manual.owner)} FROM ${quote(appRole)}`);

    await assert.rejects(
      provisionDatabaseRoles({ DATABASE_URL: manual.ownerUrl, OSO_APP_DATABASE_URL: manual.ownerUrl }),
      /The app needs a role of its own/
    );

    assert.equal((await provision()).created, false);
  });
});

describe("an installation updated from the previous release", () => {
  let updated: Installation;
  let previousRelease: ReturnType<typeof createPrismaClient>;
  let workspaceId: string;
  let workspacesBefore: number;
  const scratch = mkdtempSync(path.join(tmpdir(), "oso-previous-release-"));

  after(async () => {
    await previousRelease?.$disconnect();
    rmSync(scratch, { recursive: true, force: true });
  });

  test("the previous release's schema has no policies and one role", async () => {
    updated = await createInstallation("update", { createRole: true });

    // Every migration before this issue's: the schema the previous release runs on. Later ones
    // (#58's, for one) build on this issue's policies, so they go too and the step applies them.
    cpSync("prisma/migrations", path.join(scratch, "migrations"), { recursive: true });
    for (const name of readdirSync(path.join(scratch, "migrations"))) {
      if (/^\d{14}_/.test(name) && name >= NEW_MIGRATION) {
        rmSync(path.join(scratch, "migrations", name), { recursive: true });
      }
    }
    writeFileSync(
      path.join(scratch, "prisma.config.ts"),
      [
        "export default {",
        `  schema: ${JSON.stringify(path.resolve("prisma/schema.prisma"))},`,
        `  migrations: { path: ${JSON.stringify(path.join(scratch, "migrations"))} },`,
        "  datasource: { url: process.env.DATABASE_URL }",
        "};",
        ""
      ].join("\n")
    );

    const deployed = await run(
      "pnpm",
      ["exec", "prisma", "migrate", "deploy", "--config", path.join(scratch, "prisma.config.ts")],
      { DATABASE_URL: updated.ownerUrl }
    );

    assert.equal(deployed.code, 0, deployed.output.slice(-2000));

    const [{ policies, protectedTables }] = await query<{ policies: string; protectedTables: string }>(
      updated.ownerUrl,
      `SELECT (SELECT count(*) FROM pg_policies) AS policies,
              (SELECT count(*) FROM pg_class WHERE relrowsecurity) AS "protectedTables"`
    );

    assert.deepEqual({ policies: Number(policies), protectedTables: Number(protectedTables) }, { policies: 0, protectedTables: 0 });
    assert.equal(await roleAttributes(getAppDatabaseRole({ DATABASE_URL: updated.ownerUrl }).name), null);

    // The previous release at work: it connects as the owner and sets nothing.
    previousRelease = createPrismaClient(updated.ownerUrl);

    // In SQL, with the columns that release had: today's client names every column of today's `Workspace` that
    // has a default, also one a later migration adds (#659).
    workspaceId = `before-the-update-${suffix}`;
    await query(updated.ownerUrl, `INSERT INTO "Workspace" ("id", "name", "slug", "updatedAt") VALUES ($1, $2, $1, now())`, [
      workspaceId,
      `Before the update ${suffix}`
    ]);
    await previousRelease.unit.create({
      data: { workspaceId, name: "Piece", normalizedName: "piece", symbol: "pcs", allowsFraction: false }
    });
    // An installation in use has an account; without one, a later migration removes the empty
    // default workspace again (#573).
    await query(updated.ownerUrl, `INSERT INTO "User" ("id", "email", "updatedAt") VALUES ($1, $2, now())`, [
      `before-the-update-${suffix}`,
      `before-the-update-${suffix}@ohmsweetohm.local`
    ]);
    // Its own, and the one an early migration leaves in every database.
    workspacesBefore = await previousRelease.workspace.count();
    assert.equal(workspacesBefore, 2);
  });

  test("the migration step of the new release adds the policies and the app's role, with no manual work", async () => {
    const result = await migrate({ DATABASE_URL: updated.ownerUrl });
    const app = getAppDatabaseRole({ DATABASE_URL: updated.ownerUrl });

    assert.equal(result.code, 0, result.output.slice(-2000));
    assert.deepEqual(result.roles, {
      event: "database-roles-ready",
      appRole: `${updated.database}_app`,
      migrationRole: updated.owner,
      database: updated.database,
      created: true,
      passwordSet: true,
      databaseClosed: true
    });
    assert.deepEqual(await roleAttributes(app.name), ORDINARY);
    roles.push(app.name);

    // The same policies as the suite's own database, which was migrated from nothing.
    const policies = (connectionString: string) =>
      query<{ policy: string }>(
        connectionString,
        `SELECT tablename || '.' || policyname || ' ' || cmd AS policy FROM pg_policies ORDER BY 1`
      );

    assert.deepEqual(await policies(updated.ownerUrl), await policies(serverUrl as string));
    assert.ok((await policies(updated.ownerUrl)).length > 40);
  });

  test("the previous release's code keeps working against the new schema: it only added", async () => {
    // Its open connections and its queries, unchanged: no workspace is set, and the owner needs none.
    // The default workspace stays too: the installation has an account (#573).
    assert.equal(await previousRelease.workspace.count(), workspacesBefore);
    assert.equal(await previousRelease.workspace.count({ where: { id: "default-workspace" } }), 1);
    assert.equal(await previousRelease.unit.count({ where: { workspaceId } }), 1);
    await previousRelease.unit.create({
      data: { workspaceId, name: "Metre", normalizedName: "metre", symbol: "m", allowsFraction: true }
    });
    await previousRelease.workspace.update({ where: { id: workspaceId }, data: { name: `During the update ${suffix}` } });
    assert.equal(await previousRelease.unit.count({ where: { workspaceId } }), 2);
  });

  test("the new release's role reads the data from before the update only when it acts for the workspace", async () => {
    const client = pgClient(getAppDatabaseRole({ DATABASE_URL: updated.ownerUrl }).url);
    const count = async (table: string) => Number((await client.query(`SELECT count(*) AS count FROM ${quote(table)}`)).rows[0].count);

    await client.connect();

    try {
      assert.deepEqual({ workspaces: await count("Workspace"), units: await count("Unit") }, { workspaces: 0, units: 0 });
      assert.equal((await client.query(`UPDATE "Unit" SET "symbol" = 'x'`)).rowCount, 0);

      await client.query("BEGIN");
      await client.query("SELECT set_config('oso.workspace_id', $1, true)", [workspaceId]);
      assert.deepEqual({ workspaces: await count("Workspace"), units: await count("Unit") }, { workspaces: 1, units: 2 });
      assert.equal((await client.query(`UPDATE "Unit" SET "symbol" = "symbol"`)).rowCount, 2);
      await client.query("COMMIT");

      assert.equal(await count("Unit"), 0);
    } finally {
      await client.end();
    }
  });
});
