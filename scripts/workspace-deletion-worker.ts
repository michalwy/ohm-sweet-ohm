import { startWorker, stopWorkerOnSignals } from "@/server/jobs/worker";

// The background worker (`pnpm worker`): its queues and its clean stop are in
// src/server/jobs/worker.ts (#550).
startWorker()
  .then((boss) => stopWorkerOnSignals(boss))
  .catch((err) => {
    console.error(JSON.stringify({ event: "worker-fatal", error: String(err) }));
    process.exit(1);
  });
