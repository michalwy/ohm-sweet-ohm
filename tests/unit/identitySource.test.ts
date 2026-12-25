import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  discoveryUrl,
  externalAccountKey,
  IdentityConfigError,
  readIdentityConfig
} from "../../src/server/auth/identitySource";

const external = {
  OSO_IDENTITY_SOURCE: "external",
  OSO_OIDC_ISSUER: "https://id.example.test",
  OSO_OIDC_CLIENT_ID: "oso",
  OSO_OIDC_CLIENT_SECRET: "secret",
  OSO_OIDC_ACCOUNT_URL: "https://id.example.test/account",
  BETTER_AUTH_URL: "https://oso.example.test/"
};

describe("readIdentityConfig (ADR 0045 § 1)", () => {
  test("absent, empty or local means local, and no other setting is read", () => {
    assert.deepEqual(readIdentityConfig({}), { source: "local" });
    assert.deepEqual(readIdentityConfig({ OSO_IDENTITY_SOURCE: "" }), { source: "local" });
    assert.deepEqual(readIdentityConfig({ OSO_IDENTITY_SOURCE: "local", OSO_OIDC_ISSUER: "nonsense" }), {
      source: "local"
    });
  });

  test("an unknown source stops the process instead of falling back to local", () => {
    assert.throws(() => readIdentityConfig({ OSO_IDENTITY_SOURCE: "oidc" }), IdentityConfigError);
    assert.throws(() => readIdentityConfig({ OSO_IDENTITY_SOURCE: "External" }), /OSO_IDENTITY_SOURCE/);
  });

  test("external mode with everything it needs", () => {
    assert.deepEqual(readIdentityConfig({ ...external, OSO_OIDC_API_AUDIENCE: "https://api.example.test" }), {
      source: "external",
      issuer: "https://id.example.test",
      clientId: "oso",
      clientSecret: "secret",
      accountUrl: "https://id.example.test/account",
      newWorkspaceUrl: null,
      workspacesUrl: null,
      feedbackMail: false,
      apiAudience: "https://api.example.test",
      publicUrl: "https://oso.example.test"
    });
  });

  test("mail about feedback is on only when it is set, and only in external mode (#655)", () => {
    const mail = (env: Record<string, string>) => {
      const config = readIdentityConfig(env);
      return config.source === "external" ? config.feedbackMail : "not read";
    };

    assert.equal(mail({ ...external, OSO_OIDC_FEEDBACK_MAIL: "1" }), true);
    assert.equal(mail({ ...external, OSO_OIDC_FEEDBACK_MAIL: "0" }), false);
    assert.equal(mail({ ...external, OSO_OIDC_FEEDBACK_MAIL: "" }), false);
    assert.throws(() => mail({ ...external, OSO_OIDC_FEEDBACK_MAIL: "yes" }), /OSO_OIDC_FEEDBACK_MAIL/);
    assert.equal(mail({ OSO_OIDC_FEEDBACK_MAIL: "1" }), "not read");
  });

  test("each required setting of external mode is named when it is missing", () => {
    for (const name of [
      "OSO_OIDC_ISSUER",
      "OSO_OIDC_CLIENT_ID",
      "OSO_OIDC_CLIENT_SECRET",
      "OSO_OIDC_ACCOUNT_URL",
      "BETTER_AUTH_URL"
    ] as const) {
      const env: Record<string, string | undefined> = { ...external, [name]: " " };
      assert.throws(() => readIdentityConfig(env), new RegExp(name), name);
    }
  });

  test("the issuer is https, or plain http on a loopback address only", () => {
    assert.throws(() => readIdentityConfig({ ...external, OSO_OIDC_ISSUER: "http://id.example.test" }), /https/);
    assert.throws(() => readIdentityConfig({ ...external, OSO_OIDC_ISSUER: "id.example.test" }), /absolute/);

    for (const issuer of ["http://127.0.0.1:8080", "http://localhost:9000", "http://[::1]:7000"]) {
      const config = readIdentityConfig({ ...external, OSO_OIDC_ISSUER: issuer });
      assert.equal(config.source === "external" && config.issuer, issuer);
    }
  });

  test("the optional addresses are checked when they are set", () => {
    assert.throws(() => readIdentityConfig({ ...external, OSO_OIDC_NEW_WORKSPACE_URL: "javascript:alert(1)" }), /OSO_OIDC_NEW_WORKSPACE_URL/);
    const config = readIdentityConfig({ ...external, OSO_OIDC_NEW_WORKSPACE_URL: "https://id.example.test/new" });
    assert.equal(config.source === "external" && config.newWorkspaceUrl, "https://id.example.test/new");

    assert.throws(() => readIdentityConfig({ ...external, OSO_OIDC_WORKSPACES_URL: "javascript:alert(1)" }), /OSO_OIDC_WORKSPACES_URL/);
    assert.throws(() => readIdentityConfig({ ...external, OSO_OIDC_WORKSPACES_URL: "/workspaces" }), /OSO_OIDC_WORKSPACES_URL/);
  });
});

describe("externalAccountKey and discoveryUrl", () => {
  test("the key is the issuer and the subject, so a subject of another issuer never matches", () => {
    assert.equal(externalAccountKey("https://a.example.test", "42"), "https://a.example.test 42");
    assert.notEqual(externalAccountKey("https://a.example.test", "42"), externalAccountKey("https://b.example.test", "42"));
  });

  test("discovery lives under the issuer", () => {
    assert.equal(discoveryUrl("https://id.example.test/realm/"), "https://id.example.test/realm/.well-known/openid-configuration");
  });
});
