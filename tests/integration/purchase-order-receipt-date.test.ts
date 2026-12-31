// First, before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { assembleBuildUnit, createBuild, startBuild } from "../../src/server/builds/builds";
import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createDesign } from "../../src/server/designs/designs";
import { getPartInventoryHistory } from "../../src/server/inventory/entryMutations";
import { changeReceiptDateForWorkspace } from "../../src/server/purchase-orders/purchaseOrderActions";
import {
  addOrderItem,
  closeOrder,
  createPurchaseOrder,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { changeReceiptDate } from "../../src/server/purchase-orders/purchaseOrderReceiptDate";
import { createTestToken, uniqueSuffix } from "./apiFixtures";
import { uniqueCurrency } from "./currencyCodes";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";
import { ADAPTERS } from "./purchaseOrderAdapters";
import {
  assertConsistent,
  detail,
  move,
  sendBack,
  setup as setupScope,
  stock,
  undo,
  undoSentBack,
  type Bought,
  type Scope
} from "./receiptFixtures";
import { signInAsOwner } from "./signedInOwner";

/**
 * Correcting the day a booked delivery arrived (#850; the owner, 2026-12-31): only dates change, whatever
 * happened to the pieces since, and undoing goes on as if the date had never been changed.
 */

// Nothing here may ask for a rate: the only ones are those a test saves.
const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = (async () => {
    throw new Error("provider unavailable");
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
});

const ORDERED = "2024-03-05T10:00:00.000Z";
const at = (day: string) => `${day}T12:00:00.000Z`;
const [MARCH, APRIL, MAY] = [at("2024-03-20"), at("2024-04-20"), at("2024-05-20")];
const inTwoDays = () => new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

async function setup(label: string) {
  const scope = await setupScope(label);
  await prisma.workspace.update({ where: { id: scope.workspaceId }, data: { primaryCurrency: "PLN" } });
  return scope;
}

async function buy(scope: Scope, quantity: string, unitPrice: string, currency = "PLN"): Promise<Bought> {
  const { workspaceId, supplierId, partId } = scope;
  const { id: orderId } = await createPurchaseOrder({ workspaceId, supplierId, currency, taxRate: "23" });
  const item = await addOrderItem({ workspaceId, orderId, partId, quantity, unitPrice });
  await markOrdered({ workspaceId, orderId, orderedAt: new Date(ORDERED) });
  return { orderId, itemId: item.id };
}

/** Receives `quantity` on a day, or now without one, and answers the delivery's id. */
async function arrive(scope: Scope, bought: Bought, quantity: string, receivedAt?: string) {
  await receiveItems({
    workspaceId: scope.workspaceId,
    orderId: bought.orderId,
    createdByUserId: scope.userId,
    items: [{ itemId: bought.itemId, quantity, locationId: scope.a }],
    receivedAt: receivedAt ? new Date(receivedAt) : undefined
  });
  return (await detail(scope, bought)).receipts.at(-1)!.id;
}

const change = (scope: Scope, bought: Bought, receiptId: string, receivedAt: string, timeZone?: string) =>
  changeReceiptDate({ workspaceId: scope.workspaceId, orderId: bought.orderId, receiptId, receivedAt: new Date(receivedAt), timeZone });

const close = (scope: Scope, bought: Bought) => closeOrder({ workspaceId: scope.workspaceId, orderId: bought.orderId });

const receivedAtOf = async (scope: Scope, bought: Bought) => (await detail(scope, bought)).receivedAt;

/** Everything of the workspace's stock and of the order but the dates that a correction may change. */
async function allButDates(scope: Scope, bought: Bought) {
  const entries = await prisma.inventoryEntry.findMany({
    where: { workspaceId: scope.workspaceId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    omit: { occurredAt: true }
  });
  const order = await detail(scope, bought);
  return JSON.parse(
    JSON.stringify({
      stock: await stock(scope),
      entries,
      order: {
        ...order,
        receivedAt: null,
        updatedAt: null,
        receipts: order.receipts.map((receipt) => ({ ...receipt, receivedAt: null }))
      }
    })
  ) as unknown;
}

const datesOf = async (receiptId: string) =>
  (
    await prisma.inventoryEntry.findMany({ where: { receiptLine: { receiptId } }, select: { occurredAt: true } })
  ).map(({ occurredAt }) => occurredAt?.toISOString() ?? null);

type Change = (orderId: string, receiptId: string, args: Record<string, unknown>) => Promise<string | null>;

/** The three ways to change a date; each answers with the error code, or null. */
const CHANGERS: Record<string, (scope: Scope, access?: "read-only") => Promise<{ change: Change; end: () => Promise<void> }>> = {
  "the app's action": async ({ workspaceId }) => {
    const cookie = await signInAsOwner(workspaceId);
    const { slug } = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    return {
      change: async (orderId, receiptId, args) => {
        const result = await runInRequest(cookie, () =>
          changeReceiptDateForWorkspace({ workspaceSlug: slug, orderId, receiptId, ...(args as { receivedAt: string }) })
        );
        return result.ok ? null : result.error;
      },
      end: async () => {}
    };
  },
  ...Object.fromEntries(
    ADAPTERS.map(([label, connect]) => [
      label,
      async ({ userId, workspaceId }: Scope, access: "read-only" | "read-write" = "read-write") => {
        const api = await connect((await createTestToken(userId, workspaceId, { access })).value);
        return {
          change: (orderId: string, receiptId: string, args: Record<string, unknown>) =>
            api.changeReceiptDate(orderId, receiptId, args).then(() => null, (error: Error) => error.message),
          end: api.close
        };
      }
    ])
  )
};

describe("changing the received date of a booked delivery (#850)", () => {
  for (const [label, connect] of Object.entries(CHANGERS)) {
    test(`${label}: the receipt, its movements and the order carry it, and what cannot be is refused`, async () => {
      const [scope, elsewhere] = [await setup("receipt-date"), await setup("receipt-date-other")];
      const { change: set, end } = await connect(scope);
      const bought = await buy(scope, "10", "2");
      const receiptId = await arrive(scope, bought, "10");
      const before = await allButDates(scope, bought);
      assert.deepEqual(await datesOf(receiptId), [null]);

      for (const receivedAt of [MARCH, APRIL]) {
        assert.equal(await set(bought.orderId, receiptId, { receivedAt }), null);
        const order = await detail(scope, bought);
        assert.deepEqual([order.receipts[0]!.receivedAt, order.receivedAt], [receivedAt, receivedAt]);
        assert.deepEqual(await datesOf(receiptId), [receivedAt]);
      }
      assert.deepEqual(await allButDates(scope, bought), before);

      // The caller's calendar day: 23:30 on the 4th in UTC is the 5th in Warsaw.
      const lateOnTheDayBefore = "2024-03-04T23:30:00.000Z";
      assert.equal(await set(bought.orderId, receiptId, { receivedAt: lateOnTheDayBefore }), "invalid-received-date-before-order");
      assert.equal(await set(bought.orderId, receiptId, { receivedAt: lateOnTheDayBefore, timeZone: "Europe/Warsaw" }), null);
      await change(scope, bought, receiptId, APRIL);

      const other = await buy(scope, "3", "1");
      const undone = await arrive(scope, other, "3", MARCH);
      await undo(scope, other, undone);
      const foreign = await buy(elsewhere, "3", "1");
      const foreignReceipt = await arrive(elsewhere, foreign, "3", MARCH);
      for (const [orderId, id, receivedAt, code] of [
        [bought.orderId, receiptId, at("2024-03-04"), "invalid-received-date-before-order"],
        [bought.orderId, receiptId, inTwoDays(), "invalid-received-date-after-entry"],
        [other.orderId, undone, APRIL, "receipt-already-undone"],
        [other.orderId, receiptId, MARCH, "purchase-order-receipt-not-found"],
        [foreign.orderId, foreignReceipt, APRIL, "purchase-order-not-found"]
      ] as const) {
        assert.equal(await set(orderId, id, { receivedAt }), code);
      }
      assert.deepEqual([await datesOf(receiptId), await datesOf(undone), await datesOf(foreignReceipt)], [[APRIL], [MARCH], [MARCH]]);
      assert.equal(await receivedAtOf(scope, bought), APRIL);
      await end();
    });
  }

  test("somebody who may not change orders cannot change it", async () => {
    const scope = await setup("receipt-date-reader");
    const bought = await buy(scope, "10", "2");
    const receiptId = await arrive(scope, bought, "10", APRIL);
    for (const [label] of ADAPTERS) {
      const { change: set, end } = await CHANGERS[label]!(scope, "read-only");
      assert.equal(await set(bought.orderId, receiptId, { receivedAt: MARCH }), "permission-denied", label);
      await end();
    }
    assert.deepEqual(await datesOf(receiptId), [APRIL]);
  });

  test("a delivery entered on a past day takes no later one, and its own day is the moment it was entered", async () => {
    const scope = await setup("receipt-date-entry");
    const bought = await buy(scope, "10", "2");
    const receiptId = await arrive(scope, bought, "10", MARCH);
    const entered = at("2026-06-10");
    await prisma.purchaseOrderReceipt.update({ where: { id: receiptId }, data: { createdAt: new Date(entered) } });

    await assert.rejects(change(scope, bought, receiptId, at("2026-06-11")), { message: "invalid-received-date-after-entry" });
    // The 11th in Tokyo is still the 10th in UTC.
    await assert.rejects(change(scope, bought, receiptId, "2026-06-10T16:00:00.000Z", "Asia/Tokyo"), {
      message: "invalid-received-date-after-entry"
    });
    await change(scope, bought, receiptId, "2026-06-10T23:00:00.000Z");
    assert.deepEqual(await datesOf(receiptId), [null]);
    assert.equal(await receivedAtOf(scope, bought), entered);
  });

  test("the part's history stands in the new order, and its pages lose and repeat nothing", async () => {
    const scope = await setup("receipt-date-history");
    const { workspaceId, userId, partId } = scope;
    const bought = await buy(scope, "100", "1");
    const receipts: string[] = [];
    for (const quantity of ["1", "2", "3", "4", "5"]) receipts.push(await arrive(scope, bought, quantity, APRIL));
    await change(scope, bought, receipts[3]!, MARCH);
    await change(scope, bought, receipts[0]!, MAY);

    const expected = ["1", "5", "3", "2", "4"];
    const history = await getPartInventoryHistory({ workspaceId, partId });
    assert.deepEqual(history.map(({ quantity }) => quantity), expected);
    for (const [label, connect] of ADAPTERS) {
      const api = await connect((await createTestToken(userId, workspaceId, { access: "read-write" })).value);
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await api.movements(partId, { pageSize: "2", ...(cursor ? { cursor } : {}) });
        seen.push(...page.items.map(({ quantity }) => quantity));
        cursor = page.nextCursor;
      } while (cursor);
      assert.deepEqual(seen, expected, label);
      await api.close();
    }
  });
});

/** A board of six pieces of the part, built. */
async function build(scope: Scope) {
  const { userId, workspaceId } = scope;
  const design = await createDesign({
    userId, workspaceId, workspaceName: "Past", name: "Board", catalogNumber: `BOARD-${uniqueSuffix()}`, unitId: scope.unitId
  });
  assert.ok(design.ok, JSON.stringify(design));
  const revision = await prisma.designRevision.findFirstOrThrow({ where: { workspaceId, designId: design.id } });
  const line = await createBomLineItem({
    userId, workspaceId, revisionId: revision.id,
    input: { designators: "R1-R6", pinnedPartId: scope.partId, categoryId: null, matchers: [] }
  });
  assert.ok(line.ok, JSON.stringify(line));
  const created = await createBuild({ userId, workspaceId, designRevisionId: revision.id, targetQuantity: 1, outputLocationId: scope.b });
  assert.ok(created.ok, JSON.stringify(created));
  const started = await startBuild({ userId, workspaceId, buildId: created.data.id });
  assert.ok(started.ok, JSON.stringify(started));
  const assembled = await assembleBuildUnit({ userId, workspaceId, buildId: created.data.id, unitIndex: 1 });
  assert.ok(assembled.ok, JSON.stringify(assembled));
}

describe("whatever happened to the pieces since (#850)", () => {
  test("moved, built in and partly returned, in a foreign currency, with a free-text line and gone pieces", async () => {
    const scope = await setup("receipt-date-used");
    const { workspaceId, userId, supplierId, partId } = scope;
    const currency = await uniqueCurrency();
    const today = calendarDay(new Date());
    // None for the day it is changed to.
    for (const day of ["2024-03-05", today]) await saveManualExchangeRate({ workspaceId, userId, from: currency, to: "PLN", day, rate: "4.2" });

    const { id: orderId } = await createPurchaseOrder({ workspaceId, supplierId, currency, taxRate: "23" });
    const item = await addOrderItem({ workspaceId, orderId, partId, quantity: "20", unitPrice: "2" });
    const box = await addOrderItem({ workspaceId, orderId, description: "Shipping box", quantity: "1", unitPrice: "3" });
    await markOrdered({ workspaceId, orderId, orderedAt: new Date(ORDERED) });
    await receiveItems({
      workspaceId,
      orderId,
      createdByUserId: userId,
      items: [
        { itemId: item.id, quantity: "20", goneQuantity: "3", locationId: scope.a },
        { itemId: box.id, quantity: "1", locationId: null }
      ]
    });
    const bought = { orderId, itemId: item.id };
    const receiptId = (await detail(scope, bought)).receipts[0]!.id;
    await build(scope);
    await sendBack(scope, bought, "2");
    await move(scope, { entryType: "TRANSFER", quantity: "9", fromLocationId: scope.a, toLocationId: scope.b });
    await assertConsistent(scope);

    const before = await allButDates(scope, bought);
    await assert.rejects(undo(scope, bought, receiptId));
    await change(scope, bought, receiptId, APRIL);
    assert.deepEqual(await datesOf(receiptId), [APRIL]);
    assert.equal(await receivedAtOf(scope, bought), APRIL);
    assert.deepEqual(await allButDates(scope, bought), before);
    await assertConsistent(scope);
  });

  test("undoing the receipt, an earlier one and a return leaves what it does without the change", async () => {
    const history = async (changed: boolean) => {
      const scope = await setup("receipt-date-undo");
      const steps: unknown[] = [];
      const note = async () => {
        const text = JSON.stringify(await stock(scope)).replaceAll(scope.a, "a").replaceAll(scope.workspaceId, "workspace");
        steps.push(JSON.parse(text));
        await assertConsistent(scope);
      };
      const first = await buy(scope, "10", "4");
      const firstReceipt = await arrive(scope, first, "10", MAY);
      const second = await buy(scope, "6", "1");
      const secondReceipt = await arrive(scope, second, "6");
      await sendBack(scope, second, "2", true);
      if (changed) {
        // The later-entered one before the earlier, and the earlier one after it.
        await change(scope, second, secondReceipt, MARCH);
        await change(scope, first, firstReceipt, APRIL);
      }
      await note();
      await undoSentBack(scope, second, (await detail(scope, second)).returns[0]!.id);
      await note();
      await undo(scope, first, firstReceipt);
      await note();
      await undo(scope, second, secondReceipt);
      await note();
      return steps;
    };
    assert.deepEqual(await history(true), await history(false));
  });
});

describe("the order's Received date after a change (#850)", () => {
  test("is its latest delivery's, and an order that still waits has none", async () => {
    const scope = await setup("receipt-date-order");
    const bought = await buy(scope, "6", "1");
    const [first, second] = [await arrive(scope, bought, "2", MARCH), await arrive(scope, bought, "2", APRIL)];
    await change(scope, bought, second, MAY);
    assert.equal(await receivedAtOf(scope, bought), null);

    const third = await arrive(scope, bought, "2", at("2024-03-25"));
    assert.equal(await receivedAtOf(scope, bought), MAY);
    await change(scope, bought, second, at("2024-03-21"));
    assert.equal(await receivedAtOf(scope, bought), at("2024-03-25"));
    await change(scope, bought, first, APRIL);
    assert.equal(await receivedAtOf(scope, bought), APRIL);

    // The one that is undone does not count, and what is received after it does.
    await undo(scope, bought, third);
    assert.equal(await receivedAtOf(scope, bought), null);
    await arrive(scope, bought, "2", at("2024-03-22"));
    assert.equal(await receivedAtOf(scope, bought), APRIL);
  });

  test("closed short: the day it was closed stays while its latest delivery has no day given by hand", async () => {
    const scope = await setup("receipt-date-closed");
    const bought = await buy(scope, "10", "1");
    const [first, second] = [await arrive(scope, bought, "2"), await arrive(scope, bought, "2")];
    await close(scope, bought);
    const closed = await receivedAtOf(scope, bought);

    await change(scope, bought, first, MARCH);
    assert.equal(await receivedAtOf(scope, bought), closed);
    await change(scope, bought, second, APRIL);
    assert.equal(await receivedAtOf(scope, bought), APRIL);
    await change(scope, bought, first, MAY);
    assert.equal(await receivedAtOf(scope, bought), MAY);

    // The other way round: the later-entered one gets the past day first.
    const other = await buy(scope, "10", "1");
    await arrive(scope, other, "2");
    const last = await arrive(scope, other, "2");
    await close(scope, other);
    const closedOther = await receivedAtOf(scope, other);
    await change(scope, other, last, MARCH);
    assert.equal(await receivedAtOf(scope, other), closedOther);
  });

  test("a return entered before the change brings back the corrected date when it is undone", async () => {
    const scope = await setup("receipt-date-return");
    const received = await buy(scope, "4", "1");
    const [first, second] = [await arrive(scope, received, "2", APRIL), await arrive(scope, received, "2", MAY)];
    await sendBack(scope, received, "1", true);
    await sendBack(scope, received, "1", true);
    await change(scope, received, second, MARCH);
    await change(scope, received, first, at("2024-04-02"));
    assert.equal(await receivedAtOf(scope, received), null);
    const [one, two] = (await detail(scope, received)).returns;
    // The first undone hands what the order was before it to the second.
    await undoSentBack(scope, received, two!.id);
    await undoSentBack(scope, received, one!.id);
    assert.equal(await receivedAtOf(scope, received), at("2024-04-02"));

    // Closed short, with the day of closing, which only a day given by hand replaces.
    for (const [day, expected] of [[null, "closed"], [APRIL, APRIL]] as const) {
      const bought = await buy(scope, "10", "1");
      const [early, late] = [await arrive(scope, bought, "2"), await arrive(scope, bought, "2")];
      await close(scope, bought);
      const closed = await receivedAtOf(scope, bought);
      await sendBack(scope, bought, "1", true);
      await change(scope, bought, early, MARCH);
      if (day) await change(scope, bought, late, day);
      await undoSentBack(scope, bought, (await detail(scope, bought)).returns[0]!.id);
      const order = await detail(scope, bought);
      assert.deepEqual([order.status, order.receivedAt], ["CLOSED", expected === "closed" ? closed : expected]);
    }
  });

  test("a delivery that came after a return does not reach what the order was before it", async () => {
    const scope = await setup("receipt-date-later");
    const bought = await buy(scope, "4", "1");
    await arrive(scope, bought, "4", MARCH);
    await sendBack(scope, bought, "1", true);
    const before = await prisma.purchaseOrderReturn.findFirstOrThrow({ where: { workspaceId: scope.workspaceId } });
    const replacement = await arrive(scope, bought, "1", APRIL);
    await change(scope, bought, replacement, MAY);
    assert.equal(await receivedAtOf(scope, bought), MAY);
    const row = await prisma.purchaseOrderReturn.findFirstOrThrow({ where: { workspaceId: scope.workspaceId } });
    assert.deepEqual(row.orderBefore, before.orderBefore);
  });
});
