import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import { amountFigures, lineFigures, typedGrossUnitPrice } from "../../src/server/purchase-orders/itemPricing";
import {
  addAdditionalCost,
  addOrderItem,
  createPurchaseOrder,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { createTestToken } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { ADAPTERS, figures, mcpApi, type Api, type Args } from "./purchaseOrderAdapters";
import { setup, type Scope } from "./receiptFixtures";

/** Gross prices and costs of a gross order, sent through REST and MCP (#794). */

async function start(label: string, connect: (token: string) => Promise<Api>) {
  const scope = await setup(label);
  await prisma.workspace.update({ where: { id: scope.workspaceId }, data: { primaryCurrency: "PLN" } });
  const token = await createTestToken(scope.userId, scope.workspaceId, { access: "read-write" });
  const order = async (priceEntryMode: "net" | "gross" = "gross", currency = "PLN") =>
    (await createPurchaseOrder({ workspaceId: scope.workspaceId, supplierId: scope.supplierId, currency, taxRate: "23", priceEntryMode })).id;
  return { scope, api: await connect(token.value), order };
}

for (const [adapter, connect] of ADAPTERS) {
  describe(`gross prices through ${adapter} (#794)`, () => {
    test("three lines of 15.00 are 45.00, and a cost of 15.00 is 15.00", async () => {
      const { scope, api, order } = await start("gross-in", connect);
      const orderId = await order();
      const { partId } = scope;
      await api.addItem(orderId, { partId, quantity: "1", unitGrossPrice: "15.00" });
      await api.addItem(orderId, { partId, quantity: "3", lineGrossTotal: "15.00" });
      await api.addItem(orderId, { description: "Box", quantity: "10", unitGrossPrice: "1.50", lineGrossTotal: "15.00" });
      assert.equal((await api.read(orderId)).totalGrossValue, "45.00");
      await api.addCost(orderId, { label: "Shipping", grossAmount: "15.00" });

      assert.deepEqual(figures(await api.read(orderId)), {
        items: [
          ["1", "12.1951", "15.00", "12.20", "15.00"],
          ["3", "4.065", "5.00", "12.20", "15.00"],
          ["10", "1.2195", "1.50", "12.20", "15.00"]
        ],
        costs: [["12.20", "15.00", null]],
        totals: ["48.80", "60.00"]
      });
      await api.close();
    });

    test("a change keeps, replaces or clears the gross price", async () => {
      const { scope, api, order } = await start("gross-edit", connect);
      const orderId = await order();
      const itemId = await api.addItem(orderId, { partId: scope.partId, quantity: "3", unitGrossPrice: "1.2345", lineGrossTotal: "3.70" });
      const item = async () => figures(await api.read(orderId)).items[0];
      assert.deepEqual(await item(), ["3", "1.0037", "1.2345", "3.01", "3.70"]);

      await api.updateItem(orderId, itemId, { notes: "Reel" });
      assert.deepEqual(await item(), ["3", "1.0037", "1.2345", "3.01", "3.70"], "a note changes no price");
      await api.updateItem(orderId, itemId, { quantity: "10" });
      assert.deepEqual(await item(), ["10", "1.0037", "1.2345", "10.04", "12.35"], "another quantity keeps the unit price");
      await api.updateItem(orderId, itemId, { unitGrossPrice: "15", unitPrice: null, quantity: "2" });
      assert.deepEqual(await item(), ["2", "12.1951", "15.00", "24.39", "30.00"], "null is no amount");
      await api.updateItem(orderId, itemId, { lineGrossTotal: "15.00" });
      assert.deepEqual(await item(), ["2", "6.0976", "7.50", "12.20", "15.00"]);
      await api.updateOrder(orderId, { taxRate: "8" });
      assert.deepEqual(await item(), ["2", "6.9444", "7.50", "13.89", "15.00"], "a corrected tax rate keeps the gross (#746)");
      await api.updateItem(orderId, itemId, { unitPrice: "1.00" });
      assert.deepEqual(await item(), ["2", "1", null, "2.00", "2.16"], "a net price is taken as net");
      await api.updateItem(orderId, itemId, { unitGrossPrice: "2.00" });
      await api.updateItem(orderId, itemId, { unitGrossPrice: null });
      assert.deepEqual(await item(), ["2", null, null, null, null], "null clears the price");

      const costId = await api.addCost(orderId, { label: "Shipping", amount: "10" });
      const cost = async () => figures(await api.read(orderId)).costs[0];
      await api.updateCost(orderId, costId, { grossAmount: "15.01" });
      assert.deepEqual(await cost(), ["13.90", "15.01", null]);
      await api.updateCost(orderId, costId, { label: "Courier" });
      assert.deepEqual(await cost(), ["13.90", "15.01", null]);
      await api.updateOrder(orderId, { taxRate: "23" });
      assert.deepEqual(await cost(), ["12.20", "15.01", null]);
      await api.close();
    });

    test("what cannot be taken is refused and changes nothing", async () => {
      const { scope, api, order } = await start("gross-refused", connect);
      const { partId } = scope;
      const [gross, net] = [await order(), await order("net")];
      const prepared = [];
      for (const [orderId, price] of [[gross, { unitGrossPrice: "2.00" }], [net, { unitPrice: "2.00" }]] as const) {
        const itemId = await api.addItem(orderId, { partId, quantity: "5", ...price });
        const costId = await api.addCost(orderId, { label: "Shipping", amount: "4" });
        prepared.push({ orderId, itemId, costId, before: await api.read(orderId) });
      }

      const onNet = "invalid-gross-amount-on-net-order";
      const both = "invalid-net-and-gross-amounts";
      const cases: Array<[orderId: string, item: Args, code: string]> = [
        [net, { unitGrossPrice: "1" }, onNet],
        [net, { lineGrossTotal: "1" }, onNet],
        [gross, { unitGrossPrice: "1", unitPrice: "1" }, both],
        [gross, { unitGrossPrice: "1", lineNetTotal: "5" }, both],
        [gross, { lineGrossTotal: "5", unitPrice: "0" }, both],
        [gross, { unitGrossPrice: "1.00", lineGrossTotal: "50.00" }, "invalid-unit-price-line-total"]
      ];
      for (const [orderId, args, code] of cases) {
        const { itemId } = prepared.find((entry) => entry.orderId === orderId)!;
        await assert.rejects(api.addItem(orderId, { partId, quantity: "5", ...args }), { message: code });
        await assert.rejects(api.updateItem(orderId, itemId, { quantity: "5", ...args }), { message: code });
      }
      for (const { orderId, costId } of prepared) {
        const isNet = orderId === net;
        const refused: Array<[Args, string]> = [
          [isNet ? { grossAmount: "1" } : { grossAmount: "1", amount: "1" }, isNet ? onNet : both]
        ];
        for (const [args, code] of refused) {
          await assert.rejects(api.addCost(orderId, { label: "Fee", ...args }), { message: code });
          await assert.rejects(api.updateCost(orderId, costId, args), { message: code });
        }
        await assert.rejects(api.addCost(orderId, { label: "Fee" }), { message: "invalid-additional-cost-amount" });
      }
      for (const { orderId, before } of prepared) assert.deepEqual(await api.read(orderId), before);
      await api.close();
    });
  });
}

describe("the same gross order in the app and through MCP (#794)", () => {
  const day = new Date().toISOString().slice(0, 10);

  async function bothOrders(scope: Scope, api: Api, order: (mode: "gross", currency: string) => Promise<string>, currency: string) {
    const { workspaceId, partId, twinId } = scope;
    const [typed, sent] = [await order("gross", currency), await order("gross", currency)];
    // One part for each order, so that the average of each shows its own receipt.
    for (const [quantity, unitGrossPrice, lineGrossTotal] of [["3", "5.00", "15.00"], ["7", "0.1999", "1.40"]]) {
      await addOrderItem({ workspaceId, orderId: typed, partId, quantity: quantity!, unitGrossPrice, lineGrossTotal });
      await api.addItem(sent, { partId: twinId, quantity, unitGrossPrice, lineGrossTotal });
    }
    // In the order's currency, and in another one (#714).
    for (const cost of [{ label: "Shipping", grossAmount: "15.00" }, { label: "Customs", grossAmount: "9.99", currency: "USD" }]) {
      await addAdditionalCost({ workspaceId, orderId: typed, ...cost });
      await api.addCost(sent, cost);
    }
    return [typed, sent] as const;
  }

  for (const currency of ["PLN", "EUR"]) {
    test(`has the same figures and receives at the same cost, in ${currency}`, async () => {
      const { scope, api, order } = await start("gross-same", mcpApi);
      const { workspaceId, userId } = scope;
      for (const [from, rate] of [["EUR", "4.2512"], ["USD", "3.6111"]] as const) {
        await saveManualExchangeRate({ workspaceId, userId, from, to: "PLN", day, rate });
      }
      const orders = await bothOrders(scope, api, order, currency);
      const [typed, sent] = [await api.read(orders[0]), await api.read(orders[1])];
      assert.deepEqual(figures(sent), figures(typed));
      assert.equal(typed.additionalCosts[1]!.entered !== null, true);

      for (const [orderId, detail] of [[orders[0], typed], [orders[1], sent]] as const) {
        await markOrdered({ workspaceId, orderId });
        await receiveItems({
          workspaceId,
          orderId,
          createdByUserId: userId,
          items: detail.items.map((item) => ({ itemId: item.id, quantity: item.quantity, locationId: scope.a }))
        });
      }
      // And a cost that comes after the receipt.
      await addAdditionalCost({ workspaceId, orderId: orders[0], label: "Late", grossAmount: "3.33" });
      await api.addCost(orders[1], { label: "Late", grossAmount: "3.33" });
      assert.deepEqual(figures(await api.read(orders[1])), figures(await api.read(orders[0])));

      const booked = async (partId: string) => {
        const { avgNetCostPrimary, avgGrossCostPrimary } = await prisma.part.findUniqueOrThrow({ where: { id: partId } });
        const entries = await prisma.inventoryEntry.findMany({
          where: { partId },
          orderBy: { quantity: "asc" },
          select: { quantity: true, unitCost: true, unitCostPrimary: true, unitGrossCostPrimary: true }
        });
        return JSON.parse(JSON.stringify({ avgNetCostPrimary, avgGrossCostPrimary, entries })) as unknown;
      };
      assert.deepEqual(await booked(scope.twinId), await booked(scope.partId));
      await api.close();
    });
  }
});

test("every gross amount from 0.01 to 100.00 stays what it was (#794)", () => {
  for (const rate of ["23", "8", "5", "19", "7.7"].map((value) => new Prisma.Decimal(value))) {
    for (let cents = 1; cents <= 10_000; cents += 1) {
      const amount = new Prisma.Decimal(cents).div(100);
      const line = lineFigures({ basis: "gross", unit: amount, lineTotal: null }, new Prisma.Decimal(1), rate, null);
      const cost = amountFigures("gross", amount, rate, null);
      if (
        !line.lineGrossValue!.equals(amount) ||
        !cost.gross.equals(amount) ||
        // What an answer gives as the gross unit price: the one given, not one worked out.
        !typedGrossUnitPrice(line, rate)?.equals(amount)
      ) {
        assert.fail(`${amount.toFixed(2)} at ${rate.toString()} %`);
      }
    }
  }
});
