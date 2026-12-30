import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, mock, test } from "node:test";

import { POST } from "../../src/app/api/browser-errors/route";
import { auth } from "../../src/server/auth/auth";
import { setRateLimitNamespace } from "../../src/server/db/rateLimits";
import { BROWSER_ERROR_MAX_BYTES, BROWSER_ERROR_RATE_LIMIT } from "../../src/server/telemetry/browserErrors";
import { flushTelemetry } from "../../src/server/telemetry/telemetry";
import { prisma } from "./ownerPrisma";
import { uniqueSuffix } from "./apiFixtures";

/**
 * The address that takes errors of signed-in people's browsers (#658, ADR 0054): who it takes them from,
 * its limits, and that nothing a page makes up gets into a report. `tests/unit/browserErrors.test.ts` has
 * what a page sends, and `replicas.test.ts` a production build with and without the settings.
 */

setRateLimitNamespace(`browser-errors-${uniqueSuffix()}:`);

const VALUE = "VALUE-SOMEBODY-TYPED";
const FILE = "_next/static/chunks/0a1b.js";

let server: Server;
let received: string[] = [];

before(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push(Buffer.concat(chunks).toString());
      response.end("{}");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  mock.method(console, "warn", () => undefined);
});

after(async () => {
  server.closeAllConnections();
  server.close();
  await once(server, "close");
});

beforeEach(() => {
  received = [];
  process.env.OSO_TELEMETRY = "errors";
  process.env.OSO_TELEMETRY_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.OSO_TELEMETRY_TOKEN = "token-of-the-project";
  process.env.OSO_TELEMETRY_UNIT = "workshop";
});

async function signedIn() {
  process.env.OSO_AUTH_ALLOW_SIGN_UP = "1";
  const email = `browser-errors-${randomBytes(4).toString("hex")}@example.test`;
  const password = "correct horse battery staple";
  const { user } = await auth.api.signUpEmail({ body: { name: VALUE, email, password } });
  const answer = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });

  return { userId: user.id, email, cookie: (answer.headers.get("set-cookie") ?? "").split(";")[0] };
}

const anError = (changes: object = {}) => ({
  type: "TypeError",
  code: null,
  message: null,
  places: [{ file: FILE, line: 1, column: 42 }],
  ...changes
});

const aBody = (changes: object = {}) => ({
  build: "",
  route: "/w/[workspaceSlug]/parts",
  errors: [anError()],
  ...changes
});

/** The status of the answer, once what it caused has been sent. */
async function post(cookie: string | null, body: unknown, headers: Record<string, string> = {}) {
  const response = await POST(
    new Request("http://localhost/api/browser-errors", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
        ...(cookie ? { cookie } : {}),
        ...headers
      },
      body: typeof body === "string" ? body : JSON.stringify(body)
    })
  );

  assert.equal(await response.text(), "");
  await flushTelemetry(5_000);

  return response.status;
}

describe("an error of a browser at the server (#658)", () => {
  test("is passed on with the form of a report, and says that it is a browser's", async () => {
    const { cookie, userId, email } = await signedIn();

    assert.equal(await post(cookie, aBody()), 204);
    assert.equal(received.length, 1);

    const { batch } = JSON.parse(received[0]);
    assert.equal(batch.length, 1);
    assert.equal(batch[0].event, "$exception");
    assert.equal(batch[0].distinct_id, "workshop");
    assert.deepEqual(batch[0].properties, {
      unit: "workshop",
      release: "dev",
      service: "browser",
      route: "/w/[workspaceSlug]/parts",
      error_code: null,
      $exception_level: "error",
      $exception_list: [
        {
          type: "TypeError",
          value: "(message left out)",
          mechanism: { type: "generic", handled: true, synthetic: false },
          stacktrace: {
            type: "raw",
            frames: [
              { platform: "web:javascript", filename: FILE, function: "?", lineno: 1, colno: 42, in_app: true }
            ]
          }
        }
      ],
      $process_person_profile: false,
      $geoip_disable: true,
      $ip: null
    });
    for (const who of [userId, email, VALUE]) assert.ok(!received[0].includes(who));
  });

  test("nothing a page makes up gets through: unknown fields, and known ones that are not of the form", async () => {
    const { cookie } = await signedIn();
    const madeUp = {
      build: "",
      route: `/w/${VALUE}/parts`,
      title: VALUE,
      userId: VALUE,
      errors: [
        {
          type: `Error ${VALUE}`,
          code: `at ${VALUE}`,
          message: `Failed to fetch ${VALUE}`,
          stack: VALUE,
          places: [
            { file: `src/${VALUE}.ts`, line: 1, column: 1 },
            { file: `${FILE}?${VALUE}`, line: 1, column: 1 },
            { file: `../${VALUE}/${FILE}`, line: 1, column: 1 },
            { file: FILE, line: 7, column: 8, function: VALUE, source: VALUE }
          ]
        },
        anError({ message: "Failed to fetch" })
      ]
    };

    assert.equal(await post(cookie, madeUp), 204);
    assert.equal(received.length, 1);
    assert.ok(!received[0].includes(VALUE), received[0]);

    const { properties } = JSON.parse(received[0]).batch[0];
    assert.equal(properties.route, "other");
    assert.deepEqual(
      properties.$exception_list.map(({ type, value }: { type: string; value: string }) => [type, value]),
      [
        ["other", "other: (message left out)"],
        ["TypeError", "Failed to fetch"]
      ]
    );
    assert.equal(properties.$exception_list[0].stacktrace.frames.length, 1);
  });

  test("is refused without a session, from another site, and when it is not a report", async () => {
    const { cookie } = await signedIn();

    assert.equal(await post(null, aBody()), 401);
    assert.equal(await post("better-auth.session_token=made-up", aBody()), 401);
    assert.equal(await post(cookie, aBody(), { "sec-fetch-site": "cross-site" }), 403);
    assert.equal(await post(cookie, aBody(), { "content-type": "text/plain" }), 403);

    for (const body of [
      "not json",
      "[]",
      aBody({ errors: [] }),
      aBody({ errors: Array.from({ length: 5 }, () => anError()) }),
      aBody({ errors: [anError({ places: Array.from({ length: 31 }, () => ({ file: FILE, line: 1, column: 1 })) })] }),
      aBody({ errors: [anError({ places: [{ file: FILE, line: VALUE, column: 1 }] })] })
    ]) {
      assert.equal(await post(cookie, body), 400, JSON.stringify(body));
    }

    assert.equal(received.length, 0);
  });

  test("is refused when it is too large, and when one person sends too many", async () => {
    const [one, another] = await Promise.all([signedIn(), signedIn()]);

    assert.equal(await post(one.cookie, aBody({ filler: "x".repeat(BROWSER_ERROR_MAX_BYTES) })), 413);
    assert.equal(received.length, 0);

    for (let sent = 1; sent < BROWSER_ERROR_RATE_LIMIT.limit; sent += 1) {
      assert.equal(await post(one.cookie, aBody()), 204);
    }

    assert.equal(received.length, BROWSER_ERROR_RATE_LIMIT.limit - 1);
    assert.equal(await post(one.cookie, aBody()), 429);
    assert.equal(received.length, BROWSER_ERROR_RATE_LIMIT.limit - 1);
    assert.equal(await post(another.cookie, aBody()), 204);
  });

  test("nothing is taken, looked at or passed on while the installation does not report errors", async () => {
    const { cookie, userId } = await signedIn();

    for (const setting of ["OSO_TELEMETRY", "OSO_TELEMETRY_URL", "OSO_TELEMETRY_TOKEN"]) {
      const value = process.env[setting];
      delete process.env[setting];
      assert.equal(await post(cookie, aBody()), 404, setting);
      assert.equal(await post(null, "not json"), 404, setting);
      process.env[setting] = value;
    }

    process.env.OSO_TELEMETRY = "off";
    assert.equal(await post(cookie, aBody()), 404);

    assert.equal(received.length, 0);
    assert.equal(await prisma.rateLimitWindow.count({ where: { key: { contains: userId } } }), 0);
  });
});
