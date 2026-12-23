import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { readIdentityConfig } from "../../src/server/auth/identitySource";
import { workspaceListAddress } from "../../src/server/workspaces/workspaceListAddress";

const external = {
  OSO_IDENTITY_SOURCE: "external",
  OSO_OIDC_ISSUER: "https://id.example.test",
  OSO_OIDC_CLIENT_ID: "oso",
  OSO_OIDC_CLIENT_SECRET: "secret",
  OSO_OIDC_ACCOUNT_URL: "https://id.example.test/account",
  BETTER_AUTH_URL: "https://oso.example.test"
};
const listed = "https://id.example.test/workspaces";

describe("workspaceListAddress (#603)", () => {
  test("the provider's list when it is configured", () => {
    assert.equal(workspaceListAddress(readIdentityConfig({ ...external, OSO_OIDC_WORKSPACES_URL: listed })), listed);
  });

  test("the app's own list without the setting, and always in local mode", () => {
    assert.equal(workspaceListAddress(readIdentityConfig(external)), "/workspaces");
    assert.equal(workspaceListAddress(readIdentityConfig({ ...external, OSO_OIDC_WORKSPACES_URL: " " })), "/workspaces");
    assert.equal(workspaceListAddress(readIdentityConfig({ OSO_OIDC_WORKSPACES_URL: listed })), "/workspaces");
  });
});
