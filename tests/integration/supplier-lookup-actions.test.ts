// Before any module that loads Next.js: server actions need its request scope (isolation/requestScope.ts).
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import {
  getSupplierPartAttributesForWorkspace,
  searchSupplierPartsForWorkspace
} from "../../src/server/integrations/supplierActions";
import { setWorkspaceActiveSupplierProvider } from "../../src/server/integrations/providerSettings";
import { upsertWorkspaceTmeIntegration } from "../../src/server/integrations/tme";
import {
  getExchangeRateForWorkspace,
  lookupSupplierItemForWorkspace
} from "../../src/server/purchase-orders/purchaseOrderActions";
import { uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture } from "./partScreenFixture";

/**
 * The app's own supplier lookups need the right to edit (#707, the owner's decision of 2026-12-25),
 * and its exchange-rate action takes the API's input (#710). `fetch` is a stub that counts requests.
 */

const realFetch = globalThis.fetch;
let requests: string[] = [];

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push(url);

    return url.includes("/auth/token")
      ? Response.json({ access_token: "tme-access-token" })
      : new Response("not stubbed", { status: 500 });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  requests = [];
});

describe("the app's lookups (#707, #710)", () => {
  test("a supplier is asked only for a person who may edit", async () => {
    const fx = await createPartScreenFixture("lookup-actions");
    const workspaceSlug = fx.workspace.slug;

    await upsertWorkspaceTmeIntegration({ workspaceId: fx.workspace.id, clientId: "tme-client", clientSecret: "tme-secret" });
    await setWorkspaceActiveSupplierProvider({ workspaceId: fx.workspace.id, provider: "tme" });

    const created = await fx.screenCreate(`LA-${uniqueSuffix()}`);
    assert.ok(created.ok);
    const partId = created.part.id;

    const lookups = [
      () => searchSupplierPartsForWorkspace({ workspaceSlug, query: "NE555P" }),
      () => getSupplierPartAttributesForWorkspace({ workspaceSlug, catalogNumber: "NE555P" }),
      () => lookupSupplierItemForWorkspace({ workspaceSlug, partId })
    ];

    for (const lookup of lookups) {
      requests = [];
      await fx.asScreenUser<unknown>(lookup);
      assert.ok(requests.length > 0, "an editor's lookup reaches the supplier");
    }

    const reader = await prisma.role.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, name: "reader" } });
    await prisma.workspaceMemberRole.updateMany({
      where: { workspaceMember: { workspaceId: fx.workspace.id } },
      data: { roleId: reader.id }
    });
    requests = [];

    const [search, attributes, item] = lookups;
    assert.deepEqual(await fx.asScreenUser<unknown>(search), { ok: false, error: "search-request-failed" });
    assert.deepEqual(await fx.asScreenUser<unknown>(attributes), { ok: false, reason: "use-search-fallback" });
    assert.partialDeepStrictEqual(await fx.asScreenUser<unknown>(item), { ok: false, error: "workspace-permission-denied" });
    assert.deepEqual(requests, []);
  });

  test("the exchange-rate action takes three-letter currency codes only", async () => {
    const fx = await createPartScreenFixture("rate-action");
    const ask = (from: string, to: string) =>
      fx.asScreenUser(() =>
        getExchangeRateForWorkspace({ workspaceSlug: fx.workspace.slug, from, to, date: "2026-06-01" })
      );

    for (const [from, to] of [["EURO", "PLN"], ["EUR", "pln"], ["", "PLN"], ["E/R", "PLN"]]) {
      assert.partialDeepStrictEqual(await ask(from, to), { ok: false, error: "invalid-input" });
    }
    assert.deepEqual(requests, []);

    await prisma.workspaceExchangeRate.create({
      data: { workspaceId: fx.workspace.id, baseCurrency: "EUR", quoteCurrency: "PLN", date: new Date("2026-06-01"), rate: "4.25" }
    });
    assert.partialDeepStrictEqual(await ask("EUR", "PLN"), {
      ok: true,
      data: { rate: "4.25", source: "MANUAL", rateDate: "2026-06-01" }
    });
  });
});
