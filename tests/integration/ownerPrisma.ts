/**
 * The tests' own database client (#554, ADR 0047).
 *
 * It connects as the migration role, which owns the tables and is therefore not bound by row-level
 * security: a test uses it to prepare rows in any workspace and to look at what the code under test
 * left behind. The code under test never sees it. That code connects as the app's restricted role,
 * through the handles of `src/server/db/prisma`, exactly as it does in an installation.
 */
import { getMigrationDatabaseUrl } from "../../src/server/db/databaseRoles";
import { createPrismaClient } from "../../src/server/db/prisma";

export const prisma = createPrismaClient(getMigrationDatabaseUrl());
