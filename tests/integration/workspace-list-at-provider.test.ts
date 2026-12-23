// Before any module that loads Next.js: the request's cookies need its request scope (isolation/requestScope.ts).
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { before, describe, test } from "node:test";

/**
 * Where a signed-in person lands when the provider keeps their full list of workspaces (#603). The
 * installation is configured before any of the app is loaded, as a process is at its start; nothing
 * here calls the provider.
 */

const LISTED = "https://id.example.test/workspaces";

type App = Awaited<ReturnType<typeof loadApp>>;
let app: App;

async function loadApp() {
  const [lastWorkspace, cookie, requestScope, fixtures, prisma] = await Promise.all([
    import("../../src/server/workspaces/lastWorkspace"),
    import("../../src/lib/lastWorkspaceCookie"),
    import("./isolation/requestScope"),
    import("./apiFixtures"),
    import("./ownerPrisma")
  ]);

  return { ...lastWorkspace, ...cookie, ...requestScope, ...fixtures, prisma: prisma.prisma };
}

function landing(userId: string, remembered?: string) {
  const cookie = remembered ? `${app.LAST_WORKSPACE_COOKIE_NAME}=${encodeURIComponent(remembered)}` : "";
  return app.runInRequest(cookie, () => app.getLastWorkspaceRedirectPath(userId));
}

before(async () => {
  process.env.OSO_IDENTITY_SOURCE = "external";
  process.env.OSO_OIDC_ISSUER = "https://id.example.test";
  process.env.OSO_OIDC_CLIENT_ID = "oso";
  process.env.OSO_OIDC_CLIENT_SECRET = "secret";
  process.env.OSO_OIDC_ACCOUNT_URL = "https://id.example.test/account";
  process.env.OSO_OIDC_WORKSPACES_URL = LISTED;
  process.env.BETTER_AUTH_URL = "http://localhost:3000";

  app = await loadApp();
});

describe("landing with a list of workspaces at the provider (#603)", () => {
  test("a remembered workspace opens directly; otherwise the provider's list does", async () => {
    const { workspace, owner } = await app.createApiTestWorkspace("listed");
    const { workspace: foreign } = await app.createApiTestWorkspace("listed-foreign");

    assert.equal(await landing(owner.id, workspace.slug), `/w/${workspace.slug}/parts`);
    assert.equal(await landing(owner.id), LISTED, "nothing remembered");
    assert.equal(await landing(owner.id, foreign.slug), LISTED, "remembered, but not a member");

    await app.prisma.workspace.update({ where: { id: workspace.id }, data: { archivedAt: new Date() } });
    assert.equal(await landing(owner.id, workspace.slug), LISTED, "remembered, but archived");
  });
});
