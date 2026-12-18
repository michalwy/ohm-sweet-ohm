import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  isGrantableWorkspaceSlug,
  isWorkspaceGrantError,
  readWorkspaceGrantClaims,
  workspaceGrantCookieMaxAge
} from "../../src/server/auth/workspaceGrantPolicy";

const NOW = 1_800_000_000;

function claims(overrides: Record<string, unknown> = {}) {
  return {
    iss: "https://id.example.test",
    aud: "oso",
    sub: "person-1",
    iat: NOW - 30,
    exp: NOW + 270,
    jti: "grant-1",
    oso_workspace_slug: "bench-2",
    ...overrides
  };
}

/** An unsigned token carrying `payload`; enough for sizing the cookie, which never trusts it. */
function unsignedToken(payload: Record<string, unknown>) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256", typ: "oso-workspace-grant+jwt" })}.${encode(payload)}.signature`;
}

describe("the workspace grant's slug (ADR 0045 § 6)", () => {
  test("lower-case letters and digits, single hyphens between them, 63 characters at most", () => {
    for (const slug of ["bench", "bench-2", "a", "a1-b2-c3", "x".repeat(63)]) {
      assert.equal(isGrantableWorkspaceSlug(slug), true, slug);
    }

    for (const slug of ["", "Bench", "bench_2", "-bench", "bench-", "bench--2", "bänch", "x".repeat(64), 7, null]) {
      assert.equal(isGrantableWorkspaceSlug(slug), false, String(slug));
    }
  });
});

describe("readWorkspaceGrantClaims (ADR 0045 § 6)", () => {
  test("a grant with every claim right is read, with its name when it carries one", () => {
    assert.deepEqual(readWorkspaceGrantClaims(claims({ oso_workspace_name: "  Bench  " }), NOW), {
      ok: true,
      grant: {
        jti: "grant-1",
        subject: "person-1",
        slug: "bench-2",
        name: "Bench",
        expiresAt: new Date((NOW + 270) * 1000)
      }
    });

    const unnamed = readWorkspaceGrantClaims(claims(), NOW);
    assert.equal(unnamed.ok && unnamed.grant.name, null);
    const blank = readWorkspaceGrantClaims(claims({ oso_workspace_name: "   " }), NOW);
    assert.equal(blank.ok && blank.grant.name, null);
  });

  test("a grant that lives longer than ten minutes is refused whatever its end", () => {
    assert.equal(readWorkspaceGrantClaims(claims({ iat: NOW, exp: NOW + 600 }), NOW).ok, true);
    assert.deepEqual(readWorkspaceGrantClaims(claims({ iat: NOW, exp: NOW + 601 }), NOW), {
      ok: false,
      error: "workspace-grant-invalid"
    });
  });

  test("a grant past its end is refused, with 60 seconds for differing clocks", () => {
    assert.equal(readWorkspaceGrantClaims(claims({ iat: NOW - 300, exp: NOW - 60 }), NOW).ok, true);
    assert.deepEqual(readWorkspaceGrantClaims(claims({ iat: NOW - 300, exp: NOW - 61 }), NOW), {
      ok: false,
      error: "workspace-grant-expired"
    });
  });

  test("a missing claim, a slug of the wrong shape or a name that is not text is refused", () => {
    for (const overrides of [
      { sub: undefined },
      { sub: "" },
      { jti: undefined },
      { iat: undefined },
      { exp: "soon" },
      { exp: NOW - 30 },
      { oso_workspace_slug: undefined },
      { oso_workspace_slug: "Not_A-Slug" },
      { oso_workspace_name: 42 }
    ]) {
      assert.deepEqual(
        readWorkspaceGrantClaims(claims(overrides), NOW),
        { ok: false, error: "workspace-grant-invalid" },
        JSON.stringify(overrides)
      );
    }
  });
});

describe("workspaceGrantCookieMaxAge (ADR 0045 § 6)", () => {
  test("the cookie ends with the grant, with the clock tolerance", () => {
    assert.equal(workspaceGrantCookieMaxAge(unsignedToken({ exp: NOW + 270 }), NOW), 330);
  });

  test("never longer than a grant may live, whatever the token says", () => {
    assert.equal(workspaceGrantCookieMaxAge(unsignedToken({ exp: NOW + 86_400 }), NOW), 660);
  });

  test("a token that has ended or cannot be read is kept a minute, so the page can say why", () => {
    assert.equal(workspaceGrantCookieMaxAge(unsignedToken({ exp: NOW - 3600 }), NOW), 60);
    assert.equal(workspaceGrantCookieMaxAge(unsignedToken({}), NOW), 60);
    assert.equal(workspaceGrantCookieMaxAge("not-a-token", NOW), 60);
  });
});

describe("isWorkspaceGrantError", () => {
  test("knows the refusals of § 6 and nothing else", () => {
    for (const code of [
      "workspace-grant-required",
      "workspace-grant-invalid",
      "workspace-grant-expired",
      "workspace-grant-other-person",
      "workspace-grant-spent",
      "workspace-slug-taken"
    ]) {
      assert.equal(isWorkspaceGrantError(code), true, code);
    }

    for (const code of ["missing-name", "toString", "", undefined]) {
      assert.equal(isWorkspaceGrantError(code), false, String(code));
    }
  });
});
