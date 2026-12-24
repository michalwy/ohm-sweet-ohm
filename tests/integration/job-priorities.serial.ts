import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";

import { PgBoss } from "pg-boss";

import { prisma } from "./ownerPrisma";
import { jobPriority } from "../../src/server/jobs/jobClasses";
import { sendJob } from "../../src/server/jobs/jobQueue";
import { raiseAllOverdueJobs } from "../../src/server/jobs/worker";
import { deletionJobClass, type WorkspaceDeletionJobData } from "../../src/server/workspaces/deletionQueue";

const connectionString =
  process.env.DATABASE_URL ??
  "postgresql://oso:oso_e2e_password@localhost:5433/ohm_sweet_ohm_e2e?schema=public";

const QUEUE = "workspace-deletion";

let boss: PgBoss;

before(async () => {
  boss = new PgBoss(connectionString);
  await boss.start();
  await boss.createQueue(QUEUE);
  for (const queue of ["retention-check", "account-purge", "feedback-fix-delivery"]) {
    await boss.createQueue(queue);
  }
});

beforeEach(async () => {
  await boss.deleteAllJobs(QUEUE);
});

after(async () => {
  await boss.deleteAllJobs(QUEUE);
  await boss.stop();
  await prisma.$disconnect();
});

/** A deletion job as the app queues it; the workspace need not exist, nothing runs it here. */
async function queue(triggeredBy: WorkspaceDeletionJobData["triggeredBy"]): Promise<string> {
  const id = await sendJob(boss, QUEUE, { workspaceId: randomUUID(), triggeredBy }, deletionJobClass(triggeredBy));
  assert.ok(id);
  return id;
}

/** Makes a job `minutes` older, as if it had waited that long. */
async function age(id: string, minutes: number) {
  await prisma.$executeRaw`
    UPDATE pgboss.job
    SET created_on = created_on - make_interval(mins => ${minutes}::int),
        start_after = start_after - make_interval(mins => ${minutes}::int)
    WHERE id = ${id}::uuid
  `;
}

async function takeNext(): Promise<string> {
  const [job] = await boss.fetch<WorkspaceDeletionJobData>(QUEUE);
  assert.ok(job, "a job should be waiting");
  return job.id;
}

async function priorityOf(id: string): Promise<number> {
  const job = await boss.getJobById(QUEUE, id);
  assert.ok(job);
  return job.priority;
}

describe("job priorities (#617)", () => {
  test("a deletion a person asked for is taken before older ones from the sweep", async () => {
    const swept = await queue("retention-expiry");
    const recovered = await queue("scheduled-without-job");
    const asked = await queue("manual");
    await age(swept, 60);

    await raiseAllOverdueJobs(boss);

    assert.equal(await takeNext(), asked);
    assert.equal(await takeNext(), swept);
    assert.equal(await takeNext(), recovered);
  });

  test("one from the sweep is not held back beyond its limit, whatever people ask for", async () => {
    const asked = [await queue("manual"), await queue("manual")];
    for (const id of asked) await age(id, 25 * 60);
    const swept = await queue("retention-expiry");
    await age(swept, 24 * 60);

    await raiseAllOverdueJobs(boss);

    assert.equal(await takeNext(), swept);
    assert.equal(await takeNext(), asked[0]);
  });

  test("a retried deletion keeps its class", async () => {
    const id = await queue("manual");
    const asRetried = async () => {
      assert.equal(await takeNext(), id);
      await boss.fail(QUEUE, id);
      await raiseAllOverdueJobs(boss);
      assert.equal(await priorityOf(id), jobPriority("background"));
    };

    // Retried by the queue itself, twice, and then by the worker at its start.
    await asRetried();
    await asRetried();
    assert.equal(await takeNext(), id);
    await boss.fail(QUEUE, id);
    assert.equal((await boss.getJobById(QUEUE, id))?.state, "failed");
    await boss.retry(QUEUE, id);
    await raiseAllOverdueJobs(boss);

    assert.equal(await priorityOf(id), jobPriority("background"));
  });

  test("a job queued without a class still runs, in the class of who asked for it", async () => {
    const swept = await queue("retention-expiry");
    const unclassed = await boss.send(QUEUE, { workspaceId: randomUUID(), triggeredBy: "manual" });
    assert.ok(unclassed);

    await raiseAllOverdueJobs(boss);

    assert.equal(await priorityOf(unclassed), jobPriority("background"));
    assert.equal(await takeNext(), unclassed);
    assert.equal(await takeNext(), swept);
  });
});
