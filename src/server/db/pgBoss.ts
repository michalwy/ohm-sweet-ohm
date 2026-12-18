import { PgBoss } from "pg-boss";

import { getAppDatabaseUrl, getMigrationDatabaseUrl } from "@/server/db/databaseRoles";

let bossInstance: PgBoss | null = null;

/**
 * The job queue of a running process. It connects as the app's restricted role (#554), which may
 * read and write the queue's rows and not change its tables: those are installed and upgraded by
 * the migration step (below), and a process only checks that they are there.
 */
export async function getPgBoss(): Promise<PgBoss> {
  if (bossInstance) {
    return bossInstance;
  }

  const boss = new PgBoss({ connectionString: getAppDatabaseUrl(), migrate: false });
  await boss.start();
  bossInstance = boss;
  return boss;
}

/**
 * Installs or upgrades the job queue's own tables (pg-boss's schema) and stops: part of the
 * migration step (`pnpm migrate`, #550), run as the migration role. A process that starts the queue
 * afterwards only checks that the tables are the version it expects.
 */
export async function migrateQueueSchema(): Promise<void> {
  const boss = new PgBoss({ connectionString: getMigrationDatabaseUrl(), supervise: false, schedule: false });

  await boss.start();
  await boss.stop({ graceful: false });
}
