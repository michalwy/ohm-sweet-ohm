// First, before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { cookies } from "next/headers";
import { NextRequest } from "next/server";

import { LAST_WORKSPACE_COOKIE_NAME } from "../../src/lib/lastWorkspaceCookie";
import { proxy } from "../../src/proxy";
import { auth } from "../../src/server/auth/auth";
import { resolveWorkspaceActor } from "../../src/server/auth/currentActor";
import { getCurrentSession } from "../../src/server/auth/currentContext";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";

/**
 * What a page reads or saves writes no cookie (#702, ADR 0051 point 8): Next.js would draw the page anew after each, and
 * load one from before an update in full, over what was typed.
 */

const DAY_MS = 24 * 60 * 60_000;

/** Signed in, with a session that was last renewed two days ago: due for it. */
async function signedInTwoDaysAgo() {
  const password = "session-renewal-password";
  const email = `session-renewal-${uniqueSuffix()}@example.test`;
  const previous = process.env.OSO_AUTH_ALLOW_SIGN_UP;
  process.env.OSO_AUTH_ALLOW_SIGN_UP = "1";

  try {
    const { user } = await auth.api.signUpEmail({ body: { name: "Renewal", email, password } });
    const signedIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
    const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0];
    const ends = new Date(Date.now() + 5 * DAY_MS);
    await prisma.session.updateMany({ where: { userId: user.id }, data: { expiresAt: ends } });
    const latestEnd = async () =>
      (await prisma.session.findFirstOrThrow({ where: { userId: user.id }, orderBy: { expiresAt: "desc" } })).expiresAt;

    return { userId: user.id, cookie, ends, latestEnd };
  } finally {
    if (previous === undefined) delete process.env.OSO_AUTH_ALLOW_SIGN_UP;
    else process.env.OSO_AUTH_ALLOW_SIGN_UP = previous;
  }
}

describe("the last workspace (#702)", () => {
  const request = (method: string) => proxy(new NextRequest("http://localhost:3000/w/bench/parts", { method }));

  test("is remembered by a page visit and not by a server action", () => {
    assert.equal(request("GET").cookies.get(LAST_WORKSPACE_COOKIE_NAME)?.value, "bench");
    assert.equal(request("POST").headers.get("set-cookie"), null);
  });
});

describe("a session that is due for renewal (#702)", () => {
  test("a server action reads it, renews nothing and writes no cookie", async () => {
    const { userId, cookie, ends, latestEnd } = await signedInTwoDaysAgo();
    const { workspace } = await createApiTestWorkspace("session-renewal");

    const written = await runInRequest(cookie, async () => {
      assert.equal((await getCurrentSession())?.user.id, userId);
      await resolveWorkspaceActor({ kind: "session", workspaceSlug: workspace.slug });
      return (await cookies()).toString();
    });

    assert.doesNotMatch(written, /Max-Age|Expires/i);
    assert.deepEqual(await latestEnd(), ends);
  });

  test("the page's own call renews it, in the database and in the cookie", async () => {
    const { cookie, latestEnd } = await signedInTwoDaysAgo();
    const answer = await auth.handler(new Request("http://localhost:3000/api/auth/get-session", { headers: { cookie } }));

    assert.equal(answer.status, 200);
    assert.match(answer.headers.get("set-cookie") ?? "", /session_token=/);
    assert.ok((await latestEnd()).getTime() > Date.now() + 6 * DAY_MS);
  });

  test("only route handlers, whose answer never brings a page along, ask the library directly", () => {
    const direct = globSync("src/**/*.{ts,tsx}").filter((file) => readFileSync(file, "utf8").includes("api.getSession("));

    assert.deepEqual(direct.sort(), [
      "src/app/admin/feedback/[feedbackId]/attachments/[attachmentId]/route.ts",
      "src/app/api/oauth/authorize/route.ts",
      "src/server/auth/auth.ts",
      "src/server/feedback/feedbackUpload.ts",
      "src/server/telemetry/browserErrors.ts"
    ]);
  });
});
