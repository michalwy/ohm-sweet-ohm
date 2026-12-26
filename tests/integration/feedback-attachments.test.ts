import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as feedbackPost } from "../../src/app/api/feedback/route";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { auth } from "../../src/server/auth/auth";
import { prisma } from "./ownerPrisma";
import { serveFeedbackAttachment } from "../../src/server/feedback/feedbackAttachmentServing";
import { feedbackNumber } from "../../src/server/feedback/feedbackNumber";
import {
  FEEDBACK_ATTACHMENT_PENDING_MAX_BYTES,
  FEEDBACK_ATTACHMENT_USER_DAILY_BYTES
} from "../../src/server/feedback/feedbackAttachmentPolicy";
import { FEEDBACK_ANONYMOUS_RATE_LIMIT } from "../../src/server/feedback/feedbackPolicy";
import { getFeedbackReport, submitFeedback } from "../../src/server/feedback/feedbackReports";
import { setRateLimitNamespace } from "../../src/server/db/rateLimits";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

// In-app feedback is on for this suite (#546); the off state has its own suite, feedback-setting.test.ts.
process.env.OSO_FEEDBACK_ENABLED = "1";

// This file counts its own feedback limits, as it did when they lived in memory (#550).
setRateLimitNamespace(`feedback-attachments-${uniqueSuffix()}:`);

/** Files sent with feedback (#515): the upload, the limits, serving them, and the MCP tools. */

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const HTML = new TextEncoder().encode("<!doctype html><script>alert(document.cookie)</script>");
const MB = 1024 * 1024;

const endpoint = new URL("http://localhost/api/mcp");

async function connect(token: string, revision?: string) {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client(
    { name: "oso-feedback-attachments-test", version: "1.0.0" },
    revision ? { versionNegotiation: { mode: { pin: revision } } } : undefined
  );

  await client.connect(transport);

  return client;
}

async function createAdmin() {
  const { workspace, owner } = await createApiTestWorkspace("attachments-admin");

  await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });

  return { workspace, admin: owner };
}

/** A fresh address, so the anonymous rate limit of one test does not reach another. */
function address() {
  return `203.0.113.${Math.floor(Math.random() * 250) + 1}, 10.${randomBytes(1)[0]}.0.1`;
}

/** A new account, signed in: its id and the session cookie (#536: files come from signed-in reporters). */
async function signedInReporter() {
  process.env.OSO_AUTH_ALLOW_SIGN_UP = "1";
  const email = `attachments-${randomBytes(4).toString("hex")}@example.test`;
  const password = "correct horse battery staple";
  const { user } = await auth.api.signUpEmail({ body: { name: "Reporter", email, password } });
  const signedIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
  const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0];
  assert.ok(cookie.includes("session_token"), cookie);

  return { userId: user.id, cookie };
}

/** The dialog's headers for a signed-in reporter. */
function dialogHeaders(cookie: string) {
  return { "x-oso-feedback": "1", "sec-fetch-site": "same-origin", cookie };
}

function upload(
  message: string,
  files: Array<{ name: string; type?: string; bytes: Uint8Array }>,
  headers: Record<string, string>
) {
  const form = new FormData();
  form.set("submission", JSON.stringify({ kind: "problem", message, context: { path: "/sign-in" } }));
  for (const file of files) {
    form.append("files", new Blob([new Uint8Array(file.bytes)], { type: file.type ?? "" }), file.name);
  }

  return feedbackPost(
    new Request("http://localhost/api/feedback", {
      method: "POST",
      headers: { "x-forwarded-for": address(), ...headers },
      body: form
    })
  );
}

async function findReport(message: string) {
  return prisma.feedbackReport.findFirst({ where: { message }, include: { attachments: true } });
}

describe("feedback attachments (#515)", () => {
  test("files sent from the dialog are kept with the report, typed by their content", async () => {
    const { admin } = await createAdmin();
    const reporter = await signedInReporter();
    const message = `With files ${uniqueSuffix()}`;
    const response = await upload(
      message,
      [
        { name: "screen.png", type: "image/png", bytes: PNG },
        { name: "logo.svg", type: "image/svg+xml", bytes: SVG },
        { name: "looks-like.png", type: "image/png", bytes: HTML }
      ],
      dialogHeaders(reporter.cookie)
    );

    assert.equal(response.status, 200);

    const row = await findReport(message);
    assert.ok(row);
    assert.deepEqual(await response.json(), { ok: true, number: feedbackNumber(row.id), reportId: row.id }, "the way to the report (#653)");
    assert.equal(row.userId, reporter.userId, "the session's user is the reporter");

    const report = await getFeedbackReport(row.id);
    assert.deepEqual(
      report.attachments.map((file) => [file.name, file.size, file.type]),
      [
        ["screen.png", PNG.byteLength, "image/png"],
        ["logo.svg", SVG.byteLength, "application/octet-stream"],
        ["looks-like.png", HTML.byteLength, "application/octet-stream"]
      ]
    );
    assert.deepEqual(
      row.attachments.map((file) => file.declaredType),
      ["image/png", "image/svg+xml", "image/png"],
      "what the browser declared is kept, never used"
    );

    // An administrator sees the image inline and gets everything else as a download.
    const [png, svg, html] = report.attachments;
    const image = await serveFeedbackAttachment(admin.id, row.id, png.id);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.match(image.headers.get("content-disposition") ?? "", /^inline; filename="screen\.png"/);
    assert.equal(image.headers.get("x-content-type-options"), "nosniff");
    assert.match(image.headers.get("content-security-policy") ?? "", /sandbox/);
    assert.match(image.headers.get("cache-control") ?? "", /^private/);
    assert.deepEqual(new Uint8Array(await image.arrayBuffer()), PNG);

    for (const file of [svg, html]) {
      const download = await serveFeedbackAttachment(admin.id, row.id, file.id);
      assert.equal(download.status, 200);
      assert.equal(download.headers.get("content-type"), "application/octet-stream");
      assert.match(download.headers.get("content-disposition") ?? "", /^attachment; /);
      assert.equal(download.headers.get("x-content-type-options"), "nosniff");
    }
  });

  test("only an administrator reads a file; anyone else, and a wrong address, get not found", async () => {
    const message = `Private file ${uniqueSuffix()}`;
    const reporter = await signedInReporter();
    await upload(message, [{ name: "a.png", bytes: PNG }], dialogHeaders(reporter.cookie));
    const row = await findReport(message);
    assert.ok(row);
    const [file] = row.attachments;
    const stranger = await createApiTestWorkspace("attachments-stranger");
    const { admin } = await createAdmin();

    assert.equal((await serveFeedbackAttachment(null, row.id, file.id)).status, 404);
    assert.equal((await serveFeedbackAttachment(stranger.owner.id, row.id, file.id)).status, 404);
    assert.equal((await serveFeedbackAttachment(admin.id, "another-report", file.id)).status, 404);
    assert.equal((await serveFeedbackAttachment(admin.id, row.id, "missing")).status, 404);
  });

  test("the limits are checked again on the server, and the upload refuses other sites", async () => {
    const { cookie } = await signedInReporter();
    const headers = dialogHeaders(cookie);
    const tooMany = await upload(
      `Too many ${uniqueSuffix()}`,
      Array.from({ length: 6 }, (_, index) => ({ name: `${index}.png`, bytes: PNG })),
      headers
    );
    assert.equal(tooMany.status, 413);
    assert.deepEqual(await tooMany.json(), { ok: false, error: "feedback-attachments-too-many" });

    const tooLarge = await upload(
      `Too large ${uniqueSuffix()}`,
      [{ name: "big.bin", bytes: new Uint8Array(10 * MB + 1) }],
      headers
    );
    assert.equal(tooLarge.status, 413);
    assert.deepEqual(await tooLarge.json(), { ok: false, error: "feedback-attachment-too-large" });

    const together = await upload(`Together ${uniqueSuffix()}`, [
      { name: "a.bin", bytes: new Uint8Array(8 * MB) },
      { name: "b.bin", bytes: new Uint8Array(8 * MB) },
      { name: "c.bin", bytes: new Uint8Array(5 * MB) }
    ], headers);
    assert.equal(together.status, 413);
    assert.deepEqual(await together.json(), { ok: false, error: "feedback-attachments-too-large" });

    const noHeader = await upload(`No header ${uniqueSuffix()}`, [{ name: "a.png", bytes: PNG }], { cookie });
    assert.equal(noHeader.status, 403);

    const crossSite = await upload(`Cross site ${uniqueSuffix()}`, [{ name: "a.png", bytes: PNG }], {
      ...headers,
      "sec-fetch-site": "cross-site"
    });
    assert.equal(crossSite.status, 403);

    const announced = await feedbackPost(
      new Request("http://localhost/api/feedback", {
        method: "POST",
        headers: { ...headers, "content-length": String(30 * MB) },
        body: "x"
      })
    );
    assert.equal(announced.status, 413);

    // #536: a body larger than it says is cut off while it is read, and so is one that says nothing.
    const understated = await feedbackPost(
      new Request("http://localhost/api/feedback", {
        method: "POST",
        headers: { ...headers, "content-length": "10", "content-type": "multipart/form-data; boundary=x" },
        body: new Uint8Array(22 * MB)
      })
    );
    assert.equal(understated.status, 413);

    const unannounced = await feedbackPost(
      new Request("http://localhost/api/feedback", {
        method: "POST",
        headers: { ...headers, "content-type": "multipart/form-data; boundary=x" },
        body: new ReadableStream({
          start(controller) {
            for (let index = 0; index < 22; index += 1) controller.enqueue(new Uint8Array(MB));
            controller.close();
          }
        }),
        duplex: "half"
      } as RequestInit)
    );
    assert.equal(unannounced.status, 413);

    for (const message of ["Too many", "Too large", "Together", "No header", "Cross site"]) {
      assert.equal(
        await prisma.feedbackReport.count({ where: { message: { startsWith: message } , attachments: { some: {} } } }),
        0,
        message
      );
    }
  });

  test("an anonymous report takes no files (#536), through the upload or otherwise", async () => {
    const message = `Anonymous with a file ${uniqueSuffix()}`;
    const response = await upload(message, [{ name: "a.png", bytes: PNG }], {
      "x-oso-feedback": "1",
      "sec-fetch-site": "same-origin"
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { ok: false, error: "feedback-attachments-sign-in" });

    await assert.rejects(
      submitFeedback({
        userId: null,
        clientKey: `anonymous-files-${uniqueSuffix()}`,
        submission: { kind: "problem", message },
        attachments: [{ name: "a.png", bytes: PNG }]
      }),
      /feedback-attachments-sign-in/
    );
    assert.equal(await findReport(message), null);
  });

  test("files count against the reporter's daily quota and the instance's untriaged quota (#536)", async () => {
    const reporter = await signedInReporter();
    const headers = dialogHeaders(reporter.cookie);

    // The quotas sum the stored sizes, so a row that says it is large stands in for large files.
    const earlier = await prisma.feedbackReport.create({
      data: {
        kind: "problem",
        message: `Earlier ${uniqueSuffix()}`,
        status: "triaged",
        userId: reporter.userId,
        appVersion: "test",
        context: {},
        attachments: {
          create: {
            fileName: "earlier.bin",
            contentType: "application/octet-stream",
            size: FEEDBACK_ATTACHMENT_USER_DAILY_BYTES - PNG.byteLength + 1,
            data: new Uint8Array(1)
          }
        }
      }
    });
    const overDaily = await upload(`Over daily ${uniqueSuffix()}`, [{ name: "a.png", bytes: PNG }], headers);
    assert.equal(overDaily.status, 413);
    assert.deepEqual(await overDaily.json(), { ok: false, error: "feedback-attachments-quota" });

    // A day later the quota is free again.
    await prisma.feedbackAttachment.updateMany({
      where: { reportId: earlier.id },
      data: { createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) }
    });
    const nextDay = await upload(`Next day ${uniqueSuffix()}`, [{ name: "a.png", bytes: PNG }], headers);
    assert.equal(nextDay.status, 200);

    // Files on reports nobody has triaged yet are capped for the whole instance.
    const other = await signedInReporter();
    const pending = await prisma.feedbackReport.create({
      data: {
        kind: "problem",
        message: `Pending ${uniqueSuffix()}`,
        appVersion: "test",
        context: {},
        attachments: {
          create: {
            fileName: "pending.bin",
            contentType: "application/octet-stream",
            size: FEEDBACK_ATTACHMENT_PENDING_MAX_BYTES,
            data: new Uint8Array(1)
          }
        }
      }
    });

    try {
      const overPending = await upload(`Over pending ${uniqueSuffix()}`, [{ name: "a.png", bytes: PNG }], dialogHeaders(other.cookie));
      assert.equal(overPending.status, 413);
      assert.deepEqual(await overPending.json(), { ok: false, error: "feedback-attachments-quota" });

      // Triaging the report frees its files from the instance's quota.
      await prisma.feedbackReport.update({ where: { id: pending.id }, data: { status: "triaged" } });
      const afterTriage = await upload(`After triage ${uniqueSuffix()}`, [{ name: "a.png", bytes: PNG }], dialogHeaders(other.cookie));
      assert.equal(afterTriage.status, 200);
    } finally {
      await prisma.feedbackReport.delete({ where: { id: pending.id } });
    }
  });

  test("anonymous reports have an instance-wide limit, whatever address each claims (#536)", async () => {
    for (let index = 0; index < FEEDBACK_ANONYMOUS_RATE_LIMIT.limit; index += 1) {
      await submitFeedback({
        userId: null,
        clientKey: `anonymous-${index}-${uniqueSuffix()}`,
        submission: { kind: "idea", message: `Anonymous ${index} ${uniqueSuffix()}` }
      });
    }

    await assert.rejects(
      submitFeedback({
        userId: null,
        clientKey: `anonymous-last-${uniqueSuffix()}`,
        submission: { kind: "idea", message: `One too many ${uniqueSuffix()}` }
      }),
      /feedback-rate-limited/
    );
  });

  test("over MCP files are sent as base64 and an administrator reads them back", async () => {
    const { workspace, admin } = await createAdmin();
    const reporter = await createApiTestWorkspace("attachments-mcp");
    const reporterToken = await createTestToken(reporter.owner.id, reporter.workspace.id, { access: "read-only" });
    const client = await connect(reporterToken.value);
    const message = `MCP files ${uniqueSuffix()}`;

    const sent = await client.callTool({
      name: "send_feedback",
      arguments: {
        kind: "problem",
        message,
        attachments: [
          { name: "shot.png", contentBase64: Buffer.from(PNG).toString("base64") },
          { name: "page.html", contentBase64: Buffer.from(HTML).toString("base64") }
        ]
      }
    });
    assert.ok(!sent.isError, JSON.stringify(sent));

    const refused = await client.callTool({
      name: "send_feedback",
      arguments: { kind: "problem", message: `Bad ${uniqueSuffix()}`, attachments: [{ name: "x", contentBase64: "**" }] }
    });
    assert.equal(refused.isError, true);
    assert.ok(!(await client.listTools()).tools.some((tool) => tool.name === "admin_get_feedback_attachment"));
    await client.close();

    const row = await findReport(message);
    assert.ok(row);

    const adminToken = await createTestToken(admin.id, workspace.id, { access: "read-only" });
    const adminClient = await connect(adminToken.value);
    const got = await adminClient.callTool({ name: "admin_get_feedback", arguments: { feedbackId: row.id } });
    const detail = got.structuredContent as { attachments: Array<{ id: string; name: string; type: string }> };
    assert.deepEqual(
      detail.attachments.map((file) => [file.name, file.type]),
      [
        ["shot.png", "image/png"],
        ["page.html", "application/octet-stream"]
      ]
    );

    const image = await adminClient.callTool({
      name: "admin_get_feedback_attachment",
      arguments: { feedbackId: row.id, attachmentId: detail.attachments[0].id }
    });
    assert.ok(!image.isError, JSON.stringify(image));
    const imageContent = (image.content as Array<{ type: string; data?: string; mimeType?: string }>).find(
      (block) => block.type === "image"
    );
    assert.ok(imageContent, "an image is handed over as image content");
    assert.equal(imageContent.mimeType, "image/png");
    assert.equal(imageContent.data, Buffer.from(PNG).toString("base64"));

    const other = await adminClient.callTool({
      name: "admin_get_feedback_attachment",
      arguments: { feedbackId: row.id, attachmentId: detail.attachments[1].id }
    });
    // #537: any other file is described, never handed over.
    assert.ok(!other.isError, JSON.stringify(other));
    assert.deepEqual(
      (other.content as Array<{ type: string }>).map((block) => block.type),
      ["text", "text"],
      "the notice and the result, no bytes"
    );
    assert.equal((other.structuredContent as { type: string }).type, "application/octet-stream");

    const missing = await adminClient.callTool({
      name: "admin_get_feedback_attachment",
      arguments: { feedbackId: row.id, attachmentId: "missing" }
    });
    assert.equal(missing.isError, true);
    await adminClient.close();
  });

  for (const revision of [undefined, "2026-07-28"]) {
    test(`over MCP 6,000,000 bytes together arrive whole, one more is refused in words (${revision ?? "2025"} client, #644)`, async () => {
      const reporter = await createApiTestWorkspace("attachments-mcp-limit");
      const token = await createTestToken(reporter.owner.id, reporter.workspace.id, { access: "read-only" });
      const client = await connect(token.value, revision);
      const files = [randomBytes(1_000_000), randomBytes(5_000_000)];
      const send = (message: string, contents: Buffer[]) =>
        client.callTool({
          name: "send_feedback",
          arguments: {
            kind: "problem",
            message,
            attachments: contents.map((bytes, index) => ({ name: `${index}.bin`, contentBase64: bytes.toString("base64") }))
          }
        });

      const message = `MCP limit ${uniqueSuffix()}`;
      const sent = await send(message, files);
      assert.ok(!sent.isError, JSON.stringify(sent));
      const report = await findReport(message);
      assert.ok(report);
      const stored = await prisma.feedbackAttachment.findMany({ where: { reportId: report.id }, orderBy: { fileName: "asc" } });
      assert.equal(stored.length, 2);
      assert.ok(files.every((bytes, index) => bytes.equals(stored[index].data)), "every byte arrived");

      const overMessage = `MCP over the limit ${uniqueSuffix()}`;
      const refused = await send(overMessage, [...files, randomBytes(1)]);
      assert.equal(refused.isError, true);
      assert.match(JSON.stringify(refused.content), /feedback-attachments-over-mcp-limit/);
      assert.match(JSON.stringify(refused.content), /at most 6,000,000 bytes together/);
      assert.equal(await findReport(overMessage), null, "nothing was saved");
      await client.close();
    });
  }

  test("large MCP calls beyond the places are told to try again, small ones go on (#644)", async () => {
    const reporter = await createApiTestWorkspace("attachments-mcp-places");
    const token = await createTestToken(reporter.owner.id, reporter.workspace.id, { access: "read-only" });
    const headers = {
      ...bearer(token.value),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25"
    };
    const list = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    // A large call is a small one behind five megabytes of white space.
    const large = () => mcpPost(new Request(endpoint, { method: "POST", headers, body: " ".repeat(5 * MB) + list }));

    // Two calls whose last piece has not arrived hold both places.
    const finish: Array<() => void> = [];
    const held = [1, 2].map(() =>
      mcpPost(
        new Request(endpoint, {
          method: "POST",
          headers,
          duplex: "half",
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(" ".repeat(5 * MB)));
              finish.push(() => {
                controller.enqueue(new TextEncoder().encode(list));
                controller.close();
              });
            }
          })
        } as RequestInit)
      )
    );

    let refused = await large();
    for (let tries = 0; refused.status === 200 && tries < 50; tries += 1) {
      refused = await large();
    }
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get("retry-after"), "5");

    const small = await mcpPost(new Request(endpoint, { method: "POST", headers, body: list }));
    assert.equal(small.status, 200);

    finish.forEach((end) => end());
    assert.deepEqual((await Promise.all(held)).map((response) => response.status), [200, 200]);
    assert.equal((await large()).status, 200, "the places are free again");

    const over = await mcpPost(new Request(endpoint, { method: "POST", headers, body: " ".repeat(8 * MB) + list }));
    assert.equal(over.status, 413);
    assert.match(await over.text(), /6,000,000 bytes together/);
  });
});
