import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, describe, test } from "node:test";

import { PgBoss } from "pg-boss";

import { prisma } from "./ownerPrisma";
import { workspacePages } from "../../src/app/workspace-pages";
import { BROWSER_FILE } from "../../src/lib/browserErrorForm";
import { FILE_UPLOAD_HEADER } from "../../src/lib/equipmentFiles";
import { ATTACHMENT_RESPONSE_HEADERS } from "../../src/server/feedback/feedbackAttachmentPolicy";
import { feedbackNumber } from "../../src/server/feedback/feedbackNumber";
import { FEEDBACK_RATE_LIMIT } from "../../src/server/feedback/feedbackPolicy";
import { usageCountingCopy } from "../../src/app/usage-counting-copy";
import { createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * Several copies of the app against one database (#550, ADR 0046), as separate processes started the
 * way the container image starts them: the web process is `next start` of a production build, run by
 * node itself; the worker copies run the worker's own start and clean stop
 * (`fixtures/worker-copy.ts`). The build takes about a minute, so what else needs a production build
 * is here too: how the workspace pages are answered (#578), the reporter's feedback pages (#651),
 * what a page opened before an update relies on (#676), the headers of every answer (#843), and reports of errors (#657, #658).
 */

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const DIST_DIR = ".next-e2e";
const PUBLIC_URL = "http://localhost:3999";
const SECRET = `replicas-test-secret-${uniqueSuffix()}-${uniqueSuffix()}-${uniqueSuffix()}`;
const NEXT = ["node_modules/next/dist/bin/next"];

type Copy = { name: string; child: ChildProcess; output: string[]; exited: Promise<number | null> };

const copies: Copy[] = [];

function spawnCopy(name: string, command: string, args: string[], env: Record<string, string>): Copy {
  const child = spawn(command, args, {
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", ...env },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const output: string[] = [];
  const collect = (chunk: Buffer) => output.push(...chunk.toString().split("\n").filter(Boolean));

  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);

  const exited = once(child, "exit").then(([code]) => code as number | null);
  const copy = { name, child, output, exited };

  copies.push(copy);

  return copy;
}

async function freePort(): Promise<number> {
  const server = createServer();

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();
  server.close();

  assert.ok(address && typeof address === "object");
  return address.port;
}

/** Runs a command to its end; rejects with its output when it fails. */
async function run(command: string, args: string[], env: Record<string, string>) {
  const copy = spawnCopy(`${command} ${args.join(" ")}`, command, args, env);
  const code = await copy.exited;

  copies.splice(copies.indexOf(copy), 1);

  if (code !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with ${code}:\n${copy.output.slice(-40).join("\n")}`);
  }
}

type Web = Copy & { url: string; port: number };

async function startWeb(name: string, database: string, env: Record<string, string> = {}): Promise<Web> {
  const port = await freePort();
  const copy = spawnCopy(name, "node", [...NEXT, "start", "-p", String(port), "-H", "127.0.0.1"], {
    NEXT_DIST_DIR: DIST_DIR,
    DATABASE_URL: database,
    BETTER_AUTH_URL: PUBLIC_URL,
    BETTER_AUTH_SECRET: SECRET,
    // In-app feedback is off by default (#546); its limits are what the copies share here.
    OSO_FEEDBACK_ENABLED: "1",
    ...env
  });
  const web = { ...copy, url: `http://127.0.0.1:${port}`, port };

  for (let tries = 0; tries < 120; tries += 1) {
    if ((await fetch(`${web.url}/api/health/live`).catch(() => null))?.ok) {
      return web;
    }

    await sleep(500);
  }

  throw new Error(`${name} did not come up:\n${copy.output.slice(-40).join("\n")}`);
}

async function status(url: string) {
  const response = await fetch(url);

  return { code: response.status, body: (await response.json()) as unknown };
}

function mcpBody(id: number, method: string, params: Record<string, unknown>) {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params });
}

function mcpHeaders(token: string) {
  return {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2025-11-25"
  };
}

async function sendFeedback(web: Web, token: string, message: string) {
  const response = await fetch(`${web.url}/api/mcp`, {
    method: "POST",
    headers: mcpHeaders(token),
    body: mcpBody(1, "tools/call", { name: "send_feedback", arguments: { kind: "idea", message } })
  });

  assert.equal(response.status, 200);

  return (await response.text()).includes("feedback-rate-limited") ? "limited" : "saved";
}

function eventsOf(copy: Copy, event: string) {
  return copy.output
    .filter((line) => line.startsWith("{"))
    .map((line) => {
      try {
        return JSON.parse(line) as { event?: string; id?: string };
      } catch {
        return {};
      }
    })
    .filter((entry) => entry.event === event);
}

async function waitFor(what: string, check: () => boolean | Promise<boolean>, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;

  while (Date.now() < until) {
    if (await check()) {
      return;
    }

    await sleep(200);
  }

  throw new Error(`timed out waiting for ${what}`);
}

let freshDatabase: string | undefined;
let freshAppRole: string | undefined;

before(async () => {
  await run("node", [...NEXT, "build"], {
    NEXT_DIST_DIR: DIST_DIR,
    BETTER_AUTH_URL: PUBLIC_URL,
    BETTER_AUTH_SECRET: SECRET
  });
});

after(async () => {
  for (const copy of copies) {
    copy.child.kill("SIGKILL");
  }

  await Promise.all(copies.map((copy) => copy.exited));

  if (freshDatabase) {
    await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${freshDatabase}" WITH (FORCE)`);
  }

  if (freshAppRole) {
    await prisma.$executeRawUnsafe(`DROP ROLE IF EXISTS "${freshAppRole}"`);
  }
});

describe("several copies against one database (#550)", () => {
  test("ready answers not-ready until the migration step has run, and ready after", async () => {
    freshDatabase = `oso_replicas_${uniqueSuffix()}`;
    await prisma.$executeRawUnsafe(`CREATE DATABASE "${freshDatabase}"`);

    const url = new URL(databaseUrl);
    url.pathname = `/${freshDatabase}`;

    // A second database on the same server is a second installation, with an app role of its own,
    // named after the database (#554): the migration step creates it, and this file removes it.
    freshAppRole = `${freshDatabase}_app`;

    const web = await startWeb("web on an empty database", url.toString());

    assert.deepEqual(await status(`${web.url}/api/health/live`), { code: 200, body: { status: "alive" } });
    assert.deepEqual(await status(`${web.url}/api/health/ready`), { code: 503, body: { status: "not-ready" } });

    await run("pnpm", ["migrate"], { DATABASE_URL: url.toString() });

    assert.deepEqual(await status(`${web.url}/api/health/ready`), { code: 200, body: { status: "ready" } });

    web.child.kill("SIGTERM");
    await web.exited;
  });

  test("two web copies share their limits; one finishes the request in hand when told to stop", async () => {
    const [a, b] = await Promise.all([startWeb("web A", databaseUrl), startWeb("web B", databaseUrl)]);

    assert.equal((await status(`${a.url}/api/health/ready`)).code, 200);
    assert.equal((await status(`${b.url}/api/health/ready`)).code, 200);

    // Better Auth's sign-in limit (3 in 10 s per address) holds across the copies.
    const address = `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
    const signIns: number[] = [];

    for (let index = 0; index < 4; index += 1) {
      const response = await fetch(`${(index % 2 === 0 ? a : b).url}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: PUBLIC_URL, "x-forwarded-for": address },
        body: JSON.stringify({ email: `nobody-${uniqueSuffix()}@ohmsweetohm.local`, password: "not-the-password" })
      });

      signIns.push(response.status);
    }

    assert.ok(signIns.slice(0, 3).every((code) => code !== 429), signIns.join(","));
    assert.equal(signIns[3], 429, signIns.join(","));

    // The feedback limit (five reports per reporter) holds across the copies.
    const { workspace, owner } = await createApiTestWorkspace("replicas");
    const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
    const sent: string[] = [];

    for (let index = 0; index <= FEEDBACK_RATE_LIMIT.limit; index += 1) {
      sent.push(await sendFeedback(index % 2 === 0 ? a : b, token, `Replica ${index} ${uniqueSuffix()}`));
    }

    assert.deepEqual(sent, [...Array(FEEDBACK_RATE_LIMIT.limit).fill("saved"), "limited"]);

    // A request in flight completes when its copy is told to stop; new ones are not taken.
    const body = Buffer.from(mcpBody(2, "tools/list", {}));
    const inFlight = httpRequest(`${b.url}/api/mcp`, {
      method: "POST",
      headers: { ...mcpHeaders(token), "content-length": String(body.length) }
    });
    const answered = once(inFlight, "response").then(async ([response]) => {
      const chunks: Buffer[] = [];

      for await (const chunk of response) {
        chunks.push(chunk as Buffer);
      }

      return { code: response.statusCode as number, text: Buffer.concat(chunks).toString() };
    });

    inFlight.write(body.subarray(0, 10));
    await sleep(500);
    b.child.kill("SIGTERM");
    await sleep(1000);

    await assert.rejects(fetch(`${b.url}/api/health/live`), "a stopping copy takes no new connections");

    inFlight.end(body.subarray(10));

    const response = await answered;

    assert.equal(response.code, 200, response.text.slice(0, 500));
    assert.match(response.text, /"tools"/);
    assert.ok((await b.exited) !== null, "the stopped copy exited");

    // The other copy carries on.
    assert.equal((await status(`${a.url}/api/health/ready`)).code, 200);
  });

  test("two worker copies: no job is lost or done twice when one is stopped mid-job", async () => {
    const queue = `replicas-${uniqueSuffix()}`;
    const boss = new PgBoss(databaseUrl);

    await boss.start();
    await boss.createQueue(queue);

    const worker = (name: string, stopTimeoutMs: number) =>
      spawnCopy(
        name,
        "node",
        ["node_modules/tsx/dist/cli.mjs", "--tsconfig", "scripts/tsconfig.json", "tests/integration/fixtures/worker-copy.ts"],
        { REPLICA_TEST_QUEUE: queue, REPLICA_COPY: name, OSO_WORKER_STOP_TIMEOUT_MS: String(stopTimeoutMs) }
      );
    const started = (copy: Copy, id: string) => eventsOf(copy, "test-job-start").some((entry) => entry.id === id);

    try {
      // A job longer than the first copy's stop timeout: it is given back, and another copy does it.
      const first = worker("first", 2000);
      await waitFor("the first copy to start", () => eventsOf(first, "worker-started").length > 0);
      const long = await boss.send(queue, { ms: 6000 });
      assert.ok(long);
      await waitFor("the first copy to take the long job", () => started(first, long));

      const second = worker("second", 20_000);
      await waitFor("the second copy to start", () => eventsOf(second, "worker-started").length > 0);
      const short: string[] = [];

      for (let index = 0; index < 6; index += 1) {
        const id = await boss.send(queue, { ms: 800 });
        assert.ok(id);
        short.push(id);
      }

      first.child.kill("SIGTERM");
      assert.equal(await first.exited, 0, first.output.join("\n"));

      // A third copy is stopped while it has a job in hand: it finishes it first.
      const third = worker("third", 20_000);
      await waitFor("the third copy to start", () => eventsOf(third, "worker-started").length > 0);

      for (let index = 0; index < 4; index += 1) {
        const id = await boss.send(queue, { ms: 1500 });
        assert.ok(id);
        short.push(id);
      }

      await waitFor("the third copy to take a job", () => eventsOf(third, "test-job-start").length > 0);
      const inHand = eventsOf(third, "test-job-start")[0].id;
      third.child.kill("SIGTERM");
      assert.equal(await third.exited, 0, third.output.join("\n"));
      assert.ok(eventsOf(third, "test-job-done").some((entry) => entry.id === inHand), "the job in hand was finished");

      const all = [long, ...short];

      await waitFor(
        "every job to complete",
        async () => {
          const jobs = await Promise.all(all.map((id) => boss.getJobById(queue, id)));
          return jobs.every((job) => job?.state === "completed");
        },
        90_000
      );

      const workers = [first, second, third];

      for (const id of all) {
        const done = workers.flatMap((copy) => eventsOf(copy, "test-job-done")).filter((entry) => entry.id === id);
        assert.equal(done.length, 1, `job ${id} was done ${done.length} times`);
      }

      assert.equal(eventsOf(first, "test-job-done").filter((entry) => entry.id === long).length, 0);
      assert.ok(eventsOf(first, "worker-stopped").length > 0);

      second.child.kill("SIGTERM");
      assert.equal(await second.exited, 0, second.output.join("\n"));
    } finally {
      await boss.deleteQueue(queue).catch(() => undefined);
      await boss.stop({ graceful: false });
    }
  });
});

/** A signed-in browser's cookie: a session row, and the library's signature of its token. */
async function sessionCookie(userId: string) {
  const token = randomBytes(24).toString("hex");

  await prisma.session.create({ data: { userId, token, expiresAt: new Date(Date.now() + 3_600_000) } });

  const signature = createHmac("sha256", SECRET).update(token).digest("base64");

  return `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
}

describe("how large a body a production build takes", () => {
  test("one over the limit is answered 413, sent in pieces or announced, and the copy carries on", async () => {
    const web = await startWeb("web for the bodies", databaseUrl);
    const piece = Buffer.alloc(64 * 1024, 0x20);
    const size = 512 * piece.length;

    /** Sends until the answer comes: the rest of a refused body is not waited for. */
    const send = (path: string, headers: Record<string, string>) =>
      new Promise<number | undefined>((resolve, reject) => {
        const request = httpRequest(`${web.url}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: PUBLIC_URL, ...headers }
        });
        let sent = 0;
        let answered = false;

        request.on("response", (response) => {
          answered = true;
          response.resume();
          resolve(response.statusCode);
          request.destroy();
        });
        request.on("error", (error) => (answered ? undefined : reject(error)));

        const more = () => {
          while (!answered && sent < size) {
            sent += piece.length;

            if (!request.write(piece)) {
              request.once("drain", more);
              return;
            }
          }

          request.end();
        };

        more();
      });

    for (const path of ["/api/auth/sign-out", "/api/oauth/token"]) {
      assert.equal(await send(path, {}), 413, `${path}, in pieces`);
      assert.equal(await send(path, { "content-length": String(size) }), 413, `${path}, announced`);
    }

    assert.equal((await status(`${web.url}/api/health/ready`)).code, 200);
  });
});

describe("the workspace pages of a production build (#578)", () => {
  const connectionsName = `pages-${uniqueSuffix()}`;
  let web: Web;
  let slug: string;
  let buildId: string;
  let cookie: string;
  let strangerCookie: string;

  const open = (path: string, as?: string) =>
    fetch(`${web.url}${path}`, { redirect: "manual", headers: as ? { cookie: as } : {} });

  before(async () => {
    // Named, so that this copy's connections can be told from the ones of files running beside it.
    const url = new URL(databaseUrl);
    url.searchParams.set("application_name", connectionsName);
    web = await startWeb("web for the pages", url.toString());

    const { workspace, owner } = await createApiTestWorkspace("pages");
    const stranger = await createApiTestWorkspace("pages-stranger");
    const workspaceId = workspace.id;
    const maker = await prisma.organization.create({
      data: { workspaceId, name: "Pages maker", normalizedName: "pages maker" }
    });
    const unit = await prisma.unit.create({
      data: { workspaceId, name: "piece", normalizedName: "piece", symbol: "pcs", allowsFraction: false }
    });
    const part = await prisma.part.create({
      data: { workspaceId, manufacturerId: maker.id, unitId: unit.id, catalogNumber: "PAGES-PART-1" }
    });
    const design = await prisma.design.create({
      data: { workspaceId, name: "Pages design", outputPartId: part.id }
    });
    const revision = await prisma.designRevision.create({
      data: { workspaceId, designId: design.id, revisionNumber: 1 }
    });
    const build = await prisma.build.create({
      data: { workspaceId, designRevisionId: revision.id, targetQuantity: 1 }
    });

    slug = workspace.slug;
    buildId = build.id;
    cookie = await sessionCookie(owner.id);
    strangerCookie = await sessionCookie(stranger.owner.id);
  });

  test("every page is answered inside the frame, with its own heading and link", async () => {
    for (const [path, page] of Object.entries(workspacePages)) {
      const response = await open(`/w/${slug}/${path}`, cookie);
      const html = await response.text();

      assert.equal(response.status, 200, path);
      assert.equal(html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1], page.title, path);
      // The text of the one current link, without the markup of its icon.
      const currentLinks = [...html.matchAll(/<a[^>]*aria-current="page"[^>]*>(.*?)<\/a>/gs)];
      assert.deepEqual(currentLinks.map((link) => link[1].replace(/<[^>]*>/g, "")), [page.label], path);
      assert.equal(html.match(/<aside/g)?.length, 1, `${path} has one sidebar`);
    }
  });

  test("the frame and the loading state are sent before the page's data", async () => {
    for (const path of ["parts", `builds/${buildId}/pick-list`]) {
      const content = path === "parts" ? "PAGES-PART-1" : "Pages design";
      const response = await open(`/w/${slug}/${path}`, cookie);
      const html = await response.text();
      const loading = html.indexOf('data-testid="page-loading"');

      assert.ok(loading > 0, `${path} sends a loading state`);
      assert.ok(html.indexOf(content) > loading, `${path} sends its data after the loading state`);
      assert.match(html, /Send feedback/, `${path} has the feedback form (#653)`);
    }
  });

  test("pages and route handlers share one pool of connections (#579)", async () => {
    // Far more at once than one pool's ten connections. A pool per bundle would fill, and keep, two.
    for (const path of ["/api/health/ready", `/w/${slug}/parts`]) {
      await Promise.all(Array.from({ length: 24 }, async () => (await open(path, cookie)).text()));
    }

    const [{ count }] = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM pg_stat_activity WHERE application_name = ${connectionsName}`;

    assert.ok(count > 0 && count <= 10, `${count} connections`);
  });

  test("a workspace's bare address opens its parts, for its members only (#582)", async () => {
    const member = await open(`/w/${slug}`, cookie);

    assert.equal(member.status, 307);
    assert.equal(member.headers.get("location"), `/w/${slug}/parts`);

    const signedOut = await open(`/w/${slug}`);

    assert.equal(signedOut.status, 307);
    assert.equal(signedOut.headers.get("location"), "/sign-in");

    // Whoever is not a member cannot tell the workspace from one that does not exist.
    for (const path of [`/w/${slug}`, `/w/no-such-${uniqueSuffix()}`]) {
      const stranger = await open(path, strangerCookie);

      assert.equal(stranger.status, 404, path);
      assert.equal(stranger.headers.get("location"), null, path);
      assert.doesNotMatch(await stranger.text(), /API pages|\/parts"/, path);
    }
  });

  test("who may not be here is answered as before: the frame and the loading state come after the check", async () => {
    for (const path of ["parts", "settings/general", `builds/${buildId}/pick-list`]) {
      const signedOut = await open(`/w/${slug}/${path}`);

      assert.equal(signedOut.status, 307, path);
      assert.equal(signedOut.headers.get("location"), "/sign-in", path);

      const stranger = await open(`/w/${slug}/${path}`, strangerCookie);
      const html = await stranger.text();

      assert.equal(stranger.status, 404, path);
      assert.doesNotMatch(html, /API pages|PAGES-PART-1|Pages design/, path);
      assert.doesNotMatch(html.replace(/<script[\s\S]*?<\/script>/g, ""), /page-loading|<aside/, path);
    }

    await prisma.workspace.update({ where: { slug }, data: { archivedAt: new Date() } });

    for (const path of ["", "/parts"]) {
      const archived = await open(`/w/${slug}${path}`, cookie);

      assert.equal(archived.status, 307);
      assert.equal(archived.headers.get("location"), "/workspaces?notice=workspace-archived");
    }
  });
});

describe("what every answer of a production build says to a browser (#843)", () => {
  const names = [
    "content-security-policy",
    "x-frame-options",
    "x-content-type-options",
    "referrer-policy",
    "strict-transport-security"
  ];
  const said = (response: Response) => names.map((name) => response.headers.get(name));
  const everywhere = ["frame-ancestors 'none'", "DENY", "nosniff", "strict-origin-when-cross-origin", null];

  test("no frame, no guessed type, no page's address to other sites; a feedback file keeps its own policy", async () => {
    const web = await startWeb("web for the headers", databaseUrl);
    const { owner, workspace } = await createApiTestWorkspace("headers");
    const cookie = await sessionCookie(owner.id);
    const open = (path: string, as?: string) =>
      fetch(`${web.url}${path}`, { redirect: "manual", headers: as ? { cookie: as } : {} });
    const [style] = (await readdir(`${DIST_DIR}/static`, { recursive: true })).filter((name) => name.endsWith(".css"));
    assert.ok(style);

    const answers: [path: string, code: number, as?: string][] = [
      ["/", 307],
      ["/sign-in", 200],
      ["/oauth/authorize", 200],
      [`/w/${workspace.slug}/parts`, 200, cookie],
      ["/no-such-page", 404],
      ["/api/version", 200],
      ["/api/v1/me", 401],
      ["/.well-known/oauth-authorization-server", 200],
      ["/icon-192.png", 200],
      [`/_next/static/${style}`, 200],
      // Nothing is served there, so no route has headers of its own.
      ["/admin/feedback/one/attachments/two/three", 404]
    ];

    for (const [path, code, as] of answers) {
      const response = await open(path, as);

      assert.equal(response.status, code, path);
      assert.deepEqual(said(response), everywhere, path);
    }

    await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });
    const report = await prisma.feedbackReport.create({
      data: {
        kind: "problem",
        message: `With a file ${uniqueSuffix()}`,
        userId: owner.id,
        appVersion: "dev",
        context: {},
        attachments: {
          create: { fileName: "page.html", contentType: "text/html", size: 2, data: new Uint8Array([1, 2]) }
        }
      },
      include: { attachments: true }
    });
    const file = `/admin/feedback/${report.id}/attachments/${report.attachments[0].id}`;

    for (const [as, code] of [[cookie, 200], [undefined, 404]] as const) {
      const response = await open(file, as);

      assert.equal(response.status, code);
      assert.deepEqual(said(response), [
        ATTACHMENT_RESPONSE_HEADERS["Content-Security-Policy"],
        "DENY",
        "nosniff",
        "no-referrer",
        null
      ]);
    }

    assert.match(ATTACHMENT_RESPONSE_HEADERS["Content-Security-Policy"], /default-src 'none'.*frame-ancestors 'none'; sandbox$/);

    web.child.kill("SIGTERM");
    await web.exited;
  });

  // Nothing is stored here: `stored-files.test.ts`, which runs beside this, looks at all there is in the installation.
  test("a file of an equipment record keeps its own policy, and one over 10 MB arrives whole (#911)", async () => {
    const maxMb = 11;
    const web = await startWeb("web for the files of records", databaseUrl, {
      OSO_FILE_STORE: "directory",
      OSO_FILE_STORE_DIRECTORY: "/nowhere",
      OSO_FILE_MAX_MB: String(maxMb)
    });
    const { owner, workspace } = await createApiTestWorkspace("record-files");
    const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
    const { id } = await prisma.equipment.create({ data: { workspaceId: workspace.id, name: "Scope" }, select: { id: true } });
    const files = `${web.url}/api/v1/equipment/${id}/files`;
    const authorization = `Bearer ${token}`;

    for (const [headers, code] of [[{ authorization }, 404], [{}, 401]] as const) {
      const response = await fetch(`${files}/none/content`, { headers: { ...headers } });

      assert.equal(response.status, code);
      assert.deepEqual(said(response), [
        ATTACHMENT_RESPONSE_HEADERS["Content-Security-Policy"],
        "DENY",
        "nosniff",
        "no-referrer",
        null
      ]);
    }
    assert.deepEqual(said(await fetch(files, { headers: { authorization } })), everywhere);

    // In pieces, so that only what has arrived says how large it is.
    // And one byte over the limit, no more: whoever still sends when the refusal comes may not get to read it.
    const pieces = async function* () {
      for (let sent = 0; sent < maxMb; sent += 1) yield new Uint8Array(1024 * 1024);
      yield new Uint8Array(1);
    };
    const upload = await fetch(`${files}?name=film.bin`, {
      method: "POST",
      headers: { authorization },
      body: pieces(),
      duplex: "half"
    } as unknown as RequestInit);

    assert.equal(upload.status, 413);
    assert.equal(((await upload.json()) as { error: { code: string } }).error.code, "file-too-large");

    // The same for the addresses of the Equipment page, which take the session (#897).
    const cookie = await sessionCookie(owner.id);
    const onPage = `${web.url}/api/workspaces/${workspace.slug}/equipment/${id}/files`;
    for (const [headers, error] of [[{ cookie }, "stored-file-not-found"], [{}, "workspace-not-found"]] as const) {
      const response = await fetch(`${onPage}/none?version=list`, { headers: { ...headers } });

      assert.equal(response.status, 404);
      assert.equal(((await response.json()) as { error: string }).error, error);
      assert.deepEqual(said(response), [
        ATTACHMENT_RESPONSE_HEADERS["Content-Security-Policy"],
        "DENY",
        "nosniff",
        "no-referrer",
        null
      ]);
    }
    const fromPage = await fetch(`${onPage}?name=film.bin`, {
      method: "POST",
      headers: { cookie, [FILE_UPLOAD_HEADER]: "1" },
      body: pieces(),
      duplex: "half"
    } as unknown as RequestInit);

    assert.equal(fromPage.status, 413);
    assert.deepEqual(said(fromPage), everywhere);
    assert.deepEqual(await fromPage.json(), { ok: false, error: "file-too-large", maxBytes: maxMb * 1024 * 1024 });

    web.child.kill("SIGTERM");
    await web.exited;
  });
});

describe("the reporter's feedback pages of a production build (#651, #652)", () => {
  /** The page without its scripts, whose data repeat the text, and with entities and React's comments undone. */
  const visible = (html: string) =>
    html
      .replace(/<script[\s\S]*?<\/script>/g, "")
      .replaceAll("<!-- -->", "")
      .replaceAll("&quot;", '"')
      .replaceAll("&#x27;", "'");

  test("a report shows its status, its files and who writes; a stranger's is not found", async () => {
    const web = await startWeb("web for feedback", databaseUrl);
    const { owner, workspace } = await createApiTestWorkspace("feedback-pages");
    const stranger = await createApiTestWorkspace("feedback-pages-stranger");
    const [cookie, strangerCookie] = await Promise.all([sessionCookie(owner.id), sessionCookie(stranger.owner.id)]);
    const open = (path: string, as: string) => fetch(`${web.url}${path}`, { redirect: "manual", headers: { cookie: as } });

    const empty = visible(await (await open("/feedback", cookie)).text());
    assert.match(empty, /You have not sent any yet\./);
    assert.match(empty, />Send feedback<\/button>/, "the empty list offers the form");

    const long = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    const message = `The list jumps ${uniqueSuffix()}`;
    const waiting = await prisma.feedbackReport.create({
      data: {
        kind: "problem",
        message,
        userId: owner.id,
        status: "waiting",
        appVersion: "dev",
        context: { source: "mcp" },
        lastCommentBy: "admin",
        lastCommentAt: new Date(),
        comments: { create: { author: "admin", body: "Which browser?" } },
        attachments: {
          create: { fileName: "screen.png", contentType: "image/png", size: 2048, data: new Uint8Array([1, 2]) }
        }
      }
    });
    const expired = await prisma.feedbackReport.create({
      data: {
        kind: "idea",
        message: "An old one",
        userId: owner.id,
        status: "dismissed",
        appVersion: "dev",
        context: {},
        closedAt: long
      }
    });

    const list = visible(await (await open("/feedback", cookie)).text());
    assert.deepEqual(
      [...list.matchAll(/<th [^>]*>(.*?)<\/th>/g)].map((match) => match[1]),
      ["Report", "Kind", "Status", "Last change"]
    );
    assert.ok(list.includes(message));
    assert.equal(list.match(/Sent through an assistant/g)?.length, 1, "only the report that came through MCP");
    assert.match(list, />Reply</);
    assert.doesNotMatch(list, /New reply/);

    // The menu counts it (#654): beside the link, or on the icon in the sidebar.
    for (const path of ["/workspaces", `/w/${workspace.slug}/units`]) {
      const menu = visible(await (await open(path, cookie)).text());
      assert.match(menu, /, 1 report waits for your answer</, path);
      const strangers = path === "/workspaces" ? path : `/w/${stranger.workspace.slug}/units`;
      assert.doesNotMatch(visible(await (await open(strangers, strangerCookie)).text()), /for your answer/);
    }

    // Its number (#723), in the list and on its page.
    const number = new RegExp(`Number <span[^>]*>${feedbackNumber(waiting.id)}</span> · Sent <time`);
    assert.match(list, number);

    const page = visible(await (await open(`/feedback/${waiting.id}`, cookie)).text());
    assert.match(page, number);
    assert.match(page, /Waiting on you<\/span> There is a question for you below\./);
    assert.match(page, /screen\.png · 2 KB/);
    assert.match(page, />Send feedback<\/button>/, "an open report's page has the form too (#678)");
    assert.match(page, /Support · <time/);
    assert.equal(page.match(/Answers from Support may be written by an AI assistant\./g)?.length, 1);

    const old = visible(await (await open(`/feedback/${expired.id}`, cookie)).text());
    assert.match(old, /Closed without change/);
    assert.doesNotMatch(old, /The conversation says why/, "nobody wrote, so nothing is said about it");
    assert.match(old, />Send new feedback about it<\/button>/);

    await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });
    for (const path of ["/workspaces", "/admin", "/admin/feedback", "/admin/workspaces", "/oauth/authorize"]) {
      const html = visible(await (await open(path, cookie)).text());
      assert.match(html, />Send feedback<\/button>/, `${path} has the form (#653)`);
    }

    const admin = async (path: string) => visible(await (await open(path, cookie)).text());
    const oldNumber = feedbackNumber(expired.id);
    const found = await admin(`/admin/feedback?number=${oldNumber.toLowerCase()}&status=new`);
    assert.ok(found.includes(`href="/admin/feedback/${expired.id}"`), "found by its number, whatever the filter (#723)");
    assert.ok(!found.includes(`href="/admin/feedback/${waiting.id}"`));
    assert.match(await admin("/admin/feedback?number=%3Cb%3E"), /No report has the number &lt;B&gt;\./);
    assert.match(await admin(`/admin/feedback/${waiting.id}`), new RegExp(`Number <span[^>]*>${feedbackNumber(waiting.id)}</span>`));

    const foreign = await open(`/feedback/${waiting.id}`, strangerCookie);
    assert.equal(foreign.status, 404);
    assert.doesNotMatch(await foreign.text(), /The list jumps|screen\.png|Which browser/);

    web.child.kill("SIGTERM");
    await web.exited;
  });
});

describe("a page opened before an update (#676, ADR 0051)", () => {
  type Manifest = { node: Record<string, { exportedName: string; filename: string }> };

  /**
   * The id of one action, as the pages of the releases carry it. A build gives another one when the key
   * in `next.config.mjs` changed, or Next.js makes ids in another way: every page opened before that
   * update is then refused. Change it here only when that is accepted.
   */
  const PARTS_LIST_ACTION = "40462baf42dc66badde0236e4b18fb13d594d0a593";

  async function callAction(web: Web, id: string) {
    const response = await fetch(`${web.url}/w/no-such-workspace/parts`, {
      method: "POST",
      headers: { "next-action": id, accept: "text/x-component", "content-type": "text/plain;charset=UTF-8" },
      body: JSON.stringify([{ workspaceSlug: "no-such-workspace" }])
    });

    return {
      code: response.status,
      isUnknown: response.headers.get("x-nextjs-action-not-found") === "1",
      body: await response.text()
    };
  }

  test("an action keeps its id from build to build, and an id nobody knows runs nothing", async () => {
    const manifest = JSON.parse(
      await readFile(`${DIST_DIR}/server/server-reference-manifest.json`, "utf8")
    ) as Manifest;

    assert.equal(manifest.node[PARTS_LIST_ACTION]?.exportedName, "getPartsListPageForWorkspace");

    const web = await startWeb("web for an old page", databaseUrl);
    const known = await callAction(web, PARTS_LIST_ACTION);

    assert.deepEqual([known.code, known.isUnknown], [200, false], known.body);
    assert.match(known.body, /"ok":false/);

    const unknown = await callAction(web, `40${"ab".repeat(20)}`);

    assert.ok(unknown.isUnknown && unknown.code >= 400 && unknown.code < 500, `answered ${unknown.code}`);

    // The page's code and the server name the same build, or every page would take itself for an old one.
    const { code, body } = await status(`${web.url}/api/version`);
    const { build } = body as { build: string };

    assert.equal(code, 200);
    assert.match(build, /^[0-9a-f-]{36}$/);

    const chunks = `${DIST_DIR}/static/chunks`;
    const files = (await readdir(chunks, { recursive: true })).filter((file) => file.endsWith(".js"));
    const sources = await Promise.all(files.map((file) => readFile(`${chunks}/${file}`, "utf8")));

    assert.ok(sources.some((source) => source.includes(build)), "no script of the page holds the build's id");

    web.child.kill("SIGTERM");
    await web.exited;
  });
});

describe("an error report from a production build (#657)", () => {
  type Frame = { filename: string; function: string; lineno: number };
  type Report = {
    batch: {
      properties: { route: string; service: string; $exception_list: { type: string; stacktrace?: { frames: Frame[] } }[] };
    }[];
  };

  /** Runs with a web process that reports errors to a small server, whose texts are what it reported. */
  const withReportingWeb = async (
    run: (web: Web, texts: string[]) => Promise<void>,
    settings: Record<string, string> = {}
  ) => {
    const texts: string[] = [];
    const receiver = createHttpServer((request, response) => {
      const chunks: Buffer[] = [];

      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        texts.push(Buffer.concat(chunks).toString());
        response.end("{}");
      });
    });

    receiver.listen(0, "127.0.0.1");
    await once(receiver, "listening");

    try {
      const address = receiver.address();
      assert.ok(address && typeof address === "object");

      const web = await startWeb("web that reports", databaseUrl, {
        OSO_TELEMETRY: "errors",
        OSO_TELEMETRY_URL: `http://127.0.0.1:${address.port}`,
        OSO_TELEMETRY_TOKEN: "token-of-the-project",
        OSO_TELEMETRY_UNIT: "workshop",
        OSO_FEEDBACK_ENABLED: "1",
        ...settings
      });
      await run(web, texts);
    } finally {
      receiver.closeAllConnections();
      receiver.close();
    }
  };

  test("names the places in our source, not the built files, and holds nothing of the request", async () => {
    await withReportingWeb(async (web, texts) => {
      const { workspace, owner } = await createApiTestWorkspace("error-build");
      const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
      // PostgreSQL takes no text with this character, which is an error nobody expects.
      const response = await fetch(`${web.url}/api/v1/parts/VALUE-OF-THE-CALL%00`, {
        headers: { authorization: `Bearer ${token}` }
      });

      assert.equal(response.status, 500, await response.text());
      await waitFor("the report", () => texts.length > 0, 10_000);
      assert.equal(texts.length, 1);
      assert.ok(!texts[0].includes("VALUE-OF-THE-CALL"), texts[0]);

      const [{ properties }] = (JSON.parse(texts[0]) as Report).batch;

      assert.equal(properties.route, "/api/v1/parts/[id]");
      assert.equal(properties.service, "app");

      const frames = properties.$exception_list[0].stacktrace?.frames ?? [];

      assert.ok(frames.length > 0, texts[0]);
      for (const frame of frames) {
        assert.match(frame.filename, /^src\/server\/.+\.ts$/, texts[0]);
      }

      // What a page throws comes from Next.js itself, through `src/instrumentation.ts`.
      texts.length = 0;

      const page = await fetch(
        `${web.url}/oauth/authorize?client_id=VALUE-OF-THE-CALL%00&redirect_uri=http://localhost&response_type=code` +
          "&state=1&code_challenge=abc&code_challenge_method=S256",
        { headers: { cookie: await sessionCookie(owner.id) } }
      );

      assert.equal(page.status, 500, await page.text());
      await waitFor("the report of the page", () => texts.length > 0, 10_000);
      assert.ok(!texts[0].includes("VALUE-OF-THE-CALL"), texts[0]);
      assert.equal((JSON.parse(texts[0]) as Report).batch[0].properties.route, "/oauth/authorize");
      assert.ok(web.output.some((line) => line.includes('"telemetry-on"')));
    });
  });

  test("a page has the reporter of browser errors only where errors are reported, and its reports are taken (#658)", async () => {
    const { workspace, owner } = await createApiTestWorkspace("browser-error-build");
    const cookie = await sessionCookie(owner.id);
    const pages = [`/w/${workspace.slug}/parts`, "/workspaces", "/feedback"];
    const post = (web: Web, build: string) =>
      fetch(`${web.url}/api/browser-errors`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          build,
          route: "/w/[workspaceSlug]/parts",
          errors: [{ type: "TypeError", code: null, message: null, places: [] }]
        })
      });
    const pagesWithReporter = async (web: Web) => {
      const texts = await Promise.all(
        [...pages, "/sign-in"].map(async (path) => {
          const response = await fetch(`${web.url}${path}`, { headers: { cookie: path === "/sign-in" ? "" : cookie } });

          return response.text();
        })
      );

      return texts.map((text) => text.includes("BrowserErrorsListener"));
    };

    const silent = await startWeb("web that does not report", databaseUrl, { OSO_FEEDBACK_ENABLED: "1" });
    assert.deepEqual(await pagesWithReporter(silent), [false, false, false, false]);
    assert.equal((await post(silent, "")).status, 404);
    silent.child.kill("SIGTERM");
    await silent.exited;

    await withReportingWeb(async (web, texts) => {
      assert.deepEqual(await pagesWithReporter(web), [true, true, true, false]);

      const { build } = (await status(`${web.url}/api/version`)).body as { build: string };

      // A page from before an update: taken, and not passed on.
      assert.equal((await post(web, "another-build")).status, 204);
      assert.equal((await post(web, build)).status, 204);
      await waitFor("the report", () => texts.length > 0, 10_000);
      assert.equal(texts.length, 1);
      assert.equal((JSON.parse(texts[0]) as Report).batch[0].properties.service, "browser");
    });

    // The places a browser names are those files, so the form they are held to has to fit them.
    const scripts = (await readdir(`${DIST_DIR}/static/chunks`)).filter((file) => file.endsWith(".js"));

    assert.ok(scripts.length > 0);
    for (const script of scripts) {
      assert.match(`_next/static/chunks/${script}`, BROWSER_FILE);
    }
  });

  test("a workspace has its switch, and use is counted, only where the installation counts use (#659)", async () => {
    const { workspace, owner } = await createApiTestWorkspace("use-build");
    const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
    const cookie = await sessionCookie(owner.id);
    const settingsPage = async (web: Web) => {
      const response = await fetch(`${web.url}/w/${workspace.slug}/settings/general`, { headers: { cookie } });
      const text = await response.text();

      assert.equal(response.status, 200, text);
      return text;
    };
    const createDesign = async (web: Web, name: string) => {
      const response = await fetch(`${web.url}/api/v1/designs`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ name })
      });

      assert.ok(response.ok, await response.text());
    };

    await withReportingWeb(async (web, texts) => {
      assert.ok(!(await settingsPage(web)).includes(usageCountingCopy.title));
      await createDesign(web, "Not counted");
      await sleep(500);
      assert.deepEqual(texts, []);
    });

    await withReportingWeb(
      async (web, texts) => {
        const page = await settingsPage(web);

        assert.ok(page.includes(usageCountingCopy.title));
        assert.ok(page.includes(usageCountingCopy.switchLabel));
        await createDesign(web, "Counted VALUE-OF-THE-CALL");
        await waitFor("the event", () => texts.length > 0, 10_000);

        const [event] = (JSON.parse(texts[0]) as { batch: { event: string; properties: Record<string, unknown> }[] }).batch;

        assert.equal(event.event, "design_created");
        assert.equal(event.properties.surface, "api");
        assert.ok(!texts[0].includes("VALUE-OF-THE-CALL") && !texts[0].includes(workspace.id));
      },
      { OSO_TELEMETRY: "all", OSO_TELEMETRY_KEY: "a-key-for-the-tests-of-counted-use-0123456789" }
    );
  });
});

describe("a wrong setting that must stop the app (ADR 0045, ADR 0053)", () => {
  test("ends the process of a production build as it starts, and its log names the setting", async () => {
    const port = await freePort();
    const copy = spawnCopy("web with a wrong setting", "node", [...NEXT, "start", "-p", String(port), "-H", "127.0.0.1"], {
      NEXT_DIST_DIR: DIST_DIR,
      DATABASE_URL: databaseUrl,
      BETTER_AUTH_URL: PUBLIC_URL,
      BETTER_AUTH_SECRET: SECRET,
      OSO_SUPPLIER_CREDENTIALS_SECRET: "short"
    });

    assert.equal(await Promise.race([copy.exited, sleep(60_000, "still running", { ref: false })]), 1);
    assert.match(copy.output.join("\n"), /OhmSweetOhm cannot start: OSO_SUPPLIER_CREDENTIALS_SECRET/);
  });
});
