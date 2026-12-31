import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as consentPost } from "../../src/app/api/oauth/authorize/route";
import { POST as registerPost } from "../../src/app/api/oauth/register/route";
import { POST as revokePost } from "../../src/app/api/oauth/revoke/route";
import { POST as tokenPost } from "../../src/app/api/oauth/token/route";
import { PUBLIC_BODY_MAX_BYTES } from "../../src/server/boundedBody";
import { getOAuthBaseUrl } from "../../src/server/oauth/oauthServer";

/**
 * How large a body each address takes. The reading itself is tested in `tests/unit/boundedBody.test.ts`,
 * and over the wire in `replicas.test.ts`.
 */

const base = getOAuthBaseUrl();
const JSON_TYPE = "application/json";
const FORM_TYPE = "application/x-www-form-urlencoded";

/** `body` made exactly `size` bytes long by one more field. */
function filledUp(body: Record<string, string>, type: string, size: number) {
  const written = (filler: string) =>
    type === JSON_TYPE ? JSON.stringify({ ...body, filler }) : new URLSearchParams({ ...body, filler }).toString();

  return written("x".repeat(size - written("").length));
}

const post = (path: string, type: string, body: string) =>
  new Request(`${base}${path}`, { method: "POST", headers: { "content-type": type, origin: new URL(base).origin }, body });

describe("addresses that also answer people who are not signed in take 64 KB", () => {
  for (const { path, handler, type, body, status } of [
    {
      path: "/api/auth/sign-in/email",
      handler: authPost,
      type: JSON_TYPE,
      body: { email: "nobody@ohmsweetohm.local", password: "not-the-password" },
      status: 401
    },
    {
      path: "/api/oauth/register",
      handler: registerPost,
      type: JSON_TYPE,
      body: { client_name: "No redirect address" },
      status: 400
    },
    { path: "/api/oauth/token", handler: tokenPost, type: FORM_TYPE, body: { grant_type: "unknown" }, status: 401 },
    { path: "/api/oauth/token", handler: tokenPost, type: JSON_TYPE, body: { grant_type: "unknown" }, status: 401 },
    { path: "/api/oauth/revoke", handler: revokePost, type: FORM_TYPE, body: { token: "unknown" }, status: 401 },
    { path: "/api/oauth/authorize", handler: consentPost, type: FORM_TYPE, body: { decision: "deny" }, status: 303 }
  ]) {
    test(`${path}, ${type}`, async () => {
      const taken = await handler(post(path, type, filledUp(body, type, PUBLIC_BODY_MAX_BYTES)));
      assert.equal(taken.status, status, "a body of the limit is read and answered as a short one");

      const refused = await handler(post(path, type, filledUp(body, type, PUBLIC_BODY_MAX_BYTES + 1)));
      assert.equal(refused.status, 413);
      assert.match(refused.headers.get("cache-control") ?? "", /no-store/);
    });
  }
});
