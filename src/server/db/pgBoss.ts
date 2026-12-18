import { PgBoss } from "pg-boss";

const connectionString =
  process.env.DATABASE_URL ??
  "postgresql://oso:oso_dev_password@localhost:5432/ohm_sweet_ohm?schema=public";

let bossInstance: PgBoss | null = null;

export async function getPgBoss(): Promise<PgBoss> {
  if (bossInstance) {
    return bossInstance;
  }

  const boss = new PgBoss(connectionString);
  await boss.start();
  bossInstance = boss;
  return boss;
}

/**
 * Installs or upgrades the job queue's own tables (pg-boss's schema) and stops: part of the
 * migration step (`pnpm migrate`, #550). A process that starts the queue afterwards finds nothing
 * to do; pg-boss still checks at every start, under a lock of its own, so an installation whose
 * start command predates the step keeps working.
 */
export async function migrateQueueSchema(): Promise<void> {
  const boss = new PgBoss({ connectionString, supervise: false, schedule: false });

  await boss.start();
  await boss.stop({ graceful: false });
}
