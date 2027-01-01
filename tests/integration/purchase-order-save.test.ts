// Must come first: it installs the query-counting client the app's Prisma module then uses.
import { countQueries, queryCountingPrisma } from "./queryCounter";
// Before anything that imports `next/headers`.
import "./isolation/nextRuntime";
import "./middayClock";

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, test } from "node:test";

import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import {
  addCost,
  addItem,
  fillDefaults,
  fillSupplierDefaults,
  newOrderForm,
  orderFormTotals,
  readOrderForm,
  setCostField,
  setItemField,
  setOrderField,
  setOrderSupplier,
  type OrderForm
} from "../../src/lib/purchaseOrderForm";
import { readInlineEdit, type InlinePlace } from "../../src/lib/purchaseOrderInline";
import { placeRefusals } from "../../src/lib/recordEdit";
import {
  getNextOrderNumberForWorkspace,
  savePurchaseOrderForWorkspace,
  searchSupplierOrganizationsForWorkspace
} from "../../src/server/purchase-orders/purchaseOrderActions";
import {
  addAdditionalCost,
  addOrderItem,
  cancelOrder,
  createPurchaseOrder,
  deleteAdditionalCost,
  getPurchaseOrderDetail,
  markOrdered,
  receiveItems,
  removeOrderItem,
  updateAdditionalCost,
  updateOrderItem,
  updatePurchaseOrder,
  type PurchaseOrderDetail
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  savePurchaseOrder,
  type OrderSaveRefusal,
  type SavePurchaseOrderInput
} from "../../src/server/purchase-orders/purchaseOrderSave";
import { SaveRefusedError } from "../../src/server/recordSave";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";
import { signInAsOwner } from "./signedInOwner";
import { uniqueCurrency } from "./currencyCodes";

/**
 * Saving everything changed on an order at once (#804): what the single calls give one after the other, or
 * nothing at all, with every refused place named and nothing of somebody else's taken back. The rate
 * service never answers here; the only rates are those a test saves.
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
after(() => queryCountingPrisma.$disconnect());

const TODAY = calendarDay(new Date());

async function setup(partCount = 5) {
  const { workspace, owner } = await createApiTestWorkspace("po-save");
  const workspaceId = workspace.id;
  const suffix = uniqueSuffix();
  await prisma.workspace.update({ where: { id: workspaceId }, data: { primaryCurrency: "PLN" } });
  const named = (name: string) => ({ workspaceId, name: `${name} ${suffix}`, normalizedName: `${name}-${suffix}` });
  const unit = await prisma.unit.create({ data: { ...named("pcs"), symbol: "pcs", allowsFraction: false } });
  const maker = await prisma.organization.create({ data: named("maker") });
  const supplier = await prisma.organization.create({ data: named("supplier") });
  const otherSupplier = await prisma.organization.create({ data: named("other") });
  const location = await prisma.storageLocation.create({ data: { ...named("bin"), isAssignable: true } });
  await prisma.part.createMany({
    data: Array.from({ length: partCount }, (_, index) => ({
      workspaceId,
      unitId: unit.id,
      manufacturerId: maker.id,
      catalogNumber: `SAVE-${String(index).padStart(4, "0")}-${suffix}`
    }))
  });
  const parts = await prisma.part.findMany({ where: { workspaceId }, orderBy: { catalogNumber: "asc" }, select: { id: true } });
  const [currency, costCurrency] = [await uniqueCurrency(), await uniqueCurrency()];
  const saveRate = (from: string, day: string, rate: string) =>
    saveManualExchangeRate({ workspaceId, userId: owner.id, from, to: "PLN", day, rate });
  return {
    workspace,
    workspaceId,
    userId: owner.id,
    supplierId: supplier.id,
    otherSupplierId: otherSupplier.id,
    locationId: location.id,
    parts: parts.map((part) => part.id),
    currency,
    costCurrency,
    saveRate
  };
}

type Fixture = Awaited<ReturnType<typeof setup>>;
type Mode = "net" | "gross";

async function read(f: Fixture, orderId: string): Promise<PurchaseOrderDetail> {
  const detail = await getPurchaseOrderDetail(f.workspaceId, orderId);
  assert.ok(detail);
  return detail;
}

const without = (row: object, ...keys: string[]) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));

/** An order as a person sees it, without what no two orders share. */
async function shown(f: Fixture, orderId: string) {
  const detail = await read(f, orderId);
  const row = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId }, select: { rateDay: true } });
  return {
    ...without(detail, "id", "orderNumber", "createdAt", "updatedAt"),
    rateDay: row.rateDay,
    items: detail.items.map((item) => without(item, "id", "partCurrentStock")),
    additionalCosts: detail.additionalCosts.map((cost) => without(cost, "id"))
  };
}

async function quantities(f: Fixture) {
  const parts = await prisma.part.findMany({
    where: { workspaceId: f.workspaceId },
    orderBy: { catalogNumber: "asc" },
    select: { plannedQty: true, onOrderQty: true }
  });
  return parts.map((part) => `${part.plannedQty}/${part.onOrderQty}`);
}

const save = (f: Fixture, input: Omit<SavePurchaseOrderInput, "workspaceId" | "userId">) =>
  savePurchaseOrder({ workspaceId: f.workspaceId, userId: f.userId, ...input });

async function refusals(run: Promise<unknown>): Promise<OrderSaveRefusal[]> {
  try {
    await run;
  } catch (error) {
    assert.ok(error instanceof SaveRefusedError, String(error));
    return error.refusals;
  }
  throw new assert.AssertionError({ message: "the save was not refused" });
}

const price = (mode: Mode, unit: string | null, total?: string) =>
  mode === "gross" ? { unitGrossPrice: unit, lineGrossTotal: total } : { unitPrice: unit, lineNetTotal: total };
const amount = (mode: Mode, value: string) => (mode === "gross" ? { grossAmount: value } : { amount: value });

/** Three items and two costs, the last of each priced on its own terms. */
async function fill(f: Fixture, orderId: string, mode: Mode, costCurrency: string | null) {
  const ref = { workspaceId: f.workspaceId, orderId };
  await addOrderItem({ ...ref, partId: f.parts[0], quantity: "10", ...price(mode, "1.2345", "12.35"), notes: "first" });
  await addOrderItem({ ...ref, partId: f.parts[1], quantity: "4", ...price(mode, "2.50"), taxRate: "8" });
  await addOrderItem({ ...ref, partId: f.parts[2], quantity: "7" });
  await addOrderItem({ ...ref, partId: f.parts[0], quantity: "3", ...price(mode, "0.3333", "1") });
  await addOrderItem({ ...ref, description: "Shipping box", quantity: "1", ...price(mode, "5") });
  await addAdditionalCost({ ...ref, label: "Shipping", ...amount(mode, "9.99") });
  await addAdditionalCost({ ...ref, label: "Customs", ...amount(mode, "20"), currency: costCurrency, taxRate: "0" });
  await addAdditionalCost({ ...ref, label: "Fee", ...amount(mode, "3.33") });
}

type Case = { mode: Mode; foreign: boolean; status: "DRAFT" | "ORDERED"; header: "text" | "tax" | "day" | "none" };

const CASES: Case[] = (["net", "gross"] as const).flatMap((mode) =>
  [false, true].flatMap((foreign) => [
    { mode, foreign, status: "DRAFT" as const, header: "tax" as const },
    { mode, foreign, status: "DRAFT" as const, header: "none" as const },
    { mode, foreign, status: "ORDERED" as const, header: "text" as const },
    { mode, foreign, status: "ORDERED" as const, header: "tax" as const },
    { mode, foreign, status: "ORDERED" as const, header: "day" as const }
  ])
);

const EARLIER = new Date("2024-03-05T10:15:00.000Z");

describe("saving a whole purchase order (#804)", () => {
  test("gives what the single calls give one after the other", async () => {
    const compare = async ({ mode, foreign, status, header }: Case) => {
      const name = `${mode}, ${foreign ? "foreign" : "primary"} currency, ${status}, header: ${header}`;
      const [single, whole] = [await setup(), await setup()];
      const orderIds: string[] = [];
      for (const f of [single, whole]) {
        await f.saveRate(f.currency, TODAY, "4.2137");
        await f.saveRate(f.currency, "2024-03-05", "3.9871");
        await f.saveRate(f.costCurrency, TODAY, "1.1113");
        const order = await createPurchaseOrder({
          workspaceId: f.workspaceId,
          supplierId: f.supplierId,
          currency: foreign ? f.currency : "PLN",
          taxRate: "23",
          priceEntryMode: mode
        });
        await fill(f, order.id, mode, f.costCurrency);
        if (status === "ORDERED") await markOrdered({ workspaceId: f.workspaceId, orderId: order.id });
        orderIds.push(order.id);
      }
      const set = {
        text: { notes: "typed", supplierOrderNumber: "S-1", platform: "Allegro" },
        tax: { taxRate: "8", notes: "typed" },
        day: { orderedAt: EARLIER, taxRate: "5" },
        none: undefined
      }[header];

      // One after the other.
      const ref = { workspaceId: single.workspaceId, orderId: orderIds[0]! };
      const before = await read(single, ref.orderId);
      if (set) await updatePurchaseOrder({ ...ref, ...set });
      await removeOrderItem({ ...ref, itemId: before.items[3]!.id });
      await updateOrderItem({ ...ref, itemId: before.items[0]!.id, quantity: "12", keepPrice: "line", notes: "first" });
      await updateOrderItem({ ...ref, itemId: before.items[1]!.id, quantity: "4", ...price(mode, "2.4", "9.6"), taxRate: null });
      await updateOrderItem({ ...ref, itemId: before.items[2]!.id, quantity: "8", ...price(mode, "0.07"), notes: "now priced", supplierSku: "SKU" });
      await addOrderItem({ ...ref, partId: single.parts[3], quantity: "3", ...price(mode, "3.3333", "10"), currency: before.currency });
      await addOrderItem({ ...ref, partId: single.parts[0], quantity: "2", currency: before.currency });
      await addOrderItem({ ...ref, description: "Labels", quantity: "1", ...price(mode, "1.5"), taxRate: "0", currency: before.currency });
      await deleteAdditionalCost({ ...ref, costId: before.additionalCosts[2]!.id });
      await updateAdditionalCost({ ...ref, costId: before.additionalCosts[0]!.id, label: "Courier", ...amount(mode, "12.34") });
      await updateAdditionalCost({ ...ref, costId: before.additionalCosts[1]!.id, label: "Customs", keepAmount: true, taxRate: "23" });
      await addAdditionalCost({ ...ref, label: "Handling", ...amount(mode, "1.11") });
      await addAdditionalCost({ ...ref, label: "Insurance", ...amount(mode, "2.22"), currency: single.costCurrency });

      // At once.
      const orderId = orderIds[1]!;
      const seen = await read(whole, orderId);
      const [first, second, third, fourth] = seen.items as [never, never, never, never] & typeof seen.items;
      const [shipping, customs, fee] = seen.additionalCosts as [never, never, never] & typeof seen.additionalCosts;
      await save(whole, {
        order: { id: orderId, change: set && { seen, set } },
        items: {
          added: [
            { partId: whole.parts[3], quantity: "3", ...price(mode, "3.3333", "10") },
            { partId: whole.parts[0], quantity: "2" },
            { description: "Labels", quantity: "1", ...price(mode, "1.5"), taxRate: "0" }
          ],
          changed: [
            { id: seen.items[0]!.id, seen: first, set: { quantity: "12" } },
            { id: seen.items[1]!.id, seen: second, set: { ...price(mode, "2.4", "9.6"), taxRate: null } },
            { id: seen.items[2]!.id, seen: third, set: { quantity: "8", ...price(mode, "0.07"), notes: "now priced", supplierSku: "SKU" } }
          ],
          removed: [{ id: seen.items[3]!.id, seen: fourth }]
        },
        costs: {
          added: [
            { label: "Handling", ...amount(mode, "1.11") },
            { label: "Insurance", ...amount(mode, "2.22"), currency: whole.costCurrency }
          ],
          changed: [
            { id: seen.additionalCosts[0]!.id, seen: shipping, set: { label: "Courier", ...amount(mode, "12.34") } },
            { id: seen.additionalCosts[1]!.id, seen: customs, set: { taxRate: "23" } }
          ],
          removed: [{ id: seen.additionalCosts[2]!.id, seen: fee }]
        }
      });

      // The two workspaces have names of their own for the same things.
      const alike = (f: Fixture, value: unknown) => {
        const names = new Map([
          [f.currency, "FOREIGN"],
          [f.costCurrency, "COST"],
          [f.supplierId, "supplier"],
          ...f.parts.map((part, index) => [part, `part ${index}`] as const)
        ] as Array<[string, string]>);
        return JSON.parse(JSON.stringify(value), (key, field) =>
          ["supplierName", "manufacturerName", "partCatalogNumber"].includes(key) || (key === "orderedAt" && header !== "day")
            ? null
            : (names.get(field) ?? field)
        );
      };
      assert.deepEqual(alike(whole, await shown(whole, orderId)), alike(single, await shown(single, ref.orderId)), name);
      assert.deepEqual(await quantities(whole), await quantities(single), name);
    };
    // Each case has workspaces of its own; a few at a time, for the connections.
    for (let from = 0; from < CASES.length; from += 5) await Promise.all(CASES.slice(from, from + 5).map(compare));
  });

  test("creates an order with its items and costs, or not at all", async () => {
    const f = await setup();
    await prisma.organization.update({
      where: { id: f.supplierId },
      data: { currency: f.currency, defaultTaxRate: "23", defaultPriceEntryMode: "gross", defaultPlatform: "Allegro" }
    });
    const items = { added: [{ partId: f.parts[0], quantity: "2", unitGrossPrice: "1.23" }] };
    const costs = { added: [{ label: "Shipping", grossAmount: "12.30" }] };

    // Without a rate for today: a draft does without its figures in the primary currency (#787).
    const { orderId } = await save(f, { order: { create: { supplierId: f.supplierId, supplierOrderNumber: "S-9" } }, items, costs });
    const order = await read(f, orderId);
    assert.deepEqual(
      [order.status, order.currency, order.taxRate, order.priceEntryMode, order.platform, order.supplierOrderNumber],
      ["DRAFT", f.currency, "23", "gross", "Allegro", "S-9"]
    );
    assert.match(order.orderNumber ?? "", /^PO-\d{4}-\d{3}$/);
    assert.deepEqual([order.totalNetValue, order.totalGrossValue, order.totalNetValuePrimary], ["12.00", "14.76", null]);
    assert.equal((await quantities(f))[0], "2/0");

    const refused = await refusals(
      save(f, {
        order: { create: { supplierId: f.supplierId } },
        items: { added: [...items.added, { partId: f.parts[1], quantity: "0" }] },
        costs
      })
    );
    assert.deepEqual(refused, [{ on: "item", list: "added", index: 1, fields: ["quantity"], code: "invalid-quantity" }]);
    assert.deepEqual(
      await refusals(save(f, { order: { create: { supplierId: f.supplierId, orderNumber: order.orderNumber } }, items })),
      [{ on: "order", fields: ["orderNumber"], code: "duplicate-order-number" }]
    );
    assert.deepEqual(await refusals(save(f, { order: { create: { supplierId: "nobody" } }, items })), [
      { on: "order", fields: ["supplierId"], code: "supplier-not-found" }
    ]);
    assert.equal(await prisma.purchaseOrder.count({ where: { workspaceId: f.workspaceId } }), 1);
    assert.equal((await quantities(f))[0], "2/0");

    // Two at the same moment take two numbers.
    const both = await Promise.all([1, 2].map(() => save(f, { order: { create: { supplierId: f.supplierId } }, items })));
    const numbers = await Promise.all(both.map(async (one) => (await read(f, one.orderId)).orderNumber));
    assert.equal(new Set(numbers).size, 2);
  });

  test("the dialog's new order: a refused save creates nothing and keeps everything typed (#806)", async () => {
    const f = await setup();
    await prisma.organization.update({
      where: { id: f.supplierId },
      data: { currency: "PLN", defaultPriceEntryMode: "gross", defaultTaxRate: "23", defaultPlatform: "Allegro", roles: { create: { role: "supplier" } } }
    });
    const cookie = await signInAsOwner(f.workspaceId);
    const act = (form: OrderForm) => {
      const { input, places, problems } = readOrderForm(form);
      assert.deepEqual(problems, []);
      return runInRequest(cookie, async () => ({
        result: await savePurchaseOrderForWorkspace({ workspaceSlug: f.workspace.slug, ...input }),
        places
      }));
    };
    const { supplier, suggested } = await runInRequest(cookie, async () => {
      const found = await searchSupplierOrganizationsForWorkspace({ workspaceSlug: f.workspace.slug });
      const number = await getNextOrderNumberForWorkspace({ workspaceSlug: f.workspace.slug });
      assert.ok(found.ok && number.ok);
      return { supplier: found.data.find(({ id }) => id === f.supplierId)!, suggested: number.data.orderNumber };
    });
    const part = { id: f.parts[0]!, catalogNumber: "A", manufacturerName: null, description: null };

    // The items come first, the supplier after them.
    const workspace = { primaryCurrency: "PLN", priceEntryMode: "net", taxRate: null } as const;
    const added = addItem(fillDefaults(newOrderForm(workspace), { orderNumber: suggested }), part, "0.5");
    const other = addItem(setItemField(added.form, added.key, "unitPrice", "6.15"), null);
    const charge = addCost(setItemField(other.form, other.key, "description", "Cable"));
    let form = setCostField(setCostField(charge.form, charge.key, "label", "Shipping"), charge.key, "amount", "12.30");
    form = fillSupplierDefaults(setOrderSupplier(form, supplier), supplier, workspace, false);
    form = setOrderField(form, "notes", "Typed by hand.");
    const typed = structuredClone(form);

    const refused = await act(form);
    assert.ok(!refused.result.ok);
    assert.deepEqual(placeRefusals(refused.result.refusals, refused.places), [
      { line: added.key, fields: ["quantity"], code: "fractional-quantity-not-allowed" }
    ]);
    assert.equal(await prisma.purchaseOrder.count({ where: { workspaceId: f.workspaceId } }), 0);
    assert.equal((await quantities(f))[0], "0/0");
    assert.deepEqual(form, typed);

    // The number it was shown is taken meanwhile: the order gets the next one.
    await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.otherSupplierId, orderNumber: suggested });
    const created = await act(setItemField(form, added.key, "quantity", "2"));
    assert.ok(created.result.ok, JSON.stringify(created.result));
    const order = await read(f, created.result.data.orderId);
    assert.deepEqual(
      [order.status, order.supplierId, order.currency, order.priceEntryMode, order.taxRate, order.platform, order.notes],
      ["DRAFT", f.supplierId, "PLN", "gross", "23", "Allegro", "Typed by hand."]
    );
    assert.match(order.orderNumber ?? "", /^PO-\d{4}-\d{3}$/);
    assert.notEqual(order.orderNumber, suggested);
    assert.deepEqual(
      order.items.map((item) => [item.partId, item.description, item.quantity, item.lineGrossValue]),
      [
        [f.parts[0], null, "2", "12.30"],
        [null, "Cable", "1", null]
      ]
    );
    assert.deepEqual(order.additionalCosts.map((cost) => [cost.label, cost.grossAmount]), [["Shipping", "12.30"]]);
    const figures = orderFormTotals(setItemField(form, added.key, "quantity", "2"));
    assert.deepEqual([order.totalNetValue, order.totalGrossValue], [figures.net, figures.gross]);
    assert.equal((await quantities(f))[0], "2/0");
  });

  test("a value edited in the preview changes what the single call changed, and nothing else (#807)", async () => {
    const f = await setup();
    for (const mode of ["net", "gross"] as const) {
      const make = async () => {
        const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: "PLN", taxRate: "23", priceEntryMode: mode });
        await fill(f, order.id, mode, null);
        return order.id;
      };
      const [inline, single] = [await make(), await make()];
      const edit = async (place: InlinePlace["field"], typed: string) => {
        const now = await read(f, inline);
        const isOrder = place === "platform" || place === "notes" || place === "supplierOrderNumber";
        const typedEdit = readInlineEdit(now, isOrder ? { item: null, field: place } : { item: now.items[0]!.id, field: place }, typed);
        assert.ok(typedEdit.kind === "save", `${place} ${typed}`);
        // No order date is edited there, the one field that the action takes in another form.
        await save(f, typedEdit.input as Parameters<typeof save>[1]);
      };
      const old = async (change: Partial<Parameters<typeof updateOrderItem>[0]>) => {
        const [first] = (await read(f, single)).items;
        await updateOrderItem({ workspaceId: f.workspaceId, orderId: single, itemId: first!.id, quantity: first!.quantity, currency: first!.currency, notes: first!.notes, keepPrice: "line", ...change });
      };
      const same = async () => assert.deepEqual(await shown(f, inline), await shown(f, single), mode);

      await edit("quantity", "12");
      await old({ quantity: "12" });
      await same();
      await edit("unitPrice", "2.3456");
      await old({ keepPrice: undefined, ...price(mode, "2.3456") });
      await same();
      await edit("lineTotal", "31.11");
      await old({ keepPrice: undefined, ...(mode === "gross" ? { lineGrossTotal: "31.11" } : { unitPrice: "2.5925000000", lineNetTotal: "31.11" }) });
      await same();
      await edit("supplierSku", "SKU-9");
      await old({ supplierSku: "SKU-9" });
      for (const place of ["platform", "notes", "supplierOrderNumber"] as const) await edit(place, `typed ${place}`);
      await updatePurchaseOrder({ workspaceId: f.workspaceId, orderId: single, platform: "typed platform", notes: "typed notes", supplierOrderNumber: "typed supplierOrderNumber" });
      await same();
    }
  });

  test("one bad item among many changes nothing, and every refused place is named", async () => {
    const f = await setup();
    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: "PLN" });
    await fill(f, order.id, "net", null);
    const seen = await read(f, order.id);
    const held = [await shown(f, order.id), await quantities(f)];
    const [first, second] = seen.items;
    const [shipping] = seen.additionalCosts;

    const refused = await refusals(
      save(f, {
        order: { id: order.id, change: { seen, set: { taxRate: "100", notes: "typed" } } },
        items: {
          added: [
            { partId: f.parts[3], quantity: "1", unitPrice: "1" },
            { partId: "no-part", quantity: "x", unitPrice: "-1", taxRate: "abc" },
            { quantity: "1", unitPrice: "2", lineNetTotal: "5" },
            { partId: f.parts[3], quantity: "0.5" },
            { partId: f.parts[3], quantity: "1", unitGrossPrice: "1" },
            { partId: f.parts[3], quantity: "2", unitPrice: "1", lineNetTotal: "5" }
          ],
          changed: [
            { id: first!.id, seen: first!, set: { quantity: "11" } },
            { id: second!.id, seen: second!, set: { quantity: "0", unitPrice: "1", lineNetTotal: "y" } },
            { id: "no-item", seen: first!, set: { quantity: "1" } }
          ]
        },
        costs: {
          added: [{ label: " ", amount: "0" }],
          changed: [{ id: shipping!.id, seen: shipping!, set: { amount: "" } }]
        }
      })
    );
    assert.deepEqual(refused, [
      { on: "order", fields: ["taxRate"], code: "invalid-tax-rate" },
      { on: "item", list: "changed", index: 2, fields: [], code: "purchase-order-item-not-found" },
      { on: "item", list: "changed", index: 1, fields: ["quantity"], code: "invalid-quantity" },
      { on: "item", list: "changed", index: 1, fields: ["lineTotal"], code: "invalid-line-total" },
      { on: "item", list: "added", index: 1, fields: ["partId"], code: "part-not-found" },
      { on: "item", list: "added", index: 1, fields: ["quantity"], code: "invalid-quantity" },
      { on: "item", list: "added", index: 1, fields: ["taxRate"], code: "invalid-tax-rate" },
      { on: "item", list: "added", index: 1, fields: ["unitPrice"], code: "invalid-unit-price" },
      { on: "item", list: "added", index: 2, fields: ["description"], code: "missing-required-fields" },
      { on: "item", list: "added", index: 2, fields: ["unitPrice", "lineTotal"], code: "invalid-unit-price-line-total" },
      { on: "item", list: "added", index: 3, fields: ["quantity"], code: "fractional-quantity-not-allowed" },
      { on: "item", list: "added", index: 4, fields: ["unitPrice", "lineTotal"], code: "invalid-gross-amount-on-net-order" },
      { on: "item", list: "added", index: 5, fields: ["unitPrice", "lineTotal"], code: "invalid-unit-price-line-total" },
      { on: "cost", list: "changed", index: 0, fields: ["amount"], code: "invalid-additional-cost-amount" },
      { on: "cost", list: "added", index: 0, fields: ["label"], code: "missing-required-fields" },
      { on: "cost", list: "added", index: 0, fields: ["amount"], code: "invalid-additional-cost-amount" }
    ]);

    // One that is refused only once everything is worked out: its prices do not agree with each other.
    const lateRefusal = await refusals(
      save(f, {
        order: { id: order.id, change: { seen, set: { notes: "typed" } } },
        items: {
          added: [{ partId: f.parts[3], quantity: "1", unitPrice: "1" }],
          changed: [{ id: second!.id, seen: second!, set: { unitPrice: "1", lineNetTotal: "100" } }]
        }
      })
    );
    assert.deepEqual(lateRefusal, [
      { on: "item", list: "changed", index: 0, fields: ["unitPrice", "lineTotal"], code: "invalid-unit-price-line-total" }
    ]);
    assert.deepEqual([await shown(f, order.id), await quantities(f)], held);
  });

  test("a missing exchange rate is named with its currency and day", async () => {
    const f = await setup();
    await f.saveRate(f.currency, TODAY, "4");
    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: f.currency });
    await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.parts[0], quantity: "1", unitPrice: "1" });
    await markOrdered({ workspaceId: f.workspaceId, orderId: order.id });
    const seen = await read(f, order.id);

    assert.deepEqual(
      await refusals(
        save(f, { order: { id: order.id }, costs: { added: [{ label: "Customs", amount: "1", currency: f.costCurrency }] } })
      ),
      [
        {
          on: "cost",
          list: "added", index: 0,
          fields: ["currency"],
          code: "exchange-rate-unavailable",
          details: { from: f.costCurrency, to: "PLN", date: TODAY }
        }
      ]
    );
    const [moved] = await refusals(
      save(f, { order: { id: order.id, change: { seen, set: { orderedAt: new Date("1999-01-04T12:00:00Z") } } } })
    );
    assert.deepEqual(moved, {
      on: "order",
      fields: ["orderedAt"],
      code: "exchange-rate-unavailable",
      details: { from: f.currency, to: "PLN", date: "1999-01-04" }
    });
  });

  test("a partly received order takes only what it takes from the single calls", async () => {
    const f = await setup();
    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: "PLN" });
    await fill(f, order.id, "net", null);
    const ref = { workspaceId: f.workspaceId, orderId: order.id };
    await markOrdered(ref);
    const { items } = await read(f, order.id);
    await receiveItems({
      ...ref,
      createdByUserId: f.userId,
      items: [{ itemId: items[0]!.id, quantity: "5", locationId: f.locationId }]
    });
    const seen = await read(f, order.id);
    const [first, second] = seen.items;
    const [shipping, customs] = seen.additionalCosts;

    const refused = await refusals(
      save(f, {
        order: { id: order.id, change: { seen, set: { supplierId: f.otherSupplierId, taxRate: "8", notes: "typed" } } },
        items: {
          added: [{ partId: f.parts[3], quantity: "1" }],
          changed: [{ id: first!.id, seen: first!, set: { notes: "typed" } }],
          removed: [{ id: second!.id, seen: second! }]
        },
        costs: {
          changed: [{ id: shipping!.id, seen: shipping!, set: { label: "typed" } }],
          removed: [{ id: customs!.id, seen: customs! }]
        }
      })
    );
    assert.deepEqual(refused, [
      { on: "order", fields: ["supplierId", "taxRate"], code: "order-locked-after-receipt" },
      { on: "item", list: "removed", index: 0, fields: [], code: "order-locked-after-receipt" },
      { on: "item", list: "changed", index: 0, fields: [], code: "order-locked-after-receipt" },
      { on: "item", list: "added", index: 0, fields: [], code: "order-locked-after-receipt" },
      { on: "cost", list: "removed", index: 0, fields: [], code: "additional-costs-locked-after-receive" },
      { on: "cost", list: "changed", index: 0, fields: [], code: "additional-costs-locked-after-receive" }
    ]);
    const { items: untouched } = await read(f, order.id);
    assert.deepEqual(untouched, seen.items);

    // The three open fields, and a cost that comes later: it raises the average of what is in stock (#714).
    const average = async () =>
      (await prisma.part.findUniqueOrThrow({ where: { id: f.parts[0] } })).avgNetCostPrimary?.toFixed(4);
    const averageBefore = await average();
    await save(f, {
      order: { id: order.id, change: { seen, set: { notes: "typed", platform: "eBay", supplierOrderNumber: "S-2" } } },
      costs: { added: [{ label: "Customs invoice", amount: "50" }] }
    });
    const saved = await read(f, order.id);
    assert.deepEqual([saved.notes, saved.platform, saved.supplierOrderNumber], ["typed", "eBay", "S-2"]);
    const late = saved.additionalCosts.at(-1)!;
    assert.ok(late.afterReceipt && Number(late.afterReceipt.inStock) > 0);
    const averageRaised = await average();
    assert.notEqual(averageRaised, averageBefore);

    // What the single call gives on top is the same: the averages match after a second equal cost each way.
    await save(f, { order: { id: order.id }, costs: { removed: [{ id: late.id, seen: late }] } });
    assert.equal(await average(), averageBefore);
    await addAdditionalCost({ ...ref, label: "Customs invoice", amount: "50" });
    assert.equal(await average(), averageRaised);
  });

  test("a finished order takes the texts only, a cancelled one nothing", async () => {
    const f = await setup();
    const placed = async () => {
      const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: "PLN" });
      const ref = { workspaceId: f.workspaceId, orderId: order.id };
      const item = await addOrderItem({ ...ref, partId: f.parts[0], quantity: "1", unitPrice: "1" });
      await markOrdered(ref);
      return { ref, itemId: item.id };
    };
    const received = await placed();
    await receiveItems({
      ...received.ref,
      createdByUserId: f.userId,
      items: [{ itemId: received.itemId, quantity: "1", locationId: f.locationId }]
    });
    let seen = await read(f, received.ref.orderId);
    await save(f, { order: { id: seen.id, change: { seen, set: { notes: "typed" } } } });
    seen = await read(f, seen.id);
    assert.equal(seen.notes, "typed");
    assert.deepEqual(
      await refusals(
        save(f, {
          order: { id: seen.id, change: { seen, set: { orderNumber: "X" } } },
          items: { removed: [{ id: received.itemId, seen: seen.items[0]! }] }
        })
      ),
      [
        { on: "order", fields: ["orderNumber"], code: "order-already-received" },
        { on: "item", list: "removed", index: 0, fields: [], code: "order-already-received" }
      ]
    );

    const cancelled = await placed();
    await cancelOrder(cancelled.ref);
    seen = await read(f, cancelled.ref.orderId);
    assert.deepEqual(await refusals(save(f, { order: { id: seen.id, change: { seen, set: { notes: "typed" } } } })), [
      { on: "order", fields: ["notes"], code: "order-cancelled" }
    ]);
  });

  test("what somebody else did since the order was read stays, or the save is refused", async () => {
    const f = await setup();
    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: "PLN", taxRate: "23" });
    await fill(f, order.id, "net", null);
    const ref = { workspaceId: f.workspaceId, orderId: order.id };
    const seen = await read(f, order.id);
    const [first, second, third] = seen.items;
    const [shipping, customs] = seen.additionalCosts;

    // Meanwhile, through other calls.
    await addOrderItem({ ...ref, partId: f.parts[4], quantity: "6", unitPrice: "1" });
    await addAdditionalCost({ ...ref, label: "Theirs", amount: "7" });
    await updatePurchaseOrder({ ...ref, notes: "theirs", taxRate: "8" });
    await updateOrderItem({ ...ref, itemId: first!.id, quantity: first!.quantity, keepPrice: "line", notes: "theirs" });
    await updateOrderItem({ ...ref, itemId: second!.id, quantity: "5", keepPrice: "line", taxRate: "8" });
    await updateAdditionalCost({ ...ref, costId: shipping!.id, label: "Shipping", amount: "10" });
    await removeOrderItem({ ...ref, itemId: third!.id });

    const theirs = await shown(f, order.id);
    assert.deepEqual(
      await refusals(
        save(f, {
          order: { id: order.id, change: { seen, set: { notes: "mine", platform: "mine" } } },
          items: {
            changed: [
              { id: second!.id, seen: second!, set: { unitPrice: "3", lineNetTotal: "12" } },
              { id: third!.id, seen: third!, set: { notes: "mine" } }
            ],
            removed: [{ id: first!.id, seen: first! }]
          },
          costs: { removed: [{ id: shipping!.id, seen: shipping! }] }
        })
      ),
      [
        { on: "order", fields: ["notes"], code: "changed-meanwhile" },
        { on: "item", list: "removed", index: 0, fields: ["notes"], code: "changed-meanwhile" },
        { on: "item", list: "changed", index: 1, fields: [], code: "purchase-order-item-not-found" },
        { on: "item", list: "changed", index: 0, fields: ["unitPrice", "quantity"], code: "changed-meanwhile" },
        { on: "cost", list: "removed", index: 0, fields: ["amount"], code: "changed-meanwhile" }
      ]
    );
    assert.deepEqual(await shown(f, order.id), theirs);

    // Other fields than theirs are written beside them. The order's new tax rate changed no typed price.
    await save(f, {
      order: { id: order.id, change: { seen, set: { platform: "mine" } } },
      items: {
        changed: [
          { id: first!.id, seen: first!, set: { unitPrice: "2" } },
          { id: second!.id, seen: second!, set: { supplierSku: "mine" } }
        ]
      },
      costs: { changed: [{ id: customs!.id, seen: customs!, set: { amount: "21" } }] }
    });
    const saved = await read(f, order.id);
    assert.deepEqual([saved.notes, saved.platform, saved.taxRate], ["theirs", "mine", "8"]);
    assert.deepEqual(
      saved.items.map((item) => [item.quantity, item.unitPrice, item.supplierSku, item.notes]),
      [
        ["10", "2", null, "theirs"],
        ["5", "2.5", "mine", null],
        ["3", "0.3333", null, null],
        ["1", "5", null, null],
        ["6", "1", null, null]
      ]
    );
    assert.deepEqual(
      saved.additionalCosts.map((cost) => [cost.label, cost.amount]),
      [["Shipping", "10.00"], ["Customs", "21.00"], ["Fee", "3.33"], ["Theirs", "7.00"]]
    );
  });

  test("two saves at the same moment lose nothing without a refusal", async () => {
    const f = await setup();
    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: "PLN" });
    await addOrderItem({ workspaceId: f.workspaceId, orderId: order.id, partId: f.parts[0], quantity: "1", unitPrice: "1" });
    for (let round = 0; round < 5; round++) {
      const seen = await read(f, order.id);
      const item = seen.items[0]!;
      const results = await Promise.allSettled(
        [1, 2, 3].map((mine) =>
          save(f, {
            order: { id: order.id },
            items: {
              changed: [{ id: item.id, seen: item, set: { quantity: String(10 * (round + 1) + mine) } }],
              added: [{ partId: f.parts[mine], quantity: "1", unitPrice: "1" }]
            }
          })
        )
      );
      const won = results.filter((result) => result.status === "fulfilled");
      assert.equal(won.length, 1);
      for (const result of results) {
        if (result.status === "rejected") assert.equal((result.reason as Error).message, "changed-meanwhile");
      }
      assert.equal((await read(f, order.id)).items.length, seen.items.length + 1);
    }
    // Each only adds: all of it is there, and the quantities count it.
    await Promise.all(
      [1, 2, 3].map(() => save(f, { order: { id: order.id }, items: { added: [{ partId: f.parts[4], quantity: "2" }] } }))
    );
    assert.equal((await quantities(f))[4], "6/0");
    const { items, totalNetValue } = await read(f, order.id);
    assert.equal(totalNetValue, items.reduce((sum, item) => sum + Number(item.lineNetValue ?? 0), 0).toFixed(2));
  });

  test("an item from a shopping list hands its quantity back, and an estimate stays one until it is checked", async () => {
    const f = await setup();
    const list = await prisma.shoppingList.create({
      data: {
        workspaceId: f.workspaceId,
        name: `List ${uniqueSuffix()}`,
        items: {
          create: [0, 1, 2].map((index) => ({ partId: f.parts[index]!, quantity: "4" }))
        }
      },
      select: { id: true, items: { select: { id: true, partId: true } } }
    });
    for (const index of [0, 1, 2]) await prisma.part.update({ where: { id: f.parts[index] }, data: { plannedQty: "4" } });
    const order = await createPurchaseOrder({ workspaceId: f.workspaceId, supplierId: f.supplierId, currency: "PLN" });
    const ref = { workspaceId: f.workspaceId, orderId: order.id };
    for (const index of [0, 1, 2]) {
      const source = list.items.find((item) => item.partId === f.parts[index])!;
      await addOrderItem({ ...ref, partId: f.parts[index], quantity: "6", unitPrice: "1.5", sourceShoppingListItemId: source.id });
    }
    await prisma.purchaseOrderItem.updateMany({ where: { purchaseOrderId: order.id }, data: { priceEstimated: true } });
    assert.deepEqual((await quantities(f)).slice(0, 3), ["6/0", "6/0", "6/0"]);

    const seen = await read(f, order.id);
    const [first, second, third] = seen.items;
    await save(f, {
      order: { id: order.id },
      items: {
        removed: [{ id: first!.id, seen: first! }],
        changed: [
          { id: second!.id, seen: second!, set: { quantity: "7" } },
          { id: third!.id, seen: third!, set: { priceChecked: true } }
        ]
      }
    });
    assert.deepEqual((await quantities(f)).slice(0, 3), ["4/0", "7/0", "6/0"]);
    const { items } = await read(f, order.id);
    assert.deepEqual(items.map((item) => [item.quantity, item.priceEstimated]), [["7", true], ["6", false]]);
  });

  test("the number of statements does not grow with the items", async () => {
    const count = async (size: number) => {
      const f = await setup(2 * size);
      const { orderId } = await save(f, {
        order: { create: { supplierId: f.supplierId, currency: "PLN", taxRate: "23" } },
        items: { added: f.parts.slice(0, size).map((partId, index) => ({ partId, quantity: String(index + 1), unitPrice: "0.1" })) },
        costs: { added: [{ label: "Shipping", amount: "5" }] }
      });
      await markOrdered({ workspaceId: f.workspaceId, orderId });
      const seen = await read(f, orderId);
      const third = Math.floor(size / 3);
      return countQueries(() =>
        save(f, {
          order: { id: orderId, change: { seen, set: { taxRate: "8", notes: "typed" } } },
          items: {
            removed: seen.items.slice(0, third).map((item) => ({ id: item.id, seen: item })),
            changed: seen.items.slice(third).map((item, index) => ({ id: item.id, seen: item, set: { quantity: String(index + 200) } })),
            added: f.parts.slice(size).map((partId) => ({ partId, quantity: "1", unitPrice: "2" }))
          },
          costs: { changed: seen.additionalCosts.map((cost) => ({ id: cost.id, seen: cost, set: { amount: "6" } })) }
        })
      );
    };
    const [few, many] = [await count(6), await count(100)];
    console.log(`save: ${few.queries} statements for 6 items, ${many.queries} for 100`);
    assert.equal(many.queries, few.queries);
    assert.equal(many.roundTrips, few.roundTrips);
  });

  test("the app's action saves, creates and passes every refused place on", async () => {
    const f = await setup();
    const cookie = await signInAsOwner(f.workspaceId);
    const act = (input: Omit<Parameters<typeof savePurchaseOrderForWorkspace>[0], "workspaceSlug">) =>
      runInRequest(cookie, () => savePurchaseOrderForWorkspace({ workspaceSlug: f.workspace.slug, ...input }));

    const created = await act({
      order: { create: { supplierId: f.supplierId, currency: "PLN" } },
      items: { added: [{ partId: f.parts[0], quantity: "1", unitPrice: "1" }] }
    });
    assert.ok(created.ok, JSON.stringify(created));
    const { orderId } = created.data;
    await markOrdered({ workspaceId: f.workspaceId, orderId });
    const seen = await read(f, orderId);

    const saved = await act({
      order: { id: orderId, change: { seen, set: { orderedAt: EARLIER.toISOString() } } },
      timeZone: "Europe/Warsaw"
    });
    assert.ok(saved.ok, JSON.stringify(saved));
    assert.equal((await read(f, orderId)).orderedAt, EARLIER.toISOString());

    const refused = await act({
      order: { id: orderId, change: { seen, set: { orderedAt: null } } },
      items: { added: [{ quantity: "1" }] }
    });
    assert.ok(!refused.ok);
    assert.equal(refused.error, "order-date-required");
    assert.deepEqual(refused.refusals, [
      { on: "order", fields: ["orderedAt"], code: "order-date-required" },
      { on: "order", fields: ["orderedAt"], code: "changed-meanwhile" },
      { on: "item", list: "added", index: 0, fields: ["description"], code: "missing-required-fields" }
    ]);
    const unreadable = await act({ order: { id: orderId, change: { seen: await read(f, orderId), set: { orderedAt: "soon" } } } });
    assert.ok(!unreadable.ok && unreadable.error === "invalid-date");
    const elsewhere = await act({ order: { id: "no-order" } });
    assert.ok(!elsewhere.ok && elsewhere.error === "purchase-order-not-found");
  });
});
