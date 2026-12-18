import { Client } from "pg";

import {
  type Environment,
  getAppDatabaseRole,
  getMigrationDatabaseUrl,
  scramSha256Verifier
} from "@/server/db/databaseRoles";

/**
 * The last part of the migration step (`pnpm migrate`, #554, ADR 0047): makes sure the app's
 * restricted role exists and holds exactly the rights it needs, then proves it by connecting as it.
 *
 * It runs as the migration role, after the migrations and the job queue's tables, on every update,
 * and changes nothing when everything is already in place. No migration file does this, because
 * roles belong to the server and their names to the installation.
 *
 * - The role is created when it does not exist (`LOGIN`, nothing else). When its name and password
 *   are derived from `DATABASE_URL`, its password is kept in step with that derivation; a role named
 *   by `OSO_APP_DATABASE_URL` is never altered. A role that another database of the server already
 *   lets in is another installation's, and is refused.
 * - The database is closed to every role but the installation's two; the app's role gets `SELECT`,
 *   `INSERT`, `UPDATE`, `DELETE` on the tables (no `TRUNCATE`, no schema rights), read-only on the
 *   migration history, and the job queue's tables and functions.
 * - A role that could get around row-level security is refused: a superuser, one with `BYPASSRLS`,
 *   the migration role itself or a member of it, an owner of a table.
 */

const TABLE_RIGHTS = "SELECT, INSERT, UPDATE, DELETE";
const QUEUE_SCHEMA = "pgboss";

export type ProvisionResult = {
  appRole: string;
  migrationRole: string;
  database: string;
  /** Whether this run created the role. */
  created: boolean;
  /** Whether this run set the role's password (derived roles only). */
  passwordSet: boolean;
  /**
   * False when the migration role may not close the database to other roles (it is neither the
   * database's owner nor a superuser): the roles work, but another role of the server can still
   * connect to this database until `REVOKE CONNECT … FROM PUBLIC` is run by hand.
   */
  databaseClosed: boolean;
};

export class DatabaseRoleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatabaseRoleError";
  }
}

/** A quoted identifier. Role, database and schema names come from the installation's configuration. */
export function quoteIdentifier(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

/** A quoted literal, for the few statements that take no parameters (`CREATE ROLE … PASSWORD`). */
function quoteLiteral(value: string) {
  if (value.includes("\\")) {
    throw new DatabaseRoleError("A database role's password verifier cannot hold a backslash.");
  }

  return `'${value.replaceAll("'", "''")}'`;
}

function schemaOf(connectionString: string) {
  return new URL(connectionString).searchParams.get("schema") || "public";
}

/** `pg` takes a connection string; the `schema` parameter is Prisma's, and unknown to the server. */
function clientFor(connectionString: string) {
  const url = new URL(connectionString);

  url.searchParams.delete("schema");

  return new Client({ connectionString: url.toString() });
}

function errorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
}

const INSUFFICIENT_PRIVILEGE = "42501";
const AUTHENTICATION_FAILED = new Set(["28P01", "28000"]);

function manualRoute(appRole: string, database: string) {
  return (
    `Create it by hand as a role that may create roles: CREATE ROLE ${quoteIdentifier(appRole)} LOGIN PASSWORD '…'; ` +
    `then set OSO_APP_DATABASE_URL to its connection string for the database ${quoteIdentifier(database)} ` +
    `and run the migration step again. See docs/user-guide/deployment.md, "Database roles".`
  );
}

async function canLogIn(connectionString: string): Promise<boolean> {
  const client = clientFor(connectionString);

  try {
    await client.connect();

    return true;
  } catch (error) {
    if (AUTHENTICATION_FAILED.has(errorCode(error))) {
      return false;
    }

    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

type RoleRow = { rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcanlogin: boolean };

async function findRole(admin: Client, name: string): Promise<RoleRow | null> {
  const { rows } = await admin.query<RoleRow>(
    "SELECT rolsuper, rolbypassrls, rolcreaterole, rolcanlogin FROM pg_roles WHERE rolname = $1",
    [name]
  );

  return rows[0] ?? null;
}

/**
 * A role that another database of the server already names in its access list belongs to another
 * installation. It gets no rights here, and its password is not touched: an installation's roles
 * reach its own database only.
 */
async function otherDatabasesOf(admin: Client, role: string): Promise<string[]> {
  const { rows } = await admin.query<{ datname: string }>(
    `SELECT d.datname
     FROM pg_database d
     CROSS JOIN LATERAL aclexplode(d.datacl) acl
     JOIN pg_roles r ON r.oid = acl.grantee
     WHERE r.rolname = $1 AND acl.privilege_type = 'CONNECT' AND d.datname <> current_database()
     ORDER BY d.datname`,
    [role]
  );

  return rows.map(({ datname }) => datname);
}

async function ensureRole(
  admin: Client,
  app: ReturnType<typeof getAppDatabaseRole>,
  me: { name: string; database: string } & RoleRow
): Promise<{ created: boolean; passwordSet: boolean }> {
  const existing = await findRole(admin, app.name);
  const role = quoteIdentifier(app.name);

  if (!existing) {
    if (!me.rolsuper && !me.rolcreaterole) {
      throw new DatabaseRoleError(
        `The app's database role ${role} does not exist, and ${quoteIdentifier(me.name)} may not create roles. ` +
          manualRoute(app.name, me.database)
      );
    }

    if (!app.password) {
      throw new DatabaseRoleError(
        `The app's database role ${role} does not exist, and OSO_APP_DATABASE_URL carries no password to create it with. ` +
          manualRoute(app.name, me.database)
      );
    }

    // The verifier, never the password: a statement may end up in the server's log.
    await admin.query(
      `CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS ` +
        `PASSWORD ${quoteLiteral(scramSha256Verifier(app.password))}`
    );

    return { created: true, passwordSet: true };
  }

  if (existing.rolsuper || existing.rolbypassrls) {
    throw new DatabaseRoleError(
      `The app's database role ${role} is a superuser or has BYPASSRLS, so row-level security would not bind it. ` +
        "Give the app a role of its own with neither."
    );
  }

  if (!existing.rolcanlogin) {
    throw new DatabaseRoleError(`The app's database role ${role} cannot log in (NOLOGIN).`);
  }

  const elsewhere = await otherDatabasesOf(admin, app.name);

  if (elsewhere.length > 0) {
    throw new DatabaseRoleError(
      `The database role ${role} already belongs to another database of this server ` +
        `(${elsewhere.map(quoteIdentifier).join(", ")}). ` +
        (app.source === "explicit"
          ? "Point OSO_APP_DATABASE_URL at a role of this installation's own."
          : "Set OSO_APP_DATABASE_ROLE to a name of this installation's own.")
    );
  }

  return { created: false, passwordSet: false };
}

async function grantRights(admin: Client, appRole: string, migrationRole: string, database: string, schema: string) {
  const app = quoteIdentifier(appRole);
  const owner = quoteIdentifier(migrationRole);
  const inSchema = quoteIdentifier(schema);

  await admin.query(`GRANT USAGE ON SCHEMA ${inSchema} TO ${app}`);
  await admin.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${inSchema} FROM ${app}`);
  await admin.query(`GRANT ${TABLE_RIGHTS} ON ALL TABLES IN SCHEMA ${inSchema} TO ${app}`);
  // The migration history is the migration step's: the app reads it to know whether it is ready.
  await admin.query(`REVOKE INSERT, UPDATE, DELETE ON ${inSchema}."_prisma_migrations" FROM ${app}`);
  await admin.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${inSchema} TO ${app}`);
  // Tables a later migration creates come with the same rights, whoever forgets to run this step.
  await admin.query(
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA ${inSchema} GRANT ${TABLE_RIGHTS} ON TABLES TO ${app}`
  );
  await admin.query(
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA ${inSchema} GRANT USAGE, SELECT ON SEQUENCES TO ${app}`
  );

  const queue = await admin.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [QUEUE_SCHEMA]);

  if (queue.rowCount) {
    const inQueue = quoteIdentifier(QUEUE_SCHEMA);

    await admin.query(`GRANT USAGE ON SCHEMA ${inQueue} TO ${app}`);
    await admin.query(`GRANT ${TABLE_RIGHTS} ON ALL TABLES IN SCHEMA ${inQueue} TO ${app}`);
    await admin.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${inQueue} TO ${app}`);
    await admin.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${inQueue} TO ${app}`);
    await admin.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA ${inQueue} GRANT ${TABLE_RIGHTS} ON TABLES TO ${app}`
    );
  }

  // Since PostgreSQL 15 nobody but the owner may create in `public`; an older database kept the right.
  await withSavepoint(admin, () => admin.query(`REVOKE CREATE ON SCHEMA ${inSchema} FROM PUBLIC`));

  // The database for the installation's two roles and nobody else on the server. A migration role
  // that is neither the database's owner nor a superuser is answered with a warning, not an error,
  // so what counts is what the access list says afterwards.
  await withSavepoint(admin, async () => {
    await admin.query(`GRANT CONNECT ON DATABASE ${quoteIdentifier(database)} TO ${owner}, ${app}`);
    await admin.query(`REVOKE CONNECT ON DATABASE ${quoteIdentifier(database)} FROM PUBLIC`);
  });

  const { rows } = await admin.query<{ open: boolean }>(
    "SELECT has_database_privilege('public', current_database(), 'CONNECT') AS open"
  );

  return !rows[0].open;
}

/** Runs `fn`; a refusal for lack of privilege is undone and reported as `false`, the rest goes on. */
async function withSavepoint(admin: Client, fn: () => Promise<unknown>): Promise<boolean> {
  await admin.query("SAVEPOINT optional_step");

  try {
    await fn();
    await admin.query("RELEASE SAVEPOINT optional_step");

    return true;
  } catch (error) {
    if (errorCode(error) !== INSUFFICIENT_PRIVILEGE) {
      throw error;
    }

    await admin.query("ROLLBACK TO SAVEPOINT optional_step");

    return false;
  }
}

/** Connects as the app's role and checks that it is what the app relies on. */
async function verifyAppRole(appUrl: string, appRole: string, migrationRole: string, schema: string) {
  const client = clientFor(appUrl);

  await client.connect();

  try {
    const { rows } = await client.query<{
      current_user: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      can_create: boolean;
      member_of_owner: boolean;
      owned_tables: string;
      unprotected: boolean;
      missing_rights: string | null;
      excess_rights: string | null;
    }>(
      `SELECT current_user,
              r.rolsuper,
              r.rolbypassrls,
              has_schema_privilege(current_user, $1, 'CREATE') AS can_create,
              pg_has_role(current_user, $2, 'MEMBER') AS member_of_owner,
              (SELECT count(*) FROM pg_tables WHERE schemaname = $1 AND tableowner = current_user) AS owned_tables,
              NOT (SELECT relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE n.nspname = $1 AND c.relname = 'Workspace') AS unprotected,
              (SELECT string_agg(t.tablename, ', ' ORDER BY t.tablename) FROM pg_tables t
               WHERE t.schemaname = $1 AND t.tablename <> '_prisma_migrations' AND NOT (
                 has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'SELECT') AND
                 has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'INSERT') AND
                 has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'UPDATE') AND
                 has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'DELETE'))) AS missing_rights,
              (SELECT string_agg(t.tablename, ', ' ORDER BY t.tablename) FROM pg_tables t
               WHERE t.schemaname = $1 AND
                 has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'TRUNCATE, REFERENCES, TRIGGER')
              ) AS excess_rights
       FROM pg_roles r WHERE r.rolname = current_user`,
      [schema, migrationRole]
    );
    const row = rows[0];
    const role = quoteIdentifier(appRole);

    if (!row || row.current_user !== appRole) {
      throw new DatabaseRoleError(`Connected as ${row?.current_user ?? "nobody"} instead of the app's role ${role}.`);
    }

    if (row.rolsuper || row.rolbypassrls) {
      throw new DatabaseRoleError(`The app's database role ${role} is a superuser or has BYPASSRLS.`);
    }

    if (row.member_of_owner) {
      throw new DatabaseRoleError(
        `The app's database role ${role} is a member of ${quoteIdentifier(migrationRole)}, which owns the schema: ` +
          "it could change the schema and get around row-level security. Take the membership away."
      );
    }

    if (Number(row.owned_tables) > 0) {
      throw new DatabaseRoleError(
        `The app's database role ${role} owns tables of the schema, so row-level security does not bind it there.`
      );
    }

    if (row.can_create) {
      throw new DatabaseRoleError(
        `The app's database role ${role} may create objects in the schema ${quoteIdentifier(schema)}. ` +
          `Run as the schema's owner: REVOKE CREATE ON SCHEMA ${quoteIdentifier(schema)} FROM PUBLIC;`
      );
    }

    if (row.unprotected) {
      throw new DatabaseRoleError("The schema has no row-level security yet: the migrations have not been applied.");
    }

    if (row.missing_rights) {
      throw new DatabaseRoleError(
        `The app's database role ${role} could not be given its rights on: ${row.missing_rights}. ` +
          `${quoteIdentifier(migrationRole)} has to own the tables it migrates.`
      );
    }

    if (row.excess_rights) {
      throw new DatabaseRoleError(
        `The app's database role ${role} holds TRUNCATE, REFERENCES or TRIGGER on: ${row.excess_rights}. ` +
          "It got them from another role or from PUBLIC; take them away."
      );
    }

    await client.query(`SELECT 1 FROM ${quoteIdentifier(schema)}."_prisma_migrations" LIMIT 1`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function provisionDatabaseRoles(env: Environment = process.env): Promise<ProvisionResult> {
  const migrationUrl = getMigrationDatabaseUrl(env);
  const app = getAppDatabaseRole(env);
  const schema = schemaOf(migrationUrl);
  const admin = clientFor(migrationUrl);

  await admin.connect();

  try {
    const { rows } = await admin.query<{ name: string; database: string } & RoleRow>(
      `SELECT current_user AS name, current_database() AS database, rolsuper, rolbypassrls, rolcreaterole, rolcanlogin
       FROM pg_roles WHERE rolname = current_user`
    );
    const me = rows[0];

    if (me.name === app.name) {
      throw new DatabaseRoleError(
        "The app's database role is the role of DATABASE_URL, which owns the schema. The app needs a role of its own: " +
          "leave OSO_APP_DATABASE_URL unset to have one made, or point it at another role."
      );
    }

    await admin.query("BEGIN");

    let outcome: { created: boolean; passwordSet: boolean };
    let databaseClosed: boolean;

    try {
      // One installation's step at a time: two copies starting together create the role once.
      await admin.query("SELECT pg_advisory_xact_lock(hashtext('oso-database-roles'))");
      outcome = await ensureRole(admin, app, me);
      databaseClosed = await grantRights(admin, app.name, me.name, me.database, schema);
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK").catch(() => undefined);
      throw error;
    }

    // An existing derived role whose password no longer matches (the migration role's password was
    // changed, so the derivation moved on) is brought back in step. A named role is the operator's.
    if (!outcome.created && !(await canLogIn(app.url))) {
      if (app.source === "explicit") {
        throw new DatabaseRoleError(
          `OSO_APP_DATABASE_URL does not log in: the password of ${quoteIdentifier(app.name)} is not the one the database has.`
        );
      }

      try {
        await admin.query(
          `ALTER ROLE ${quoteIdentifier(app.name)} PASSWORD ${quoteLiteral(scramSha256Verifier(app.password))}`
        );
      } catch (error) {
        if (errorCode(error) !== INSUFFICIENT_PRIVILEGE) {
          throw error;
        }

        throw new DatabaseRoleError(
          `The app's database role ${quoteIdentifier(app.name)} exists with another password, and ` +
            `${quoteIdentifier(me.name)} may not change it. Set OSO_APP_DATABASE_URL to that role's connection string.`
        );
      }

      outcome.passwordSet = true;
    }

    await verifyAppRole(app.url, app.name, me.name, schema);

    return { appRole: app.name, migrationRole: me.name, database: me.database, ...outcome, databaseClosed };
  } finally {
    await admin.end().catch(() => undefined);
  }
}
