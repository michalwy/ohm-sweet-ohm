import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, beforeEach, describe, mock, test } from "node:test";

import { PgBoss } from "pg-boss";
import { z } from "zod";

import { toActionErrorCode } from "../../src/server/actionErrors";
import { implementOperation } from "../../src/server/api/execute";
import { defineOperation } from "../../src/server/api/operations";
import { restOperation } from "../../src/server/api/rest";
import { listUnitsOperation } from "../../src/server/units/unitOperations";
import { workspaceDb } from "../../src/server/db/prisma";
import type { JobKind } from "../../src/server/jobs/jobClasses";
import { workJobs } from "../../src/server/jobs/jobQueue";
import { flushTelemetry, reportError } from "../../src/server/telemetry/telemetry";
import { createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * Unexpected errors reported to a configured address (#657, ADR 0054), with a small server in its place:
 * what arrives, that no value is in it, and that an address that does not answer holds nothing up.
 * `tests/unit/telemetryOff.test.ts` has the proof that nothing is sent without the settings, and
 * `replicas.test.ts` the same from a production build.
 */

type Received = {
  api_key: string;
  batch: { event: string; distinct_id: string; uuid: string; timestamp: string; properties: Record<string, unknown> }[];
};
type Exception = { type: string; value: string; stacktrace?: { frames: { filename: string; lineno: number }[] } };

const VALUE = "VALUE-OF-THE-CALL";
const TOKEN = "token-of-the-project";

let server: Server;
let received: { path: string; text: string; body: Received }[] = [];
let answer: (response: ServerResponse) => void;

before(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];

    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString();

      received.push({ path: request.url ?? "", text, body: JSON.parse(text) as Received });
      answer(response);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  process.env.OSO_TELEMETRY = "errors";
  process.env.OSO_TELEMETRY_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.OSO_TELEMETRY_TOKEN = TOKEN;
  process.env.OSO_TELEMETRY_UNIT = "workshop";
  mock.method(console, "error", () => undefined);
});

after(async () => {
  server.closeAllConnections();
  server.close();
  await once(server, "close");
});

beforeEach(async () => {
  await flushTelemetry(1_000);
  received = [];
  answer = (response) => response.end("{}");
});

async function reported() {
  await flushTelemetry(5_000);
  assert.equal(received.length, 1, "one report");

  const [{ path, text, body }] = received;

  assert.equal(path, "/batch/");
  assert.equal(body.api_key, TOKEN);
  assert.equal(body.batch.length, 1);
  assert.ok(!text.includes(VALUE), text);

  const [event] = body.batch;

  assert.equal(event.event, "$exception");

  return { event, properties: event.properties, exceptions: event.properties.$exception_list as Exception[] };
}

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }

  return assert.fail("it should have failed");
}

/** An operation that fails as `run` does, served under the name of a real one, whose route is known. */
function failingEndpoint(run: (workspaceId: string) => Promise<never>) {
  return restOperation(
    implementOperation(
      defineOperation({
        name: listUnitsOperation.name,
        description: "Test only.",
        permission: "units:read",
        input: z.object({}),
        output: z.object({})
      }),
      (actor) => run(actor.workspace.id)
    )
  );
}

describe("a report of an unexpected error (#657)", () => {
  test("holds the type, the code, our own places and where it was, and nothing else", async () => {
    const { workspace } = await createApiTestWorkspace("error-report");
    const error = await failure(() => workspaceDb(workspace.id).$queryRaw`SELECT ${VALUE}::uuid`);

    reportError(error, { route: "/w/[workspaceSlug]/parts" });

    const { event, properties, exceptions } = await reported();

    assert.deepEqual(Object.keys(event).sort(), ["distinct_id", "event", "properties", "timestamp", "uuid"]);
    assert.equal(event.distinct_id, "workshop");
    const { $exception_list: list, ...facts } = properties;
    assert.ok(Array.isArray(list));
    assert.deepEqual(facts, {
      unit: "workshop",
      release: "dev",
      service: "app",
      route: "/w/[workspaceSlug]/parts",
      error_code: "P2010",
      $exception_level: "error",
      $process_person_profile: false,
      $geoip_disable: true,
      $ip: null
    });
    assert.equal(exceptions[0].type, "PrismaClientKnownRequestError");
    assert.equal(exceptions[0].value, "P2010: (message left out)");
  });

  test("real errors of the database and of validation keep their values to themselves", async () => {
    const { workspace } = await createApiTestWorkspace("error-values");
    const db = workspaceDb(workspace.id);
    const unit = { workspaceId: workspace.id, name: VALUE, normalizedName: VALUE, symbol: VALUE, allowsFraction: false };

    await db.unit.create({ data: unit });

    const failures = [
      () => db.unit.create({ data: unit }),
      () => db.unit.create({ data: { ...unit, bogus: VALUE } as never }),
      () => db.unit.create({ data: { ...unit, name: `${VALUE}\u0000`, normalizedName: `${VALUE}2` } }),
      async () => z.object({ name: z.literal("a") }).parse({ name: VALUE, [VALUE]: VALUE }),
      async () => JSON.parse(VALUE) as unknown
    ];

    for (const run of failures) {
      received = [];
      reportError(await failure(run));

      const { exceptions } = await reported();

      assert.notEqual(exceptions[0].type, "other");
      assert.match(exceptions[0].value, /\(message left out\)$/);
    }
  });

  test("an operation of the REST API is reported by its route, and answered as before", async () => {
    const { workspace, owner } = await createApiTestWorkspace("error-route");
    const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
    const handle = failingEndpoint(async () => {
      throw new TypeError(`broke on ${VALUE}`);
    });
    const response = await handle(
      new Request(`http://localhost/api/v1/units?search=${VALUE}`, { headers: { authorization: `Bearer ${token}` } })
    );

    assert.equal(response.status, 500);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, "internal-error");

    const { properties, exceptions } = await reported();

    assert.equal(properties.route, "/api/v1/units");
    assert.equal(exceptions[0].type, "TypeError");
    // The innermost call last; the test itself is no code of the app.
    assert.equal(exceptions[0].stacktrace?.frames.at(-1)?.filename, "src/server/api/execute.ts");
  });

  test("a domain code is no unexpected error, and one error is reported once", async () => {
    assert.equal(toActionErrorCode(new Error("unit-not-found"), "internal-error"), "unit-not-found");
    await flushTelemetry(1_000);
    assert.equal(received.length, 0);

    const error = new Error("It broke");
    assert.equal(toActionErrorCode(error, "internal-error"), "internal-error");
    reportError(error);
    await reported();
  });

  test("a job that fails is reported with its kind, and fails as before", async () => {
    const boss = new PgBoss(process.env.DATABASE_URL ?? "");
    const kind = `telemetry-${uniqueSuffix()}` as JobKind;

    await boss.start();

    try {
      await boss.createQueue(kind, { retryLimit: 0 });
      await workJobs(boss, kind, async () => {
        throw new RangeError(VALUE);
      });

      const id = await boss.send(kind, {});
      assert.ok(id);

      let state: string | undefined;
      for (let tries = 0; tries < 100 && state !== "failed"; tries += 1) {
        await sleep(100);
        state = (await boss.findJobs(kind, { id }))[0]?.state;
      }

      assert.equal(state, "failed");

      const { properties, exceptions } = await reported();

      assert.equal(properties.route, `job:${kind}`);
      assert.equal(exceptions[0].type, "RangeError");
    } finally {
      await boss.deleteQueue(kind);
      await boss.stop({ graceful: false });
    }
  });

  test("an address that does not answer, refuses or is not there delays and breaks nothing, and the log says so once", async () => {
    const warned = mock.method(console, "warn", () => undefined);
    const { workspace, owner } = await createApiTestWorkspace("error-silent");
    const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
    const handle = failingEndpoint(async () => {
      throw new Error("It broke");
    });
    const call = () =>
      handle(new Request("http://localhost/api/v1/units", { headers: { authorization: `Bearer ${token}` } }));

    // It takes the report and never answers: a report gives up after 5 s, the request must not wait for it.
    const held: ServerResponse[] = [];
    answer = (response) => held.push(response);

    const startedAt = performance.now();
    assert.equal((await call()).status, 500);
    assert.ok(performance.now() - startedAt < 2_000, "the request did not wait");

    await flushTelemetry(7_000);
    assert.equal(held.length, 1, "the report was on its way");

    // It refuses.
    answer = (response) => response.writeHead(500).end();
    assert.equal((await call()).status, 500);
    await flushTelemetry(1_000);

    // It sends elsewhere: that is not followed.
    received = [];
    answer = (response) => response.writeHead(307, { location: "/elsewhere" }).end();
    assert.equal((await call()).status, 500);
    await flushTelemetry(1_000);
    assert.deepEqual(received.map(({ path }) => path), ["/batch/"]);

    // Nobody is there.
    const url = process.env.OSO_TELEMETRY_URL;
    process.env.OSO_TELEMETRY_URL = "http://127.0.0.1:1";
    assert.equal((await call()).status, 500);
    await flushTelemetry(1_000);
    process.env.OSO_TELEMETRY_URL = url;

    const lines = warned.mock.calls.map(({ arguments: [line] }) => String(line));
    warned.mock.restore();

    assert.equal(lines.filter((line) => line.includes("telemetry-not-sent")).length, 1, lines.join("\n"));
    assert.ok(!lines.join().includes(TOKEN));
  });

  test("a flood of errors is cut off", async () => {
    mock.method(console, "warn", () => undefined);
    for (let index = 0; index < 50; index += 1) {
      reportError(new Error("again"));
    }

    await flushTelemetry(5_000);
    assert.ok(received.length > 0 && received.length <= 10, String(received.length));
  });
});
