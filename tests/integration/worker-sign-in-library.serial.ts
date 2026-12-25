import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, describe, test } from "node:test";

import { PgBoss } from "pg-boss";

import { prisma } from "./ownerPrisma";
import { sendJob } from "../../src/server/jobs/jobQueue";

/**
 * The worker signs nobody in, so it must run its jobs without the sign-in library: set up with an
 * external provider, the library asks it for its discovery document as soon as it loads (#619).
 */

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

let boss: PgBoss;

/** Stands in for the external provider and records what it is asked. */
const asked: string[] = [];
const provider = createServer((request, response) => {
  asked.push(request.url ?? "");
  response.writeHead(503).end();
});

before(async () => {
  boss = new PgBoss(databaseUrl);
  await boss.start();
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
});

after(async () => {
  provider.close();
  await boss.stop();
  await prisma.$disconnect();
});

/** Starts the worker as `pnpm worker` does, has it run one job of each kind, and returns its output. */
async function runWorker(env: Record<string, string>): Promise<string> {
  // A deleted account that is due, so that the purge does its work and not only looks for some.
  const account = await prisma.user.create({
    data: {
      email: `worker-sign-in-${randomUUID()}@ohmsweetohm.local`,
      name: "Purged by the worker",
      deletedAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
    }
  });
  let output = "";
  const child = spawn(
    "node",
    [
      "--import",
      "tsx",
      "--import",
      "./tests/integration/fixtures/report-sign-in-library.mjs",
      "scripts/workspace-deletion-worker.ts"
    ],
    {
      env: { ...process.env, TSX_TSCONFIG_PATH: "scripts/tsconfig.json", ...env },
      stdio: ["ignore", "pipe", "pipe"]
    }
  );
  const exited = once(child, "exit");
  const collect = (chunk: Buffer) => (output += chunk.toString());

  child.stdout.on("data", collect);
  child.stderr.on("data", collect);

  const waitFor = async (text: string) => {
    for (let tries = 0; !output.includes(text); tries += 1) {
      assert.ok(tries < 600 && child.exitCode === null, `no "${text}" from the worker:\n${output}`);
      await sleep(100);
    }
  };

  try {
    await waitFor('"worker-started"');
    await sendJob(boss, "retention-check", {});
    await sendJob(boss, "account-purge", {});
    await sendJob(boss, "ended-records-removal", {});
    await sendJob(boss, "feedback-retention", {});
    await sendJob(boss, "workspace-deletion", { workspaceId: randomUUID(), triggeredBy: "manual" });

    await waitFor('"retention-sweep-complete"');
    await waitFor(`"account-purged","userId":"${account.id}"`);
    await waitFor('"ended-records-removed"');
    await waitFor('"feedback-retention-complete"');
    // Queued by the worker itself as it starts.
    await waitFor('"feedback-fix-delivery-complete"');
    await waitFor('"workspace-deletion-started"');
  } finally {
    child.kill("SIGTERM");
    await exited;
  }

  return output;
}

describe("the worker and the sign-in library (#619)", () => {
  test("local identity: the worker runs its jobs without loading it", async () => {
    const output = await runWorker({ OSO_IDENTITY_SOURCE: "local", OSO_FEEDBACK_RETENTION_DAYS: "30d" });

    assert.doesNotMatch(output, /sign-in-library-loaded/);
    // A wrong retention setting is said once, however many jobs run (#668).
    assert.equal(output.split('"setting":"OSO_FEEDBACK_RETENTION_DAYS"').length - 1, 1);
  });

  test("external identity: the worker runs its jobs without loading it or asking the provider", async () => {
    const { port } = provider.address() as { port: number };
    const output = await runWorker({
      OSO_IDENTITY_SOURCE: "external",
      OSO_FEEDBACK_RETENTION_DAYS: "",
      OSO_OIDC_ISSUER: `http://127.0.0.1:${port}`,
      OSO_OIDC_CLIENT_ID: "oso-worker-test",
      OSO_OIDC_CLIENT_SECRET: "worker-test-secret",
      OSO_OIDC_ACCOUNT_URL: "https://id.example.test/account",
      BETTER_AUTH_URL: "http://localhost:3000"
    });

    assert.doesNotMatch(output, /sign-in-library-loaded/);
    assert.doesNotMatch(output, /Better Auth/);
    assert.doesNotMatch(output, /setting-ignored/);
    assert.deepEqual(asked, []);
  });
});
