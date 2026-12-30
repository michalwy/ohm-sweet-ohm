// First, before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as markOrderedRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/mark-ordered/route";
import { auth } from "../../src/server/auth/auth";
import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import { markOrderedForWorkspace } from "../../src/server/purchase-orders/purchaseOrderActions";
import {
  addAdditionalCost,
  addOrderItem,
  addOrderItems,
  createPurchaseOrder,
  getPartPurchaseOrderHistory,
  getPurchaseOrderDetail,
  markOrdered,
  updateAdditionalCost,
  updateOrderItem
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";

/**
 * Orders entered long after they were placed (#787): marking takes the day, and a foreign-currency
 * draft is built without a rate for today. The provider is stubbed to fail; the only rates are those
 * a test saves.
 */

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = (async () => {
    throw new Error("provider unavailable");
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const PAST = "2024-03-05T10:15:00.000Z";
const PAST_DAY = "2024-03-05";

async function setup() {
  const suffix = uniqueSuffix();
  const { workspace, owner } = await createApiTestWorkspace("past-order");
  const workspaceId = workspace.id;
  await prisma.workspace.update({ where: { id: workspaceId }, data: { primaryCurrency: "PLN" } });
  const named = (name: string) => ({ workspaceId, name: `${name} ${suffix}`, normalizedName: `${name}-${suffix}` });
  const unit = await prisma.unit.create({ data: { ...named("pcs"), symbol: "pcs", allowsFraction: false } });
  const maker = await prisma.organization.create({ data: named("maker") });
  const supplier = await prisma.organization.create({ data: named("supplier") });
  const part = await prisma.part.create({
    data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `PAST-${suffix}` }
  });
  const currency = Array.from(randomBytes(3), (byte) => String.fromCharCode(65 + (byte % 26))).join("");
  const saveRate = (day: string, rate: string) =>
    saveManualExchangeRate({ workspaceId, userId: owner.id, from: currency, to: "PLN", day, rate });

  return { workspace, owner, workspaceId, supplierId: supplier.id, partId: part.id, currency, saveRate };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

/** A draft with 10 pieces at 2.00 and 5.00 of shipping, in the foreign currency. */
async function draft(f: Fixture) {
  const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: f.currency });
  const ref = { workspaceId: f.workspaceId, orderId: order.id };
  const item = await addOrderItem({ ...ref, partId: f.partId, quantity: "10", unitPrice: "2" });
  const cost = await addAdditionalCost({ ...ref, label: "Shipping", amount: "5" });
  return { ref, orderId: order.id, itemId: item.id, costId: cost.id };
}

async function figures({ workspaceId, orderId }: { workspaceId: string; orderId: string }) {
  const detail = await getPurchaseOrderDetail(workspaceId, orderId);
  const { rateDay } = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId }, select: { rateDay: true } });
  assert.ok(detail);
  return {
    status: detail.status,
    orderedAt: detail.orderedAt,
    rateDay: rateDay?.toISOString().slice(0, 10) ?? null,
    items: detail.items.map((item) => [item.lineNetValue, item.lineNetValuePrimary, item.lineGrossValuePrimary]),
    costs: detail.additionalCosts.map((cost) => [cost.amount, cost.amountPrimary, cost.grossAmountPrimary]),
    totals: [detail.totalNetValue, detail.totalNetValuePrimary, detail.totalGrossValuePrimary]
  };
}

const AT_PAST_DAY = {
  status: "ORDERED",
  orderedAt: PAST,
  rateDay: PAST_DAY,
  items: [["20.00", "80.00", "80.00"]],
  costs: [["5.00", "20.00", "20.00"]],
  totals: ["25.00", "100.00", "100.00"]
};

type Mark = (orderId: string, input: { orderedAt?: string; timeZone?: string }) => Promise<string | null>;

/** The three ways to mark an order as ordered; each answers with the error code, or null. */
const CALLERS: Record<string, (f: Fixture) => Promise<{ mark: Mark; close?: () => Promise<void> }>> = {
  "the app's action": async (f) => {
    const password = "past-order-password";
    const email = `past-order-${uniqueSuffix()}@example.test`;
    const previous = process.env.OSO_AUTH_ALLOW_SIGN_UP;
    process.env.OSO_AUTH_ALLOW_SIGN_UP = "1";
    try {
      const { user } = await auth.api.signUpEmail({ body: { name: "Past Order", email, password } });
      const signedIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
      const role = await prisma.role.findFirstOrThrow({ where: { workspaceId: f.workspaceId, name: "owner" } });
      await prisma.workspaceMember.create({
        data: { workspaceId: f.workspaceId, userId: user.id, roles: { create: [{ roleId: role.id }] } }
      });
      const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0]!;
      return {
        mark: async (orderId, input) => {
          const result = await runInRequest(cookie, () =>
            markOrderedForWorkspace({ workspaceSlug: f.workspace.slug, orderId, ...input })
          );
          return result.ok ? null : result.error;
        }
      };
    } finally {
      if (previous === undefined) delete process.env.OSO_AUTH_ALLOW_SIGN_UP;
      else process.env.OSO_AUTH_ALLOW_SIGN_UP = previous;
    }
  },
  "the REST API": async (f) => {
    const token = await createTestToken(f.owner.id, f.workspaceId, { access: "read-write" });
    return {
      mark: async (orderId, input) => {
        const response = await markOrderedRoute(
          new Request(`http://localhost/api/v1/purchase-orders/${orderId}/mark-ordered`, {
            method: "POST",
            headers: { ...bearer(token.value), "content-type": "application/json" },
            body: JSON.stringify(input)
          }),
          { params: Promise.resolve({ orderId }) }
        );
        const body = (await response.json()) as { error?: { code: string } };
        return response.ok ? null : body.error!.code;
      }
    };
  },
  MCP: async (f) => {
    const token = await createTestToken(f.owner.id, f.workspaceId, { access: "read-write" });
    const client = new Client({ name: "past-order", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
        requestInit: { headers: bearer(token.value) },
        fetch: (url, init) => mcpPost(new Request(url, init))
      })
    );
    return {
      mark: async (orderId, input) => {
        const result = await client.callTool({ name: "mark_purchase_order_ordered", arguments: { orderId, ...input } });
        const [text] = result.content as Array<{ text: string }>;
        return result.isError ? (JSON.parse(text!.text) as { error: { code: string } }).error.code : null;
      },
      close: () => client.close()
    };
  }
};

describe("marking an order as ordered on the day it was placed (#787)", () => {
  for (const [label, connect] of Object.entries(CALLERS)) {
    test(`${label}: a past day gives its figures, its rate day and its place in the history`, async () => {
      const f = await setup();
      const { mark, close } = await connect(f);
      await f.saveRate(PAST_DAY, "4");

      const past = await draft(f);
      assert.equal(await mark(past.orderId, { orderedAt: PAST }), null);
      assert.deepEqual(await figures(past.ref), AT_PAST_DAY);

      // Without a date it is now, and asks for today's rate as before.
      const current = await draft(f);
      assert.equal(await mark(current.orderId, {}), "exchange-rate-unavailable");
      assert.equal((await figures(current.ref)).status, "DRAFT");
      const before = Date.now();
      await f.saveRate(calendarDay(new Date()), "3");
      assert.equal(await mark(current.orderId, {}), null);
      const now = await figures(current.ref);
      assert.ok(new Date(now.orderedAt!).getTime() >= before);
      assert.deepEqual([now.rateDay, now.totals], [calendarDay(new Date(now.orderedAt!)), ["25.00", "75.00", "75.00"]]);

      // Entered last, it still stands before an order placed later.
      const oldest = await draft(f);
      await f.saveRate("2023-01-02", "5");
      assert.equal(await mark(oldest.orderId, { orderedAt: "2023-01-02T12:00:00Z" }), null);
      const history = await getPartPurchaseOrderHistory({ workspaceId: f.workspaceId, partId: f.partId });
      assert.deepEqual(history.map((line) => line.orderId), [current.orderId, past.orderId, oldest.orderId]);

      await close?.();
    });

    test(`${label}: a date in the future is refused, and nothing changes`, async () => {
      const f = await setup();
      const { mark, close } = await connect(f);
      const { orderId, ref } = await draft(f);
      const before = await figures(ref);

      const inTwoDays = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
      assert.equal(await mark(orderId, { orderedAt: inTwoDays }), "invalid-order-date-in-future");
      assert.deepEqual(await figures(ref), before);

      await close?.();
    });

    test(`${label}: the day is the caller's, not UTC's`, async () => {
      const f = await setup();
      const { mark, close } = await connect(f);
      const { orderId, ref } = await draft(f);
      // 23:30 UTC on the 5th is the 6th in Warsaw, the only day with a rate.
      await f.saveRate("2024-03-06", "4");
      const orderedAt = "2024-03-05T23:30:00.000Z";

      assert.equal(await mark(orderId, { orderedAt }), "exchange-rate-unavailable");
      assert.equal(await mark(orderId, { orderedAt, timeZone: "Europe/Warsaw" }), null);
      assert.deepEqual(await figures(ref), { ...AT_PAST_DAY, orderedAt, rateDay: "2024-03-06" });

      await close?.();
    });
  }

  test("a cleared date is refused, and a missing rate names the order's day", async () => {
    const f = await setup();
    const { ref } = await draft(f);

    await assert.rejects(markOrdered({ ...ref, orderedAt: null }), /order-date-required/);
    await assert.rejects(markOrdered({ ...ref, orderedAt: new Date("nonsense") }), /invalid-date/);
    await assert.rejects(markOrdered({ ...ref, orderedAt: new Date(PAST) }), {
      message: "exchange-rate-unavailable",
      date: PAST_DAY
    });
  });
});

describe("a foreign-currency draft without a rate for today (#787)", () => {
  test("is built and changed with empty primary figures, which marking fills in", async () => {
    const f = await setup();
    const { ref, itemId, costId } = await draft(f);
    const empty = {
      status: "DRAFT",
      orderedAt: null,
      rateDay: null,
      items: [["20.00", null, null]],
      costs: [["5.00", null, null]],
      totals: ["25.00", null, null]
    };
    assert.deepEqual(await figures(ref), empty);

    await updateOrderItem({ ...ref, itemId, quantity: "10", unitPrice: "3" });
    await updateAdditionalCost({ ...ref, costId, label: "Post", amount: "6", taxRate: "50" });
    await addOrderItems({ ...ref, items: [{ partId: f.partId, quantity: "2" }] });
    assert.deepEqual(await figures(ref), {
      ...empty,
      items: [["36.00", null, null]],
      costs: [["6.00", null, null]],
      totals: ["42.00", null, null]
    });

    await f.saveRate(PAST_DAY, "4");
    await markOrdered({ ...ref, orderedAt: new Date(PAST) });
    assert.deepEqual(await figures(ref), {
      ...AT_PAST_DAY,
      items: [["36.00", "144.00", "144.00"]],
      costs: [["6.00", "24.00", "36.00"]],
      totals: ["42.00", "168.00", "180.00"]
    });

    // Once it is ordered, what is added later needs the rate of its day again.
    await prisma.workspaceExchangeRate.deleteMany({ where: { workspaceId: f.workspaceId } });
    await assert.rejects(addOrderItem({ ...ref, partId: f.partId, quantity: "1", unitPrice: "1" }), /exchange-rate-unavailable/);
    await assert.rejects(addAdditionalCost({ ...ref, label: "Duty", amount: "1" }), /exchange-rate-unavailable/);
  });

  test("a figure changed when there is no rate any more does not keep the old one", async () => {
    const f = await setup();
    await f.saveRate(calendarDay(new Date()), "4");
    const { ref, itemId } = await draft(f);
    assert.deepEqual((await figures(ref)).totals, ["25.00", "100.00", "100.00"]);

    await prisma.workspaceExchangeRate.deleteMany({ where: { workspaceId: f.workspaceId } });
    await updateOrderItem({ ...ref, itemId, quantity: "10", unitPrice: "1" });
    const { items, totals } = await figures(ref);
    assert.deepEqual([items, totals], [[["10.00", null, null]], ["15.00", null, null]]);
  });

  test("a cost in another currency than the order's still asks for the order's rate", async () => {
    const f = await setup();
    const { ref } = await draft(f);

    await assert.rejects(addAdditionalCost({ ...ref, label: "Customs", amount: "8", currency: "PLN" }), {
      message: "exchange-rate-unavailable",
      from: f.currency
    });

    await f.saveRate(PAST_DAY, "4");
    await markOrdered({ ...ref, orderedAt: new Date(PAST) });
    await addAdditionalCost({ ...ref, label: "Customs", amount: "8", currency: "PLN" });
    assert.deepEqual((await figures(ref)).costs, [["5.00", "20.00", "20.00"], ["2.00", "8.00", "8.00"]]);
  });

  test("a line priced without a rate is sent again when the order was marked as ordered meanwhile", async () => {
    const f = await setup();
    type Draft = Awaited<ReturnType<typeof draft>>;
    const edits: Record<string, (order: Draft) => Promise<unknown>> = {
      "add an item": ({ ref }) => addOrderItem({ ...ref, partId: f.partId, quantity: "1", unitPrice: "1" }),
      "change an item": ({ ref, itemId }) => updateOrderItem({ ...ref, itemId, quantity: "10", unitPrice: "9" }),
      "add to an item": ({ ref }) => addOrderItems({ ...ref, items: [{ partId: f.partId, quantity: "1" }] }),
      "add a cost": ({ ref }) => addAdditionalCost({ ...ref, label: "Duty", amount: "1" }),
      "change a cost": ({ ref, costId }) => updateAdditionalCost({ ...ref, costId, label: "Shipping", amount: "9" })
    };

    for (const [label, edit] of Object.entries(edits)) {
      const order = await draft(f);
      let marking: Promise<void> | undefined;
      globalThis.fetch = (async () => {
        // While the edit waits for the provider, another request saves a rate and marks the order.
        marking ??= f.saveRate(calendarDay(new Date()), "4").then(() => markOrdered(order.ref));
        await marking;
        throw new Error("provider unavailable");
      }) as typeof fetch;

      await assert.rejects(edit(order), /concurrent-change-try-again/, label);
      await marking;
      assert.deepEqual((await figures(order.ref)).totals, ["25.00", "100.00", "100.00"], label);
      await prisma.workspaceExchangeRate.deleteMany({ where: { workspaceId: f.workspaceId } });
    }
  });
});
