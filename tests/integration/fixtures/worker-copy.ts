import { setTimeout as sleep } from "node:timers/promises";

import { startWorker, stopWorkerOnSignals } from "@/server/jobs/worker";

/**
 * One copy of the worker for `replicas.test.ts` (#550): the worker's own start and clean stop
 * (`startWorker`, `stopWorkerOnSignals`), serving only the test's queue, `REPLICA_TEST_QUEUE`, so it
 * takes no job of the other test files. A job sleeps `data.ms` and prints when it starts and ends.
 */
const queue = process.env.REPLICA_TEST_QUEUE;

if (!queue) {
  throw new Error("REPLICA_TEST_QUEUE is required");
}

const copy = process.env.REPLICA_COPY ?? "?";

startWorker(async (boss) => {
  await boss.createQueue(queue);
  await boss.work<{ ms: number }>(queue, { pollingIntervalSeconds: 0.5 }, async ([job]) => {
    console.log(JSON.stringify({ event: "test-job-start", copy, id: job.id }));
    await sleep(job.data.ms);
    console.log(JSON.stringify({ event: "test-job-done", copy, id: job.id }));
  });
})
  .then((boss) => stopWorkerOnSignals(boss))
  .catch((err) => {
    console.error(JSON.stringify({ event: "worker-fatal", error: String(err) }));
    process.exit(1);
  });
