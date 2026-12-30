import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";

import { addOrderItems, createPurchaseOrder, markOrdered } from "../../src/server/purchase-orders/purchaseOrderMutations";
import { saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import { createTestToken, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { ADAPTERS, RefusedError, type Api, type Args } from "./purchaseOrderAdapters";
import { setup } from "./receiptFixtures";

/** The lines of an invoice, with prices, on an order in one call, through REST and MCP (#795). */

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

const LINES = 40;

async function start(label: string, connect: (token: string) => Promise<Api>) {
  const scope = await setup(label);
  const { workspaceId, userId, unitId } = scope;
  await prisma.workspace.update({ where: { id: workspaceId }, data: { primaryCurrency: "PLN" } });
  const { manufacturerId } = await prisma.part.findUniqueOrThrow({ where: { id: scope.partId } });
  const suffix = uniqueSuffix();
  const parts = await prisma.part.createManyAndReturn({
    data: Array.from({ length: LINES }, (_, index) => ({
      workspaceId,
      unitId,
      manufacturerId,
      catalogNumber: `LINE-${String(index).padStart(2, "0")}-${suffix}`,
      divisible: index % 2 === 0
    }))
  });
  const token = await createTestToken(userId, workspaceId, { access: "read-write" });
  const order = async (options: { priceEntryMode?: "net" | "gross"; currency?: string } = {}) =>
    (await createPurchaseOrder({ workspaceId, supplierId: scope.supplierId, currency: "PLN", taxRate: "23", ...options })).id;
  const quantities = async (partId: string) => {
    const part = await prisma.part.findUniqueOrThrow({ where: { id: partId } });
    return { planned: part.plannedQty.toString(), onOrder: part.onOrderQty.toString() };
  };
  return { scope, parts: parts.map((part) => part.id), api: await connect(token.value), order, quantities };
}

/** An invoice of 40 lines: its net and gross totals are the sums of what the lines say. */
function invoice(parts: string[], mode: "net" | "gross"): Args[] {
  return parts.map((partId, index) => {
    const quantity = String(index + 1);
    const cents = 137 * (index + 1);
    const total = (cents / 100).toFixed(2);
    const line: Args = { partId, quantity, supplierSku: `SKU-${index}` };
    // By the unit, by the line, or both, as invoices have them.
    if (index % 3 !== 1) line[mode === "net" ? "unitPrice" : "unitGrossPrice"] = "1.37";
    if (index % 3 !== 0) line[mode === "net" ? "lineNetTotal" : "lineGrossTotal"] = total;
    if (index === 7) Object.assign(line, { partId: undefined, description: "Antistatic bags" });
    if (index === 8) Object.assign(line, { partId: null, description: "Labels", supplierSku: null, notes: null });
    if (index === 9) Object.assign(line, { taxRate: "8", notes: "Reduced rate" });
    return line;
  });
}

/** An order without its ids and times, and without what is still to come, which follows its status. */
async function content(api: Api, orderId: string) {
  const { items, totalNetValue, totalGrossValue, ...order } = await api.read(orderId);
  return {
    items: items.map((item) => ({ ...item, id: null, outstandingQuantity: null })),
    totals: [totalNetValue, totalGrossValue],
    primary: ["totalNetValuePrimary", "totalGrossValuePrimary"].map((field) => (order as Args)[field])
  };
}

for (const [adapter, connect] of ADAPTERS) {
  describe(`an invoice's lines in one call through ${adapter} (#795)`, () => {
    for (const mode of ["net", "gross"] as const) {
      test(`40 lines priced ${mode} are the same order as 40 single calls`, async () => {
        const { api, parts, order, quantities, scope } = await start(`invoice-${mode}`, connect);
        const lines = invoice(parts, mode);
        const [atOnce, oneByOne] = [await order({ priceEntryMode: mode }), await order({ priceEntryMode: mode })];

        const { addedCount, itemIds } = await api.addItems(atOnce, lines);
        assert.equal(addedCount, LINES);
        assert.deepEqual(itemIds, (await api.read(atOnce)).items.map((item) => item.id), "the ids, in the order sent");
        assert.deepEqual(await quantities(parts[3]!), { planned: "4", onOrder: "0" });
        for (const line of lines) await api.addItem(oneByOne, line);
        assert.deepEqual(await content(api, atOnce), await content(api, oneByOne));

        // 1.37 × (1 + 2 + … + 40), as the invoice adds it up.
        const { totalNetValue, totalGrossValue } = await api.read(atOnce);
        assert.equal(mode === "net" ? totalNetValue : totalGrossValue, "1123.40");

        // On an ordered order they are on order at once.
        const ordered = await order({ priceEntryMode: mode });
        await api.addItem(ordered, { partId: scope.twinId, quantity: "1" });
        await markOrdered({ workspaceId: scope.workspaceId, orderId: ordered });
        await api.addItems(ordered, lines);
        const { items: [, ...added], ...totals } = await content(api, ordered);
        assert.deepEqual({ items: added, ...totals }, await content(api, oneByOne));
        assert.deepEqual(await quantities(parts[3]!), { planned: "8", onOrder: "4" });
        await api.close();
      });
    }

    test("a foreign-currency draft takes them without a rate for today, at its own day's one when ordered", async () => {
      const { api, parts, order, scope } = await start("invoice-foreign", connect);
      const { workspaceId, userId } = scope;
      const currency = Array.from(randomBytes(3), (byte) => String.fromCharCode(65 + (byte % 26))).join("");
      const [atOnce, oneByOne] = [await order({ currency }), await order({ currency })];
      const lines = invoice(parts, "net");
      await api.addItems(atOnce, lines);
      for (const line of lines) await api.addItem(oneByOne, line);
      assert.deepEqual(await content(api, atOnce), await content(api, oneByOne));
      assert.deepEqual((await content(api, atOnce)).primary, [null, null]);

      await saveManualExchangeRate({ workspaceId, userId, from: currency, to: "PLN", day: "2024-03-05", rate: "4.1234" });
      for (const orderId of [atOnce, oneByOne]) {
        await markOrdered({ workspaceId, orderId, orderedAt: new Date("2024-03-05T10:00:00.000Z") });
      }
      assert.deepEqual(await content(api, atOnce), await content(api, oneByOne));
      await api.addItems(atOnce, [{ partId: scope.twinId, quantity: "1", unitPrice: "2" }]);
      assert.notEqual((await content(api, atOnce)).primary[0], null, "an ordered order has a rate for a new line");
      await api.close();
    });

    test("a line with a price is an item of its own; one with a quantity only joins the part's first item", async () => {
      const { api, order, quantities, scope } = await start("invoice-own", connect);
      const { partId, twinId } = scope;
      const lines = async (orderId: string) =>
        (await api.read(orderId)).items.map((item) => [item.partId === partId ? "part" : "twin", item.quantity, item.unitPrice, item.lineNetValue]);
      const first = { partId, quantity: "10", unitPrice: "1.00" };
      const second = { partId, quantity: "5", unitPrice: "2.00" };
      const both = [["part", "10", "1", "10.00"], ["part", "5", "2", "10.00"]];

      const inTurn = await order();
      const [firstId] = (await api.addItems(inTurn, [first])).itemIds;
      await api.addItems(inTurn, [second]);
      const together = await order();
      const { itemIds } = await api.addItems(together, [first, second]);
      assert.equal(new Set(itemIds).size, 2);
      for (const orderId of [inTurn, together]) {
        assert.deepEqual(await lines(orderId), both);
        assert.equal((await api.read(orderId)).totalNetValue, "20.00");
      }
      assert.deepEqual(await quantities(partId), { planned: "30", onOrder: "0" });

      // Added to the item there, whose price stays.
      assert.deepEqual(await api.addItems(inTurn, [{ partId, quantity: "2" }, { partId: twinId, quantity: "1" }, { partId, quantity: "3" }]), {
        addedCount: 3,
        itemIds: [firstId, (await api.read(inTurn)).items[2]!.id, firstId]
      });
      assert.deepEqual(await lines(inTurn), [["part", "15", "1", "15.00"], both[1], ["twin", "1", null, null]]);
      assert.deepEqual(await quantities(partId), { planned: "35", onOrder: "0" });

      // Also to an item of the same call; its line total grows by the unit.
      const oneCall = await order({ priceEntryMode: "gross" });
      const grown = await api.addItems(oneCall, [
        { partId, quantity: "3", lineGrossTotal: "10.00" },
        { partId, quantity: "3" },
        { partId: twinId, quantity: "2" },
        { partId: twinId, quantity: "4" }
      ]);
      assert.deepEqual([grown.itemIds[1], grown.itemIds[3]], [grown.itemIds[0], grown.itemIds[2]]);
      const steps = await order({ priceEntryMode: "gross" });
      await api.addItems(steps, [{ partId, quantity: "3", lineGrossTotal: "10.00" }, { partId: twinId, quantity: "2" }]);
      await api.addItems(steps, [{ partId, quantity: "3" }, { partId: twinId, quantity: "4" }]);
      assert.deepEqual(await content(api, oneCall), await content(api, steps));

      // Any other detail makes an item too, so that nothing sent is dropped.
      const details = [{ supplierSku: "SKU" }, { taxRate: "8" }, { notes: "Second reel" }, { description: "As on the invoice" }];
      await api.addItems(inTurn, details.map((detail) => ({ partId: twinId, quantity: "1", ...detail })));
      assert.equal((await api.read(inTurn)).items.length, 3 + details.length);
      await api.close();
    });

    test("a bad line adds nothing, and the refusal names every bad line", async () => {
      const { api, parts, order, quantities } = await start("invoice-refused", connect);
      const orderId = await order();
      await api.addItems(orderId, [{ partId: parts[0], quantity: "1", unitPrice: "1.00" }]);
      const before = await api.read(orderId);
      const lines = invoice(parts, "net");
      const withLine = (index: number, bad: Args, sent = lines) => sent.map((line, at) => (at === index ? bad : line));
      const cases: Array<[bad: Args, code: string]> = [
        [{ partId: "no-such-part", quantity: "1" }, "part-not-found"],
        // Every second part is counted whole.
        [{ partId: parts[1], quantity: "1.5", unitPrice: "1.00" }, "fractional-quantity-not-allowed"],
        [{ partId: parts[1], quantity: "10", unitPrice: "1.00", lineNetTotal: "50.00" }, "invalid-unit-price-line-total"],
        [{ partId: parts[1], quantity: "10", unitGrossPrice: "1.00" }, "invalid-gross-amount-on-net-order"],
        [{ quantity: "10", unitPrice: "1.00" }, "missing-required-fields"],
        [{ partId: parts[1], quantity: "0" }, "invalid-quantity"]
      ];
      const refuse = async (sent: Args[], expected: Array<[path: string, code: string]>) =>
        assert.rejects(api.addItems(orderId, sent), (error) => {
          assert.ok(error instanceof RefusedError);
          assert.equal(error.message, expected[0]![1]);
          assert.deepEqual(error.refusal.issues?.map((issue) => [issue.path, issue.code]), expected);
          return true;
        });

      for (const [bad, code] of cases) await refuse(withLine(20, bad), [["items.20", code]]);
      await refuse(
        withLine(3, cases[0]![0], withLine(39, cases[2]![0])),
        [["items.3", cases[0]![1]], ["items.39", cases[2]![1]]]
      );
      assert.deepEqual(await api.read(orderId), before);
      assert.deepEqual(await quantities(parts[3]!), { planned: "0", onOrder: "0" });
      await api.close();
    });
  });
}

test("two invoices at the same moment keep every line (#489, #795)", async () => {
  const { api, parts, order, quantities, scope } = await start("invoice-overlap", ADAPTERS[0][1]);
  const orderId = await order();
  const lines = parts.slice(0, 10).flatMap((partId) => [{ partId, quantity: "2", unitPrice: "1.00" }, { partId, quantity: "1" }]);
  await Promise.all([1, 2].map(() => addOrderItems({ workspaceId: scope.workspaceId, orderId, items: lines })));
  const { items, totalNetValue } = await api.read(orderId);
  assert.equal(items.length, 20);
  assert.equal(items.reduce((sum, item) => sum + Number(item.quantity), 0), 60);
  assert.equal(totalNetValue, "60.00");
  assert.deepEqual(await quantities(parts[0]!), { planned: "6", onOrder: "0" });
});
