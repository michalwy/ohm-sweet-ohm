import "server-only";

import { readdir } from "node:fs/promises";
import path from "node:path";

import { prisma } from "@/server/db/prisma";

/**
 * Whether this process is ready to serve (#550, ADR 0046): the database answers, and every migration
 * this build ships (`prisma/migrations`) has been applied by the migration step (`pnpm migrate`). A
 * schema with migrations this build does not know (a newer version beside it, during an update) is
 * ready: migrations only add before they take away (docs/agents/testing.md § *Expand first,
 * contract later*). Never throws.
 *
 * It is also not ready while it is connected with a role that row-level security does not bind
 * (#554, ADR 0047): a superuser, a role with `BYPASSRLS`, or one that holds the rights of the
 * tables' owner. Such a process would serve with the database's isolation switched off, so it serves
 * nothing until it is given the app's own role.
 */
export async function isReady(): Promise<boolean> {
  try {
    if (!schemaReady) {
      schemaReady = (await hasRequiredMigrations()) && (await connectedAsRestrictedRole());
    } else {
      await prisma.$queryRaw`SELECT 1`;
    }

    return schemaReady;
  } catch {
    return false;
  }
}

/** Once the schema has been found current it stays so: migrations are not undone. */
let schemaReady = false;
let required: Promise<string[]> | undefined;

/** The migrations this build ships, read once from the image. */
function requiredMigrations(): Promise<string[]> {
  required ??= readdir(path.join(process.cwd(), "prisma", "migrations"), { withFileTypes: true }).then(
    (entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
    (error: unknown) => {
      required = undefined;
      throw error;
    }
  );

  return required;
}

async function hasRequiredMigrations(): Promise<boolean> {
  const needed = await requiredMigrations();
  // Fails while the table does not exist yet: a database the migration step has not reached.
  const rows = await prisma.$queryRaw<{ migration_name: string }[]>`
    SELECT migration_name FROM "_prisma_migrations"
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
  const applied = new Set(rows.map((row) => row.migration_name));

  return needed.length > 0 && needed.every((name) => applied.has(name));
}

/** Whether the policies bind the role this process is connected with. */
async function connectedAsRestrictedRole(): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ role: string; unbound: boolean }[]>`
    SELECT current_user::text AS role,
           (r.rolsuper OR r.rolbypassrls OR EXISTS (
              SELECT 1 FROM pg_class c
              WHERE c.relnamespace = current_schema()::regnamespace
                AND c.relname = 'Workspace'
                AND (NOT c.relrowsecurity OR pg_has_role(current_user, c.relowner, 'USAGE'))
            )) AS unbound
    FROM pg_roles r WHERE r.rolname = current_user`;
  const row = rows[0];

  if (!row || row.unbound) {
    if (!reportedUnbound) {
      reportedUnbound = true;
      console.error(
        JSON.stringify({
          event: "database-role-not-restricted",
          role: row?.role ?? null,
          hint: "The app must connect with its own restricted role; see docs/user-guide/deployment.md, Database roles."
        })
      );
    }

    return false;
  }

  return true;
}

let reportedUnbound = false;
