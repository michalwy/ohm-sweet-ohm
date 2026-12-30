// First, before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";

import type { StockCondition } from "../../src/lib/stockConditions";
import { assembleBuildUnit, createBuild, startBuild } from "../../src/server/builds/builds";
import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createDesign } from "../../src/server/designs/designs";
import { getPartInventoryHistory, getPartInventoryHistoryPage } from "../../src/server/inventory/entryMutations";
import { encodeListCursor } from "../../src/server/pagination";
import { receiveItemsForWorkspace } from "../../src/server/purchase-orders/purchaseOrderActions";
import {
  addAdditionalCost,
  addOrderItem,
  closeOrder,
  createPurchaseOrder,
  deleteAdditionalCost,
  markOrdered,
  receiveItems,
  updateAdditionalCost
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { createTestToken, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";
import { ADAPTERS } from "./purchaseOrderAdapters";
import {
  assertConsistent,
  detail,
  move,
  order as orderToday,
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
 * Deliveries entered after the day they arrived (#788; the owner, 2026-12-30): the day is on the receipt,
 * its movements and the order, and sets the exchange rate; stock and averages go by the order of entry.
 */

// The only exchange rates are those a test saves.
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
const ARRIVED = "2024-03-20T14:30:00.000Z";
const inTwoDays = () => new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

async function setup(label: string) {
  const scope = await setupScope(label);
  const { workspaceId, userId } = scope;
  await prisma.workspace.update({ where: { id: workspaceId }, data: { primaryCurrency: "PLN" } });
  const currency = Array.from(randomBytes(3), (byte) => String.fromCharCode(65 + (byte % 26))).join("");
  const saveRate = (day: string, rate: string) =>
    saveManualExchangeRate({ workspaceId, userId, from: currency, to: "PLN", day, rate });
  return { ...scope, currency, saveRate };
}

type BuyOptions = { currency?: string; partId?: string; orderedAt?: string; taxRate?: string };

/** An order of one item, placed on a past day. */
async function buy(scope: Scope, quantity: string, unitPrice: string, options: BuyOptions = {}): Promise<Bought> {
  const { workspaceId, supplierId } = scope;
  const { currency = "PLN", partId = scope.partId, orderedAt = ORDERED, taxRate = "0" } = options;
  const { id: orderId } = await createPurchaseOrder({ workspaceId, supplierId, currency, taxRate });
  const item = await addOrderItem({ workspaceId, orderId, partId, quantity, unitPrice });
  await markOrdered({ workspaceId, orderId, orderedAt: new Date(orderedAt) });
  return { orderId, itemId: item.id };
}

type ArriveOptions = { condition?: StockCondition; timeZone?: string; exchangeRate?: string };

/** Receives `quantity` on a day, or now without one, and answers the delivery. */
async function arrive(scope: Scope, bought: Bought, quantity: string, receivedAt?: string, options: ArriveOptions = {}) {
  const { condition, ...rest } = options;
  await receiveItems({
    workspaceId: scope.workspaceId,
    orderId: bought.orderId,
    createdByUserId: scope.userId,
    items: [{ itemId: bought.itemId, quantity, locationId: scope.a, condition }],
    receivedAt: receivedAt ? new Date(receivedAt) : undefined,
    ...rest
  });
  return (await detail(scope, bought)).receipts.at(-1)!;
}

const movementsOf = (partId: string) =>
  prisma.inventoryEntry.findMany({ where: { partId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

const averages = async (partId: string) => {
  const part = await prisma.part.findUniqueOrThrow({ where: { id: partId } });
  return [part.avgNetCostPrimary?.toFixed(4) ?? null, part.avgGrossCostPrimary?.toFixed(4) ?? null];
};

const receivedAtOf = async ({ orderId }: Bought) =>
  (await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId } })).receivedAt?.toISOString() ?? null;

type Receive = (orderId: string, args: Record<string, unknown>) => Promise<string | null>;

/** The three ways to receive; each answers with the error code, or null. */
const CALLERS: Record<string, (scope: Scope) => Promise<{ receive: Receive; close: () => Promise<void> }>> = {
  "the app's action": async ({ workspaceId }) => {
    const cookie = await signInAsOwner(workspaceId);
    const { slug } = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    return {
      receive: async (orderId, args) => {
        const result = await runInRequest(cookie, () =>
          receiveItemsForWorkspace({ workspaceSlug: slug, orderId, ...(args as { items: [] }) })
        );
        return result.ok ? null : result.error;
      },
      close: async () => {}
    };
  },
  ...Object.fromEntries(
    ADAPTERS.map(([label, connect]) => [
      label,
      async ({ userId, workspaceId }: Scope) => {
        const api = await connect((await createTestToken(userId, workspaceId, { access: "read-write" })).value);
        return {
          receive: (orderId: string, args: Record<string, unknown>) =>
            api.receive(orderId, args).then(() => null, (error: Error) => error.message),
          close: api.close
        };
      }
    ])
  )
};

describe("receiving a delivery on the day it arrived (#788)", () => {
  for (const [label, connect] of Object.entries(CALLERS)) {
    test(`${label}: the day, its rate and its source are kept`, async () => {
      const scope = await setup("received-date");
      const { receive, close } = await connect(scope);
      await scope.saveRate("2024-03-05", "4");
      await scope.saveRate("2024-03-20", "4.5");
      const bought = await buy(scope, "10", "2", { currency: scope.currency });
      const items = (quantity: string) => [{ itemId: bought.itemId, quantity, locationId: scope.a }];
      const unchanged = { order: await detail(scope, bought), stock: await stock(scope) };

      for (const [args, code] of [
        [{ receivedAt: inTwoDays() }, "invalid-received-date-in-future"],
        [{ receivedAt: "2024-03-04T12:00:00.000Z" }, "invalid-received-date-before-order"],
        // No rate for today, which is what a receipt without a date asks for, as before.
        [{}, "exchange-rate-unavailable"]
      ] as const) {
        assert.equal(await receive(bought.orderId, { items: items("10"), ...args }), code);
        assert.deepEqual({ order: await detail(scope, bought), stock: await stock(scope) }, unchanged);
      }
      assert.equal((await movementsOf(scope.partId)).length, 0);

      const start = Date.now();
      assert.equal(await receive(bought.orderId, { items: items("4"), receivedAt: ARRIVED }), null);
      // The day it was ordered is not before the order, whatever the hour.
      assert.equal(await receive(bought.orderId, { items: items("6"), receivedAt: "2024-03-05T00:00:00.000Z" }), null);

      const { receipts, status } = await detail(scope, bought);
      assert.equal(status, "RECEIVED");
      assert.deepEqual(receipts.map((receipt) => receipt.receivedAt), [ARRIVED, "2024-03-05T00:00:00.000Z"]);
      assert.ok(receipts.every((receipt) => Date.parse(receipt.createdAt) >= start - 1000), "entered now");
      assert.equal(await receivedAtOf(bought), ARRIVED, "the latest of its deliveries, whatever the order of entry");
      assert.deepEqual(
        (await movementsOf(scope.partId)).map((row) => [
          row.occurredAt?.toISOString(),
          row.exchangeRate?.toString(),
          row.exchangeRateSource,
          row.exchangeRateDate?.toISOString().slice(0, 10),
          row.unitCostPrimary?.toString()
        ]),
        [
          [ARRIVED, "4.5", "MANUAL", "2024-03-20", "9"],
          ["2024-03-05T00:00:00.000Z", "4", "MANUAL", "2024-03-05", "8"]
        ]
      );
      await close();
    });

    test(`${label}: the day is the caller's, not UTC's`, async () => {
      const scope = await setup("received-zone");
      const { receive, close } = await connect(scope);
      await scope.saveRate("2024-03-05", "4");
      // 23:30 UTC on the 20th is the 21st in Warsaw, the only day with a rate of 5.
      await scope.saveRate("2024-03-20", "4.5");
      await scope.saveRate("2024-03-21", "5");
      const bought = await buy(scope, "2", "2", { currency: scope.currency });
      const args = {
        items: [{ itemId: bought.itemId, quantity: "1", locationId: scope.a }],
        receivedAt: "2024-03-20T23:30:00.000Z"
      };
      assert.equal(await receive(bought.orderId, args), null);
      assert.equal(await receive(bought.orderId, { ...args, timeZone: "Europe/Warsaw" }), null);
      assert.deepEqual((await movementsOf(scope.partId)).map((row) => row.exchangeRate?.toString()), ["4.5", "5"]);
      await close();
    });
  }

  test("without a date nothing is different: no date is stored, and what is shown is when it was entered", async () => {
    const scope = await setup("received-now");
    const bought = await orderToday(scope, "3", "2", { currency: "PLN" });
    const receipt = await arrive(scope, bought, "3");
    const stored = await prisma.purchaseOrderReceipt.findUniqueOrThrow({ where: { id: receipt.id } });
    const [movement] = await movementsOf(scope.partId);
    // As every row from before the columns were added has them.
    assert.deepEqual([stored.receivedAt, movement!.occurredAt], [null, null]);
    assert.equal(receipt.receivedAt, stored.createdAt.toISOString());
    assert.equal(await receivedAtOf(bought), stored.createdAt.toISOString());
    const [shown] = await getPartInventoryHistory({ workspaceId: scope.workspaceId, partId: scope.partId });
    assert.deepEqual([shown!.occurredAt, shown!.createdAt], Array(2).fill(movement!.createdAt.toISOString()));

    // A later hour of today is now, not the future.
    const evening = await orderToday(scope, "1", "2", { currency: "PLN" });
    await arrive(scope, evening, "1", `${calendarDay(new Date())}T23:59:59.999Z`);
    assert.equal((await movementsOf(scope.partId))[1]!.occurredAt, null);
  });

  test("a rate typed by hand is one of the delivery's day", async () => {
    const scope = await setup("received-typed-rate");
    await scope.saveRate("2024-03-05", "4");
    const bought = await buy(scope, "1", "2", { currency: scope.currency });
    await arrive(scope, bought, "1", ARRIVED, { exchangeRate: "4.4" });
    const [movement] = await movementsOf(scope.partId);
    assert.deepEqual([movement!.exchangeRate?.toString(), movement!.exchangeRateDate?.toISOString().slice(0, 10)], ["4.4", "2024-03-20"]);
  });
});

/** A board of `quantity` pieces of the part, built and in stock: its part. */
async function build(scope: Scope, quantity: number) {
  const { userId, workspaceId } = scope;
  const design = await createDesign({
    userId, workspaceId, workspaceName: "Past", name: "Board", catalogNumber: `BOARD-${uniqueSuffix()}`, unitId: scope.unitId
  });
  assert.ok(design.ok, JSON.stringify(design));
  const revision = await prisma.designRevision.findFirstOrThrow({
    where: { workspaceId, designId: design.id },
    include: { design: true }
  });
  const line = await createBomLineItem({
    userId, workspaceId, revisionId: revision.id,
    input: { designators: `R1-R${quantity}`, pinnedPartId: scope.partId, categoryId: null, matchers: [] }
  });
  assert.ok(line.ok, JSON.stringify(line));
  const created = await createBuild({ userId, workspaceId, designRevisionId: revision.id, targetQuantity: 1, outputLocationId: scope.b });
  assert.ok(created.ok, JSON.stringify(created));
  const buildId = created.data.id;
  const started = await startBuild({ userId, workspaceId, buildId });
  assert.ok(started.ok, JSON.stringify(started));
  const assembled = await assembleBuildUnit({ userId, workspaceId, buildId, unitIndex: 1 });
  assert.ok(assembled.ok, JSON.stringify(assembled));
  return revision.design.outputPartId;
}

describe("a past delivery and the average cost (#788, the owner's answer to Q1)", () => {
  for (const condition of ["NEW", "SALVAGED"] as const) {
    test(`${condition}: the average changes from now on, and a finished board keeps its cost`, async () => {
      const scope = await setup("received-average");
      // Pieces in another condition have an average of their own, which stays.
      const other = condition === "NEW" ? "SALVAGED" : "NEW";
      await arrive(scope, await buy(scope, "10", "4", { taxRate: "23" }), "10", ARRIVED, { condition });
      const board = await build(scope, 6);
      assert.deepEqual(await averages(board), ["24.0000", "29.5200"]);
      assert.deepEqual(await averages(scope.partId), ["4.0000", "4.9200"]);

      const old = await buy(scope, "10", "1", { taxRate: "23", orderedAt: "2022-01-10T10:00:00.000Z" });
      await arrive(scope, old, "10", "2022-01-20T10:00:00.000Z", { condition });
      assert.deepEqual(await averages(scope.partId), ["1.8571", "2.2843"]);
      assert.deepEqual(await averages(board), ["24.0000", "29.5200"], "what was used keeps its cost");
      // 14 pieces and the board are what was paid for the two deliveries: 40.00 and 10.00.
      const part = await prisma.part.findUniqueOrThrow({ where: { id: scope.partId } });
      assert.equal(part.avgNetCostPrimary!.mul(part.currentStock).plus(24).toFixed(2), "50.00");

      await arrive(scope, await buy(scope, "5", "9"), "5", ARRIVED, { condition: other });
      const costs = await prisma.partConditionCost.findMany({ where: { partId: scope.partId }, orderBy: { condition: "asc" } });
      assert.deepEqual(
        Object.fromEntries(costs.filter((row) => row.avgNetCostPrimary).map((row) => [row.condition, row.avgNetCostPrimary!.toFixed(4)])),
        { [condition]: "1.8571", [other]: "9.0000" }
      );
      await assertConsistent(scope);
    });
  }

  test("undoing, returns and later costs do as without a date", async () => {
    /** The same work with dates and without; what it leaves after each step. */
    const history = async (dated: boolean) => {
      const scope = await setup("received-same");
      const day = (value: string) => (dated ? value : undefined);
      const steps: unknown[] = [];
      const note = async (what: string) => {
        const { a, workspaceId } = scope;
        const text = JSON.stringify(await stock(scope)).replaceAll(a, "a").replaceAll(workspaceId, "workspace");
        steps.push([what, JSON.parse(text)]);
        await assertConsistent(scope);
      };
      const refused = async (what: string, run: Promise<unknown>) => steps.push([what, await run.then(() => null, (error: Error) => error.message)]);

      const first = await buy(scope, "10", "4", { taxRate: "23" });
      const firstReceipt = await arrive(scope, first, "10", day("2024-05-01T10:00:00.000Z"));
      await note("first");
      // Entered later, and arrived earlier.
      const second = await buy(scope, "6", "1", { taxRate: "23" });
      const secondReceipt = await arrive(scope, second, "6", day(ARRIVED));
      await note("second");
      await sendBack(scope, second, "2", true);
      await note("sent back");
      await undoSentBack(scope, second, (await detail(scope, second)).returns[0]!.id);
      await note("return undone");
      const cost = await addAdditionalCost({ workspaceId: scope.workspaceId, orderId: first.orderId, label: "Duty", amount: "7" });
      await note("late cost");
      await refused("undo under a later cost", undo(scope, first, firstReceipt.id));
      await deleteAdditionalCost({ workspaceId: scope.workspaceId, orderId: first.orderId, costId: cost.id });
      await note("late cost removed");
      // The one entered first goes while the later-entered one stays, and the other way round.
      await undo(scope, first, firstReceipt.id);
      await note("first undone");
      const again = await arrive(scope, first, "10", day("2024-05-01T10:00:00.000Z"));
      await undo(scope, second, secondReceipt.id);
      await note("second undone");
      await move(scope, { entryType: "ISSUE", quantity: "1", fromLocationId: scope.a });
      await refused("undo of used pieces", undo(scope, first, again.id));
      await note("used");
      return steps;
    };

    const withDates = await history(true);
    assert.deepEqual(withDates, await history(false));
    const refusals = withDates.filter((step) => typeof (step as unknown[])[1] === "string").map((step) => (step as unknown[])[1]);
    assert.deepEqual(refusals, ["receipt-followed-by-cost", "receipt-pieces-used"]);
  });
});

describe("an order's Received date (#788)", () => {
  test("closed short, it is the last delivery's when that was given, else today", async () => {
    const scope = await setup("received-closed");
    const { workspaceId } = scope;
    const given = await buy(scope, "10", "1");
    await arrive(scope, given, "2", ARRIVED);
    await arrive(scope, given, "2", "2024-03-10T10:00:00.000Z");
    await closeOrder({ workspaceId, orderId: given.orderId });
    assert.equal(await receivedAtOf(given), ARRIVED);

    const today = await buy(scope, "10", "1");
    const start = Date.now();
    await arrive(scope, today, "2", ARRIVED);
    await arrive(scope, today, "2");
    await closeOrder({ workspaceId, orderId: today.orderId });
    assert.ok(Date.parse((await receivedAtOf(today))!) >= start);
  });

  test("a delivery undone does not count, and an undone return brings the date back", async () => {
    const scope = await setup("received-undone");
    const bought = await buy(scope, "4", "1");
    const late = await arrive(scope, bought, "2", "2024-04-30T10:00:00.000Z");
    await undo(scope, bought, late.id);
    await arrive(scope, bought, "4", ARRIVED);
    assert.equal(await receivedAtOf(bought), ARRIVED);

    await sendBack(scope, bought, "1", true);
    assert.equal(await receivedAtOf(bought), null);
    await undoSentBack(scope, bought, (await detail(scope, bought)).returns[0]!.id);
    assert.equal(await receivedAtOf(bought), ARRIVED);

    await sendBack(scope, bought, "1", true);
    await arrive(scope, bought, "1", "2024-05-02T10:00:00.000Z");
    assert.equal(await receivedAtOf(bought), "2024-05-02T10:00:00.000Z");
  });
});

describe("the movement history by day (#788)", () => {
  for (const [adapter, connect] of ADAPTERS) {
    test(`${adapter}: its pages follow the days, and lose and repeat nothing`, async () => {
      const scope = await setup("received-history");
      const { workspaceId, userId, partId } = scope;
      const api = await connect((await createTestToken(userId, workspaceId, { access: "read-write" })).value);
      // Entered in this order; several on one moment, and three without a date.
      const days = ["2024-03-20", null, "2024-03-12", "2024-03-20", "2024-03-20", "2024-03-11", null, "2024-04-01", null];
      const bought = await buy(scope, "100", "1");
      for (const [index, day] of days.entries()) {
        await arrive(scope, bought, String(index + 1), day ? `${day}T12:00:00.000Z` : undefined);
      }
      // By the quantity, which says when each was entered.
      const oldestFirst = ["6", "3", "1", "4", "5", "8", "2", "7", "9"];
      const newestFirst = [...oldestFirst].reverse();

      for (const sortDir of ["asc", "desc"] as const) {
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
          const page = await api.movements(partId, { sortDir, pageSize: "2", ...(cursor ? { cursor } : {}) });
          assert.ok(page.items.length <= 2);
          seen.push(...page.items.map((item) => item.quantity));
          cursor = page.nextCursor;
        } while (cursor);
        assert.deepEqual(seen, sortDir === "asc" ? oldestFirst : newestFirst, sortDir);
      }
      const dialog = await getPartInventoryHistory({ workspaceId, partId });
      assert.deepEqual(dialog.map((item) => item.quantity), newestFirst);
      const [first] = (await api.movements(partId, { sortDir: "asc" })).items;
      assert.equal(first!.occurredAt, "2024-03-11T12:00:00.000Z");
      assert.ok(first!.createdAt > first!.occurredAt);
      await api.close();
    });
  }

  test("a page asked for with a cursor from before movements had a day goes on where it was", async () => {
    const scope = await setup("received-cursor");
    const { workspaceId, partId } = scope;
    for (const quantity of ["1", "2", "3"]) await move(scope, { entryType: "RECEIPT", quantity, toLocationId: scope.a });
    const rows = await movementsOf(partId);
    const cursor = encodeListCursor({ createdAt: rows[1]!.createdAt.toISOString(), id: rows[1]!.id });
    const page = await getPartInventoryHistoryPage({ workspaceId, partId, cursor });
    assert.deepEqual(page.items.map((item) => item.quantity), ["1"]);
  });
});

describe("the day of an additional cost's own rate (#788)", () => {
  test("a cost in another currency, and one after a receipt, are converted at the day given", async () => {
    const scope = await setup("received-cost");
    const { workspaceId } = scope;
    await scope.saveRate("2024-03-05", "4");
    await scope.saveRate("2024-03-18", "4.2");
    const costs = async (bought: Bought) =>
      (await detail(scope, bought)).additionalCosts.map((cost) => [cost.amount, cost.amountPrimary, cost.exchangeRate?.date ?? null]);

    const home = await buy(scope, "10", "1");
    const ref = { workspaceId, orderId: home.orderId };
    const customs = { label: "Customs", amount: "10", currency: scope.currency };
    await assert.rejects(addAdditionalCost({ ...ref, ...customs }), /exchange-rate-unavailable/);
    const { id: costId } = await addAdditionalCost({ ...ref, ...customs, rateDate: "2024-03-18" });
    assert.deepEqual(await costs(home), [["42.00", "42.00", "2024-03-18"]]);
    await updateAdditionalCost({ ...ref, costId, label: "Duty", amount: "10" });
    assert.deepEqual(await costs(home), [["42.00", "42.00", "2024-03-18"]], "an edit keeps it");
    await updateAdditionalCost({ ...ref, costId, label: "Duty", amount: "10", rateDate: "2024-03-05" });
    assert.deepEqual(await costs(home), [["40.00", "40.00", "2024-03-05"]]);

    for (const [rateDate, code] of [
      [inTwoDays().slice(0, 10), "invalid-rate-date-in-future"],
      ["2024-02-30", "invalid-date"]
    ] as const) {
      await assert.rejects(addAdditionalCost({ ...ref, ...customs, rateDate }), { message: code });
      await assert.rejects(updateAdditionalCost({ ...ref, costId, label: "Duty", amount: "1", rateDate }), { message: code });
    }
    // A cost at the order's rate has no day of its own.
    await assert.rejects(addAdditionalCost({ ...ref, label: "Post", amount: "1", rateDate: "2024-03-18" }), {
      message: "exchange-rate-not-needed"
    });
    assert.deepEqual(await costs(home), [["40.00", "40.00", "2024-03-05"]]);

    const foreign = await buy(scope, "10", "1", { currency: scope.currency });
    await arrive(scope, foreign, "10", "2024-03-18T10:00:00.000Z");
    const late = { workspaceId, orderId: foreign.orderId, label: "Post", amount: "10" };
    await assert.rejects(addAdditionalCost(late), /exchange-rate-unavailable/);
    await addAdditionalCost({ ...late, rateDate: "2024-03-18" });
    assert.deepEqual(await costs(foreign), [["10.00", "42.00", "2024-03-18"]]);
    assert.deepEqual((await averages(scope.partId))[0], "8.4000", "10 at 4.20, and 4.20 more on each");
    await assertConsistent(scope);
  });

  for (const [adapter, connect] of ADAPTERS) {
    test(`${adapter} takes it for a new cost and for a change`, async () => {
      const scope = await setup("received-cost-api");
      await scope.saveRate("2024-03-18", "4.2");
      await scope.saveRate("2024-03-19", "4.3");
      const api = await connect((await createTestToken(scope.userId, scope.workspaceId, { access: "read-write" })).value);
      const { orderId } = await buy(scope, "1", "1");
      const costId = await api.addCost(orderId, { label: "Duty", amount: "10", currency: scope.currency, rateDate: "2024-03-18" });
      assert.equal((await api.read(orderId)).additionalCosts[0]!.amount, "42.00");
      await api.updateCost(orderId, costId, { rateDate: "2024-03-19" });
      assert.equal((await api.read(orderId)).additionalCosts[0]!.amount, "43.00");
      await api.close();
    });
  }
});
