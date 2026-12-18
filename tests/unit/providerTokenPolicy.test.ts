import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  acceptedAudiences,
  readProviderTokenClaims,
  surfaceResource
} from "../../src/server/auth/providerTokenPolicy";

const NOW = 1_800_000_000;

function claims(overrides: Record<string, unknown> = {}) {
  return {
    iss: "https://id.example.test",
    aud: "https://oso.example.test/api/mcp",
    sub: "person-1",
    iat: NOW - 30,
    exp: NOW + 570,
    oso_workspaces: ["bench"],
    oso_access: "read-only",
    ...overrides
  };
}

describe("the provider's access token claims (#555, ADR 0045 § 7)", () => {
  test("a token names the person, its workspaces and its access level", () => {
    assert.deepEqual(readProviderTokenClaims(claims(), NOW), {
      subject: "person-1",
      allWorkspaces: false,
      workspaceSlugs: ["bench"],
      access: "read-only",
      email: null,
      emailVerified: false,
      name: null
    });
    assert.deepEqual(
      readProviderTokenClaims(claims({ oso_workspaces: "*", oso_access: "read-write" }), NOW),
      {
        subject: "person-1",
        allWorkspaces: true,
        workspaceSlugs: [],
        access: "read-write",
        email: null,
        emailVerified: false,
        name: null
      }
    );
  });

  test("email and name are read as at sign-in", () => {
    const read = readProviderTokenClaims(
      claims({ email: "  Someone@Example.Test ", email_verified: true, name: " Some One " }),
      NOW
    );
    assert.equal(read?.email, "someone@example.test");
    assert.equal(read?.emailVerified, true);
    assert.equal(read?.name, "Some One");
    assert.equal(readProviderTokenClaims(claims({ email: "a@b.test", email_verified: "true" }), NOW)?.emailVerified, false);
    assert.equal(readProviderTokenClaims(claims({ email_verified: true }), NOW)?.emailVerified, false);
  });

  test("a token that breaks a rule is refused", () => {
    const refused: Array<[string, Record<string, unknown>]> = [
      ["no sub", { sub: undefined }],
      ["an empty sub", { sub: "" }],
      ["no iat", { iat: undefined }],
      ["no exp", { exp: undefined }],
      ["a life over an hour", { iat: NOW - 10, exp: NOW - 10 + 3601 }],
      ["issued in the future", { iat: NOW + 61, exp: NOW + 600 }],
      ["no access level", { oso_access: undefined }],
      ["an unknown access level", { oso_access: "admin" }],
      ["no workspaces", { oso_workspaces: undefined }],
      ["an empty list", { oso_workspaces: [] }],
      ["a list with a blank slug", { oso_workspaces: ["bench", ""] }],
      ["a list with a number", { oso_workspaces: [1] }],
      ["another wildcard", { oso_workspaces: "all" }],
      ["too many slugs", { oso_workspaces: Array.from({ length: 1001 }, (_, i) => `w${i}`) }]
    ];

    for (const [label, overrides] of refused) {
      const payload: Record<string, unknown> = claims(overrides);

      for (const [name, value] of Object.entries(payload)) {
        if (value === undefined) {
          delete payload[name];
        }
      }

      assert.equal(readProviderTokenClaims(payload, NOW), null, label);
    }
  });

  test("an hour exactly, and an iat within the clock tolerance, are accepted", () => {
    assert.ok(readProviderTokenClaims(claims({ iat: NOW, exp: NOW + 3600 }), NOW));
    assert.ok(readProviderTokenClaims(claims({ iat: NOW + 60, exp: NOW + 600 }), NOW));
  });

  test("each surface has its own audience, and the configured extra audience is accepted on both", () => {
    assert.equal(surfaceResource("https://oso.example.test/", "mcp"), "https://oso.example.test/api/mcp");
    assert.equal(surfaceResource("https://oso.example.test", "api"), "https://oso.example.test/api/v1");
    assert.deepEqual(acceptedAudiences({ publicUrl: "https://oso.example.test", apiAudience: null }, "api"), [
      "https://oso.example.test/api/v1"
    ]);
    assert.deepEqual(
      acceptedAudiences({ publicUrl: "https://oso.example.test", apiAudience: "https://gw.example.test" }, "mcp"),
      ["https://oso.example.test/api/mcp", "https://gw.example.test"]
    );
  });
});
