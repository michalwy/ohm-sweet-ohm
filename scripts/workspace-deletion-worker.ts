import { startWorker, stopWorkerOnSignals } from "@/server/jobs/worker";
import { flushTelemetry, reportError } from "@/server/telemetry/telemetry";

// The background worker (`pnpm worker`): its queues and its clean stop are in
// src/server/jobs/worker.ts (#550).
startWorker()
  .then((boss) => stopWorkerOnSignals(boss))
  .catch(async (err) => {
    console.error(JSON.stringify({ event: "worker-fatal", error: String(err) }));
    reportError(err);
    await flushTelemetry(2_000);
    process.exit(1);
  });
