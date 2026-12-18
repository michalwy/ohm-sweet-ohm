import { migrateQueueSchema } from "@/server/db/pgBoss";

// The second half of the migration step (`pnpm migrate`, #550): after `prisma migrate deploy`, the
// job queue's own tables.
migrateQueueSchema()
  .then(() => {
    console.log(JSON.stringify({ event: "queue-schema-migrated" }));
  })
  .catch((err) => {
    console.error(JSON.stringify({ event: "queue-schema-migration-failed", error: String(err) }));
    process.exit(1);
  });
