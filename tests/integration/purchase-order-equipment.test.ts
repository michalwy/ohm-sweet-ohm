import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { addMonthsToDay } from "../../src/lib/equipment";
import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import {
  changeEquipmentState,
  createEquipment,
  deleteEquipment,
  getEquipmentWithHistory,
  listEquipment,
  updateEquipment
} from "../../src/server/equipment/equipment";
import { changeReceiptDate } from "../../src/server/purchase-orders/purchaseOrderReceiptDate";
import {
  addAdditionalCost,
  addOrderItem,
  addOrderItems,
  createPurchaseOrder,
  markOrdered,
  receiveItems,
  updateOrderItem,
  type ReceiveItemInput
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { savePurchaseOrder } from "../../src/server/purchase-orders/purchaseOrderSave";
import { returnItem } from "../../src/server/purchase-orders/purchaseOrderReturns";
import { POST as addItemRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/items/route";
import { POST as receiveRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/receive/route";
import { POST as returnRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/return/route";
import { GET as orderRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/route";
import { bearer, createTestToken } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { assertConsistent, detail, setup, stock, undo, undoSentBack, type Scope } from "./receiptFixtures";

/**
 * Equipment lines of purchase orders and the records they become (#895, ADR 0056). After every step of every
 * test the order and its records have to agree: `assertAgree`.
 */

type Ordered = { orderId: string; orderNumber: string; items: Record<string, string> };
type Line = { name: string; quantity: string; price?: string | null; partId?: string; isEquipment?: boolean; equipmentId?: string };

let orderCount = 0;

/** An ordered order; its items by the name they were given. */
async function buy(scope: Scope, lines: Line[], options: { currency?: string; taxRate?: string; shipping?: string } = {}) {
  const ref = { workspaceId: scope.workspaceId };
  const { currency = "EUR", taxRate = "23", shipping } = options;
  const orderNumber = `PO-${++orderCount}`;
  const { id: orderId } = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency, taxRate, orderNumber });
  const items: Record<string, string> = {};
  for (const { name, price, ...line } of lines) {
    const item = await addOrderItem({
      ...ref,
      orderId,
      ...line,
      description: line.partId ? undefined : name,
      unitPrice: price
    });
    items[name] = item.id;
  }
  if (shipping) await addAdditionalCost({ ...ref, orderId, label: "Shipping", amount: shipping });
  await markOrdered({ ...ref, orderId });
  return { orderId, orderNumber, items } satisfies Ordered;
}

const scope1 = { name: "Scope", quantity: "2", price: "100", isEquipment: true };
const probes = { name: "Probe", quantity: "10", price: "3", isEquipment: true };

type Received = Partial<Omit<ReceiveItemInput, "itemId">> & { quantity: string };

/** Receives by item name and answers the delivery's id. */
async function take(
  scope: Scope,
  order: Ordered,
  items: Record<string, Received>,
  options: Partial<Pick<Parameters<typeof receiveItems>[0], "receivedAt" | "once">> = {}
) {
  await receiveItems({
    workspaceId: scope.workspaceId,
    orderId: order.orderId,
    createdByUserId: scope.userId,
    items: Object.entries(items).map(([name, item]) => ({ itemId: order.items[name]!, locationId: scope.a, ...item })),
    ...options
  });
  await assertAgree(scope);
  return (await read(scope, order)).receipts.at(-1)!.id;
}

type SentBack = { equipmentId?: string; replacement?: boolean };

async function giveBack(scope: Scope, order: Ordered, name: string, quantity: string, options: SentBack = {}) {
  const { returnId } = await returnItem({
    workspaceId: scope.workspaceId,
    orderId: order.orderId,
    itemId: order.items[name]!,
    createdByUserId: scope.userId,
    quantity,
    ...options
  });
  await assertAgree(scope);
  return returnId;
}

const bought = (order: Ordered) => ({ orderId: order.orderId, itemId: "" });
const read = (scope: Scope, order: Ordered) => detail(scope, bought(order));
const undoDelivery = async (scope: Scope, order: Ordered, receiptId: string) => {
  await undo(scope, bought(order), receiptId);
  await assertAgree(scope);
};
const undoReturned = async (scope: Scope, order: Ordered, returnId: string) => {
  await undoSentBack(scope, bought(order), returnId);
  await assertAgree(scope);
};

const records = (scope: Scope) =>
  prisma.equipment.findMany({ where: { workspaceId: scope.workspaceId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

/** What the records are, in the order they were made. */
const shelf = async (scope: Scope) =>
  (await records(scope)).map(({ name, serialNumber, quantity, state }) => ({ name, serialNumber, quantity, state }));

const open = async (scope: Scope, id: string) => getEquipmentWithHistory({ workspaceId: scope.workspaceId, id });

/** Everything there is of the orders and records, as it is stored. */
async function everything(scope: Scope) {
  const where = { workspaceId: scope.workspaceId };
  const byId = { orderBy: { id: "asc" as const } };
  return JSON.parse(
    JSON.stringify({
      equipment: await prisma.equipment.findMany({ where, omit: { updatedAt: true }, ...byId }),
      pieces: await prisma.purchaseOrderEquipment.findMany({ where, ...byId }),
      items: await prisma.purchaseOrderItem.findMany({ where: { purchaseOrder: where }, omit: { updatedAt: true }, ...byId }),
      orders: await prisma.purchaseOrder.findMany({ where, omit: { updatedAt: true }, ...byId }),
      returns: await prisma.purchaseOrderReturn.findMany({ where: { ...where, undoneAt: null }, ...byId }),
      receipts: await prisma.purchaseOrderReceipt.findMany({ where: { ...where, undoneAt: null }, ...byId }),
      part: await stock(scope)
    })
  ) as unknown;
}

/** Refused with `code` and changes nothing. */
async function refuses(scope: Scope, code: string, run: () => Promise<unknown>, details?: Record<string, string>) {
  const before = await everything(scope);
  await assert.rejects(run(), (error: Error & { details?: object }) => {
    assert.equal(error.message, code);
    if (details) assert.deepEqual({ ...error.details }, details);
    return true;
  });
  assert.deepEqual(await everything(scope), before);
}

/**
 * The order's view and the records' agree: of each equipment item, the pieces that came and neither went back
 * nor were gone are the pieces in its records; and a record that orders alone filled, and nobody changed, holds
 * exactly its pieces. The stock's own counters agree too.
 */
async function assertAgree(scope: Scope) {
  const where = { workspaceId: scope.workspaceId };
  const equipment = await records(scope);
  const pieces = await prisma.purchaseOrderEquipment.findMany({ where });
  const returns = await prisma.purchaseOrderReturn.findMany({ where: { ...where, undoneAt: null, equipmentId: { not: null } } });
  const inRecord = (equipmentId: string, itemId?: string) =>
    pieces
      .filter((row) => row.equipmentId === equipmentId && (!itemId || row.purchaseOrderItemId === itemId))
      .reduce((sum, row) => sum + row.quantity, 0) -
    returns
      .filter((row) => row.equipmentId === equipmentId && (!itemId || row.purchaseOrderItemId === itemId))
      .reduce((sum, row) => sum + Number(row.quantity), 0);

  const items = await prisma.purchaseOrderItem.findMany({
    where: { purchaseOrder: where, isEquipment: true },
    include: { receiptLines: { where: { receipt: { undoneAt: null } } }, returns: { where: { undoneAt: null } } }
  });
  for (const item of items) {
    const gone = item.receiptLines.reduce((sum, line) => sum + Number(line.goneQuantity), 0);
    const back = item.returns.reduce((sum, row) => sum + Number(row.quantity), 0);
    assert.equal(
      equipment.reduce((sum, { id }) => sum + inRecord(id, item.id), 0),
      Number(item.receivedQuantity) - gone - back,
      `${item.description}: pieces in records`
    );
  }
  for (const record of equipment) {
    const own = pieces.filter(({ equipmentId }) => equipmentId === record.id);
    const byOrders = own.some(({ equipmentBefore }) => equipmentBefore === null);
    const changes = own.length - 1 + returns.filter(({ equipmentId }) => equipmentId === record.id).length;
    if (!byOrders || record.changeCount !== changes) continue;
    assert.equal(inRecord(record.id), record.state === "RETURNED" ? 0 : record.quantity, `${record.name}: its pieces`);
    assert.equal(record.locationId === null, record.state === "RETURNED", `${record.name}: its place`);
  }
  await assertConsistent(scope);
}

describe("receiving equipment (#895)", () => {
  test("two devices and ten accessories in two deliveries, beside a part and an Other item", async () => {
    const scope = await setup("equipment-receive");
    const from = "XTS";
    const day = calendarDay(new Date());
    await saveManualExchangeRate({ workspaceId: scope.workspaceId, userId: scope.userId, from, to: "EUR", day, rate: "0.25" });
    const lines = (kind: Partial<Line>, partId: string, [device, accessory]: string[] = []) => [
      { name: "Resistor", quantity: "100", price: "0.10", partId },
      { name: "Fee", quantity: "1", price: "5" },
      { ...scope1, isEquipment: undefined, ...kind, partId: device },
      { ...probes, isEquipment: undefined, ...kind, partId: accessory }
    ];
    const options = { currency: from, shipping: "24.5" };
    const order = await buy(scope, lines({ isEquipment: true }, scope.partId), options);
    // Oracles: the same order with the equipment as Other items, and as parts.
    const asOther = await buy(scope, lines({}, scope.twinId), options);
    const maker = await prisma.part.findUniqueOrThrow({ where: { id: scope.partId }, select: { manufacturerId: true } });
    const part = (name: string) =>
      prisma.part.create({
        data: { workspaceId: scope.workspaceId, unitId: scope.unitId, manufacturerId: maker.manufacturerId, catalogNumber: `${name}-${scope.partName}`, divisible: true }
      });
    const [device, accessory] = [await part("DEVICE"), await part("ACCESSORY")];

    const none = { locationId: null };
    await take(scope, order, {
      Resistor: { quantity: "60" },
      Fee: { quantity: "1", ...none },
      Scope: { quantity: "1", equipment: { serialNumbers: [" SN-1 "], warrantyMonths: 24 } },
      Probe: { quantity: "4", equipment: { records: "ONE" } }
    });
    await take(scope, asOther, {
      Resistor: { quantity: "60" },
      Fee: { quantity: "1", ...none },
      Scope: { quantity: "1", ...none },
      Probe: { quantity: "4", ...none }
    });
    const accessories = (await records(scope)).find(({ name }) => name === "Probe")!;
    await take(scope, order, {
      Resistor: { quantity: "40" },
      Scope: { quantity: "1", locationId: scope.b, equipment: { serialNumbers: ["SN-2"], warrantyEndsOn: "2030-01-31" } },
      Probe: { quantity: "6", ...none, equipment: { records: "EXISTING", equipmentId: accessories.id } }
    });
    await take(scope, asOther, {
      Resistor: { quantity: "40" },
      Scope: { quantity: "1", ...none },
      Probe: { quantity: "6", ...none }
    });

    assert.deepEqual(await shelf(scope), [
      { name: "Scope", serialNumber: "SN-1", quantity: 1, state: "WORKING" },
      { name: "Probe", serialNumber: null, quantity: 10, state: "WORKING" },
      { name: "Scope", serialNumber: "SN-2", quantity: 1, state: "WORKING" }
    ]);
    assert.deepEqual(await stock(scope), await stock(scope, scope.twinId), "the part as if the equipment were Other items");
    assert.equal((await read(scope, order)).status, "RECEIVED");
    assert.equal((await read(scope, order)).totalGrossValue, (await read(scope, asOther)).totalGrossValue);

    const asParts = await buy(scope, lines({}, scope.twinId, [device.id, accessory.id]), options);
    await take(scope, asParts, {
      Resistor: { quantity: "100" },
      Fee: { quantity: "1", ...none },
      Scope: { quantity: "2" },
      Probe: { quantity: "10" }
    });
    const costOf = async (id: string) => {
      const { avgNetCostPrimary, avgGrossCostPrimary } = await prisma.part.findUniqueOrThrow({ where: { id } });
      return [avgNetCostPrimary!.toNumber(), avgGrossCostPrimary!.toNumber()];
    };
    const [first, pack, second] = await records(scope);
    for (const [record, partId, locationId, warranty] of [
      [first!, device.id, scope.a, addMonthsToDay(day, 24)],
      [pack!, accessory.id, scope.a, null],
      [second!, device.id, scope.b, "2030-01-31"]
    ] as const) {
      const { equipment, orders } = await open(scope, record.id);
      assert.equal(equipment.locationId, locationId);
      assert.equal(equipment.warrantyEndsOn, warranty);
      const { purchase } = equipment;
      assert.ok(purchase);
      const near = (price: string | null, cost: number) =>
        assert.ok(Math.abs(Number(price) - cost) < 0.0002, `${record.name}: ${price} is ${cost}`);
      const [net, gross] = await costOf(partId);
      near(purchase.netPricePrimary, net!);
      near(purchase.grossPricePrimary, gross!);
      near(purchase.netPrice, net! / 0.25);
      near(purchase.grossPrice, gross! / 0.25);
      assert.deepEqual(
        [purchase.supplierId, purchase.purchasedOn, purchase.orderNumber, purchase.purchaseOrderId, purchase.currency],
        [scope.supplierId, day, order.orderNumber, order.orderId, from]
      );
      assert.equal(purchase.unmarkedPrice, null);
      assert.deepEqual(orders.map(({ quantity }) => quantity), record === pack ? [4, 6] : [1]);
    }
    // 245 of goods, 24.5 of shipping: a tenth on top.
    assert.equal((await open(scope, first!.id)).equipment.purchase!.netPrice, "110.00");
    // The shipping's gross amount is 30.14, in whole cents.
    assert.equal((await open(scope, first!.id)).equipment.purchase!.grossPrice, "135.302");

    const page = await listEquipment({ workspaceId: scope.workspaceId, sortBy: "name" });
    assert.deepEqual(page.items.map(({ purchase }) => purchase?.netPrice), ["3.30", "110.00", "110.00"]);
    assert.deepEqual(
      (await read(scope, order)).equipment.map(({ equipmentName, quantity, isNew }) => [equipmentName, quantity, isNew]),
      [["Scope (SN-1)", 1, true], ["Scope (SN-2)", 1, true], ["Probe", 4, true], ["Probe", 6, false]]
    );
  });

  test("more of an accessory that is there already: its own price stays, and its place", async () => {
    const scope = await setup("equipment-more");
    const own = await createEquipment({
      workspaceId: scope.workspaceId,
      userId: scope.userId,
      name: "Crocodile clip",
      quantity: 5,
      locationId: scope.b,
      purchase: { grossPrice: "1.23", currency: "EUR", taxRate: "23" }
    });
    const order = await buy(scope, [{ name: "", quantity: "10", price: "2", equipmentId: own.id }]);
    const [line] = (await read(scope, order)).items;
    assert.deepEqual([line!.description, line!.isEquipment, line!.equipmentName], ["Crocodile clip", true, "Crocodile clip"]);
    const delivery = await take(scope, order, { "": { quantity: "10", locationId: null } });
    const { equipment, orders, history } = await open(scope, own.id);
    assert.equal(equipment.quantity, 15);
    assert.equal(equipment.locationId, scope.b);
    assert.deepEqual([equipment.purchase!.netPrice, equipment.purchase!.grossPrice], ["1.00", "1.23"]);
    assert.equal(equipment.purchase!.purchaseOrderId, null);
    assert.deepEqual(orders.map(({ netPrice, grossPrice, quantity }) => [netPrice, grossPrice, quantity]), [["2.00", "2.46", 10]]);
    assert.deepEqual([history[0]!.fromQuantity, history[0]!.toQuantity], [5, 15]);
    await undoDelivery(scope, order, delivery);
    assert.equal((await open(scope, own.id)).equipment.quantity, 5);
    assert.deepEqual((await open(scope, own.id)).orders, []);
  });

  test("a cost added later is in the price, and a delivery's new day is the day of purchase", async () => {
    const scope = await setup("equipment-late-cost");
    const order = await buy(scope, [scope1]);
    const delivery = await take(scope, order, { Scope: { quantity: "2", equipment: { warrantyMonths: 12 } } });
    const [first] = await records(scope);
    const before = (await open(scope, first!.id)).equipment;
    assert.equal(before.purchase!.netPrice, "100.00");
    await addAdditionalCost({ workspaceId: scope.workspaceId, orderId: order.orderId, label: "Customs", amount: "10" });
    await prisma.purchaseOrder.update({ where: { id: order.orderId }, data: { orderedAt: new Date("2026-01-01T12:00:00Z") } });
    const receivedAt = new Date("2026-03-04T12:00:00Z");
    await changeReceiptDate({ workspaceId: scope.workspaceId, orderId: order.orderId, receiptId: delivery, receivedAt });
    const after = (await open(scope, first!.id)).equipment;
    assert.deepEqual([after.purchase!.netPrice, after.purchase!.grossPrice], ["105.00", "129.15"]);
    assert.equal(after.purchase!.purchasedOn, "2026-03-04");
    assert.equal(after.warrantyEndsOn, before.warrantyEndsOn, "what was written at receiving stays");
  });

  test("more than was ordered shares the price, and pieces that are gone make no record", async () => {
    const scope = await setup("equipment-over");
    const order = await buy(scope, [scope1, probes]);
    await take(scope, order, { Scope: { quantity: "4", goneQuantity: "1" }, Probe: { quantity: "10", goneQuantity: "10", locationId: null } });
    const made = await records(scope);
    assert.equal(made.length, 3);
    for (const { id } of made) assert.equal((await open(scope, id)).equipment.purchase!.netPrice, "50.00");
  });

  test("what cannot be received is refused, and leaves nothing", async () => {
    const scope = await setup("equipment-refused");
    const gone = await createEquipment({ workspaceId: scope.workspaceId, userId: scope.userId, name: "Gone" });
    const lent = await createEquipment({ workspaceId: scope.workspaceId, userId: scope.userId, name: "Lent" });
    const ref = { workspaceId: scope.workspaceId, userId: scope.userId };
    await changeEquipmentState({ ...ref, id: gone.id, state: "SOLD" });
    await changeEquipmentState({ ...ref, id: lent.id, state: "LENT", lentTo: "Ada" });
    const order = await buy(scope, [scope1, { ...probes, quantity: "60" }, { name: "Fee", quantity: "1" }]);
    const cases: Array<[string, string, Received]> = [
      ["item-not-equipment", "Fee", { quantity: "1", equipment: { records: "ONE" } }],
      ["fractional-quantity-not-allowed", "Scope", { quantity: "0.5" }],
      ["fractional-quantity-not-allowed", "Scope", { quantity: "2", goneQuantity: "0.5" }],
      ["too-many-equipment-records", "Probe", { quantity: "51" }],
      ["invalid-serial-numbers", "Scope", { quantity: "1", equipment: { serialNumbers: ["1", "2"] } }],
      ["invalid-serial-numbers", "Scope", { quantity: "2", equipment: { records: "ONE", serialNumbers: ["1", "2"] } }],
      ["invalid-warranty", "Scope", { quantity: "1", equipment: { warrantyMonths: 2, warrantyEndsOn: "2030-01-01" } }],
      ["equipment-record-required", "Scope", { quantity: "1", equipment: { records: "EXISTING" } }],
      ["invalid-equipment-records", "Scope", { quantity: "1", equipment: { records: "ONE", equipmentId: lent.id } }],
      ["equipment-not-found", "Scope", { quantity: "1", equipment: { equipmentId: "no-such-record" } }],
      ["equipment-is-gone", "Scope", { quantity: "1", equipment: { equipmentId: gone.id } }],
      ["equipment-not-working", "Scope", { quantity: "1", equipment: { equipmentId: lent.id } }]
    ];
    for (const [code, name, item] of cases) await refuses(scope, code, () => take(scope, order, { [name]: item }));
    await assert.rejects(take(scope, order, { Scope: { quantity: "1", locationId: null } }));
    assert.equal((await records(scope)).length, 2);
    const day = calendarDay(new Date());
    await saveManualExchangeRate({ ...ref, from: "XTS", to: "EUR", day, rate: "2" });
    const foreign = await buy(scope, [scope1], { currency: "XTS" });
    await prisma.workspaceExchangeRate.deleteMany({ where: { workspaceId: scope.workspaceId } });
    await refuses(scope, "exchange-rate-unavailable", () => take(scope, foreign, { Scope: { quantity: "1" } }));
  });

  test("a repeated request and two at the same moment make no record twice", async () => {
    const scope = await setup("equipment-twice");
    const order = await buy(scope, [scope1]);
    const once = { operation: "receive" as const, requestId: "one", request: { any: "thing" } };
    const receipt = { Scope: { quantity: "2" } };
    await Promise.all([1, 2, 3].map(() => take(scope, order, receipt, { once })));
    await take(scope, order, receipt, { once });
    assert.equal((await records(scope)).length, 2);

    const other = await buy(scope, [scope1]);
    const results = await Promise.allSettled([take(scope, other, receipt), take(scope, other, receipt)]);
    assert.deepEqual(results.map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
    assert.equal((await records(scope)).length, 4);
    await assertAgree(scope);
  });

  test("deliveries of two orders to one record at the same moment are both in it", async () => {
    const scope = await setup("equipment-two-orders");
    const clip = await createEquipment({ workspaceId: scope.workspaceId, userId: scope.userId, name: "Clip", locationId: scope.a });
    const line = { name: "Clip", quantity: "3", price: "1", equipmentId: clip.id };
    const orders = [await buy(scope, [line]), await buy(scope, [line]), await buy(scope, [line])];
    await Promise.all(orders.map((order) => take(scope, order, { Clip: { quantity: "3", locationId: null } })));
    assert.equal((await open(scope, clip.id)).equipment.quantity, 10);
  });
});

describe("undoing a delivery of equipment (#895)", () => {
  test("its records go, what it added is taken off, and the order is as before", async () => {
    const scope = await setup("equipment-undo");
    const order = await buy(scope, [{ name: "R", quantity: "5", price: "1", partId: scope.partId }, scope1, probes]);
    const start = await everything(scope);
    const first = await take(scope, order, {
      R: { quantity: "5" },
      Scope: { quantity: "2" },
      Probe: { quantity: "4", equipment: { records: "ONE" } }
    });
    const pack = (await records(scope)).find(({ name }) => name === "Probe")!;
    const middle = await everything(scope);
    const second = await take(scope, order, { Probe: { quantity: "6", equipment: { equipmentId: pack.id } } });
    await refuses(scope, "receipt-followed-by-receipt", () => undoDelivery(scope, order, first));
    await undoDelivery(scope, order, second);
    assert.deepEqual(await everything(scope), middle);
    await undoDelivery(scope, order, first);
    assert.deepEqual(await everything(scope), start);
    // And it can be received again.
    await take(scope, order, { Scope: { quantity: "2" } });
    assert.equal((await records(scope)).length, 2);
  });

  test("moved or renamed does not stop it; any change of state or quantity does, also one that was changed back", async () => {
    const scope = await setup("equipment-undo-refused");
    const ref = { workspaceId: scope.workspaceId, userId: scope.userId };
    const deliver = async () => {
      const order = await buy(scope, [{ ...probes, name: "Meter" }]);
      const receiptId = await take(scope, order, { Meter: { quantity: "10", equipment: { records: "ONE", serialNumbers: ["M1"] } } });
      return { order, receiptId, id: (await records(scope)).at(-1)!.id };
    };
    const moved = await deliver();
    await updateEquipment({ ...ref, id: moved.id, locationId: scope.b, name: "Multimeter" });
    await undoDelivery(scope, moved.order, moved.receiptId);
    assert.deepEqual(await shelf(scope), []);

    const state = (...states: Array<"WORKING" | "LENT" | "BROKEN" | "IN_REPAIR" | "RETIRED" | "SOLD">) => async (id: string) => {
      for (const next of states) {
        await changeEquipmentState({ ...ref, id, state: next, ...(next === "LENT" && { lentTo: "Ada" }) });
      }
    };
    const changes = [
      state("LENT"),
      state("LENT", "WORKING"),
      state("BROKEN"),
      state("IN_REPAIR"),
      state("SOLD"),
      state("RETIRED"),
      (id: string) => updateEquipment({ ...ref, id, quantity: 9 }),
      async (id: string) => {
        await updateEquipment({ ...ref, id, quantity: 9 });
        await updateEquipment({ ...ref, id, quantity: 10 });
      }
    ];
    for (const change of changes) {
      const { order, receiptId, id } = await deliver();
      await change(id);
      await refuses(scope, "receipt-equipment-changed", () => undo(scope, bought(order), receiptId), {
        item: "Meter",
        equipment: "Meter (M1)"
      });
    }
    const returned = await deliver();
    const returnId = await giveBack(scope, returned.order, "Meter", "1");
    await refuses(scope, "receipt-pieces-used", () => undo(scope, bought(returned.order), returned.receiptId));
    await undoReturned(scope, returned.order, returnId);
    await undoDelivery(scope, returned.order, returned.receiptId);
  });
});

describe("returning equipment (#895)", () => {
  test("a device for the money: its record is returned, and undoing brings it back to its place", async () => {
    const scope = await setup("equipment-return-device");
    const order = await buy(scope, [scope1]);
    await take(scope, order, { Scope: { quantity: "2", equipment: { serialNumbers: ["A", "B"] } } });
    const [a, b] = await records(scope);
    const before = await everything(scope);
    await refuses(scope, "equipment-record-required", () => giveBack(scope, order, "Scope", "1"));
    await refuses(scope, "return-exceeds-equipment", () => giveBack(scope, order, "Scope", "2", { equipmentId: a!.id }));
    const returnId = await giveBack(scope, order, "Scope", "1", { equipmentId: b!.id });
    assert.deepEqual(await shelf(scope), [
      { name: "Scope", serialNumber: "A", quantity: 1, state: "WORKING" },
      { name: "Scope", serialNumber: "B", quantity: 1, state: "RETURNED" }
    ]);
    const [sent] = (await read(scope, order)).returns;
    assert.deepEqual([sent!.equipmentId, sent!.equipmentName], [b!.id, "Scope (B)"]);
    await refuses(scope, "equipment-not-on-item", () => giveBack(scope, order, "Scope", "1", { equipmentId: b!.id }));
    await undoReturned(scope, order, returnId);
    assert.deepEqual(await everything(scope), before);
    // The only one left needs not be named.
    await giveBack(scope, order, "Scope", "1", { equipmentId: a!.id });
    await giveBack(scope, order, "Scope", "1");
    assert.deepEqual((await shelf(scope)).map(({ state }) => state), ["RETURNED", "RETURNED"]);
  });

  test("a device for a replacement: a new record with its own number, linked to the returned one", async () => {
    const scope = await setup("equipment-replace-device");
    const order = await buy(scope, [scope1], { shipping: "20" });
    await take(scope, order, { Scope: { quantity: "2", equipment: { serialNumbers: ["A", "B"], warrantyMonths: 12 } } });
    const [a] = await records(scope);
    await updateEquipment({ workspaceId: scope.workspaceId, userId: scope.userId, id: a!.id, model: "DS1054Z", category: "Meters" });
    const returnId = await giveBack(scope, order, "Scope", "1", { equipmentId: a!.id, replacement: true });
    assert.equal((await read(scope, order)).status, "ORDERED");
    const waiting = await everything(scope);
    const arrival = await take(scope, order, {
      Scope: { quantity: "1", locationId: scope.b, equipment: { serialNumbers: ["C"], warrantyMonths: 24 } }
    });
    const c = (await records(scope)).at(-1)!;
    const opened = await open(scope, c.id);
    assert.deepEqual(
      [opened.equipment.serialNumber, opened.equipment.model, opened.equipment.category, opened.equipment.locationId],
      ["C", "DS1054Z", "Meters", scope.b]
    );
    assert.equal(opened.equipment.warrantyEndsOn, addMonthsToDay(calendarDay(new Date()), 24));
    assert.equal(opened.replaces?.id, a!.id);
    assert.equal(opened.equipment.purchase!.netPrice, "110.00", "it costs what the returned one did");
    assert.equal(opened.orders[0]!.isReplacement, true);
    assert.deepEqual((await open(scope, a!.id)).replacedBy.map(({ id }) => id), [c.id]);
    assert.equal((await read(scope, order)).status, "RECEIVED");
    await refuses(scope, "return-followed-by-receipt", () => undoReturned(scope, order, returnId));
    await undoDelivery(scope, order, arrival);
    assert.deepEqual(await everything(scope), waiting);
    await undoReturned(scope, order, returnId);
    assert.deepEqual((await shelf(scope)).map(({ state }) => state), ["WORKING", "WORKING"]);
  });

  test("some of the accessories: the quantity goes down and, with the replacements, up again", async () => {
    const scope = await setup("equipment-replace-some");
    const order = await buy(scope, [probes]);
    await take(scope, order, { Probe: { quantity: "10", equipment: { records: "ONE" } } });
    const quantity = async () => (await records(scope)).map((record) => record.quantity);
    const full = await everything(scope);
    const money = await giveBack(scope, order, "Probe", "3");
    assert.deepEqual(await quantity(), [7]);
    await undoReturned(scope, order, money);
    assert.deepEqual(await everything(scope), full);

    const returnId = await giveBack(scope, order, "Probe", "3", { replacement: true });
    const waiting = await everything(scope);
    const arrival = await take(scope, order, { Probe: { quantity: "2", locationId: null } });
    assert.deepEqual(await quantity(), [9]);
    const rest = await take(scope, order, { Probe: { quantity: "1", locationId: null } });
    assert.deepEqual(await quantity(), [10]);
    await undoDelivery(scope, order, rest);
    await undoDelivery(scope, order, arrival);
    assert.deepEqual(await everything(scope), waiting);
    await undoReturned(scope, order, returnId);
    assert.deepEqual(await everything(scope), full);
  });

  test("all of the accessories: the record is returned, and the replacements bring it back", async () => {
    const scope = await setup("equipment-replace-all");
    const order = await buy(scope, [probes]);
    await take(scope, order, { Probe: { quantity: "10", equipment: { records: "ONE" } } });
    const returnId = await giveBack(scope, order, "Probe", "10", { replacement: true });
    assert.deepEqual(await shelf(scope), [{ name: "Probe", serialNumber: null, quantity: 10, state: "RETURNED" }]);
    const waiting = await everything(scope);
    await assert.rejects(take(scope, order, { Probe: { quantity: "4", locationId: null } }));
    const arrival = await take(scope, order, { Probe: { quantity: "4", locationId: scope.b } });
    const [record] = await records(scope);
    assert.deepEqual([record!.quantity, record!.state, record!.locationId], [4, "WORKING", scope.b]);
    await undoDelivery(scope, order, arrival);
    assert.deepEqual(await everything(scope), waiting);
    await undoReturned(scope, order, returnId);
    assert.deepEqual(await shelf(scope), [{ name: "Probe", serialNumber: null, quantity: 10, state: "WORKING" }]);
  });

  test("a broken or lent device goes back from where it is; one that left the workshop does not", async () => {
    const scope = await setup("equipment-return-state");
    const ref = { workspaceId: scope.workspaceId, userId: scope.userId };
    const order = await buy(scope, [scope1]);
    await take(scope, order, { Scope: { quantity: "2" } });
    const [a, b] = await records(scope);
    await changeEquipmentState({ ...ref, id: a!.id, state: "LENT", lentTo: "Ada", lentUntil: "2030-05-06" });
    const before = await everything(scope);
    const returnId = await giveBack(scope, order, "Scope", "1", { equipmentId: a!.id });
    assert.equal((await open(scope, a!.id)).equipment.lentTo, null);
    await undoReturned(scope, order, returnId);
    assert.deepEqual(await everything(scope), before);
    await changeEquipmentState({ ...ref, id: b!.id, state: "SOLD" });
    await refuses(scope, "equipment-is-gone", () => giveBack(scope, order, "Scope", "1", { equipmentId: b!.id }));
  });

  test("a return is not undone once its record changed", async () => {
    const scope = await setup("equipment-return-changed");
    const order = await buy(scope, [probes]);
    await take(scope, order, { Probe: { quantity: "10", equipment: { records: "ONE" } } });
    const returnId = await giveBack(scope, order, "Probe", "2");
    const [record] = await records(scope);
    await updateEquipment({ workspaceId: scope.workspaceId, userId: scope.userId, id: record!.id, quantity: 7 });
    await refuses(scope, "return-equipment-changed", () => undoSentBack(scope, bought(order), returnId), {
      item: "Probe",
      equipment: "Probe"
    });
  });

  test("equipment that the release before received has no record, and is returned without one", async () => {
    const scope = await setup("equipment-old-release");
    const order = await buy(scope, [scope1]);
    await take(scope, order, { Scope: { quantity: "2" } });
    // That release knows an Other item: a name and no part, and it makes no record of it.
    await prisma.purchaseOrderEquipment.deleteMany({ where: { workspaceId: scope.workspaceId } });
    await prisma.equipment.deleteMany({ where: { workspaceId: scope.workspaceId } });
    const [line] = await prisma.purchaseOrderItem.findMany({ where: { purchaseOrderId: order.orderId } });
    assert.deepEqual([line!.partId, line!.description], [null, "Scope"]);
    const sendBack = (equipmentId?: string) =>
      returnItem({
        workspaceId: scope.workspaceId, orderId: order.orderId, itemId: line!.id, createdByUserId: scope.userId, quantity: "1", equipmentId
      });
    const before = await everything(scope);
    const { returnId } = await sendBack();
    assert.equal((await read(scope, order)).returns[0]!.equipmentId, null);
    await undoSentBack(scope, bought(order), returnId);
    assert.deepEqual(await everything(scope), before);
    await undo(scope, bought(order), (await read(scope, order)).receipts[0]!.id);
    assert.equal((await read(scope, order)).status, "ORDERED");
  });
});

describe("equipment lines and the records' own rules (#895)", () => {
  test("a line is equipment or a part, in whole pieces, of a record that is there", async () => {
    const scope = await setup("equipment-lines");
    const ref = { workspaceId: scope.workspaceId, userId: scope.userId };
    const sold = await createEquipment({ ...ref, name: "Sold" });
    await changeEquipmentState({ ...ref, id: sold.id, state: "SOLD" });
    const { id: orderId } = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency: "EUR" });
    const line = { quantity: "1", description: "Scope", isEquipment: true };
    const cases: Array<[string, object]> = [
      ["invalid-equipment-item", { partId: scope.partId }],
      ["fractional-quantity-not-allowed", { quantity: "1.5" }],
      ["equipment-not-found", { equipmentId: "no-such-record" }],
      ["equipment-is-gone", { equipmentId: sold.id }]
    ];
    for (const [code, change] of cases) {
      await assert.rejects(addOrderItem({ ...ref, orderId, ...line, ...change }), { message: code });
      await assert.rejects(addOrderItems({ ...ref, orderId, items: [{ ...line, ...change }] }));
      await assert.rejects(savePurchaseOrder({ ...ref, order: { id: orderId }, items: { added: [{ ...line, ...change }] } }), (error: Error) => {
        const [refusal] = (error as Error & { refusals: Array<{ code: string; index: number }> }).refusals;
        assert.deepEqual([refusal!.code, refusal!.index], [code, 0]);
        return true;
      });
    }
    await savePurchaseOrder({ ...ref, order: { id: orderId }, items: { added: [line] } });
    await addOrderItems({ ...ref, orderId, items: [{ ...line, description: "Probe" }] });
    const { items } = await read(scope, { orderId, orderNumber: "", items: {} });
    assert.deepEqual(items.map(({ description, isEquipment }) => [description, isEquipment]), [["Scope", true], ["Probe", true]]);
    await assert.rejects(updateOrderItem({ ...ref, orderId, itemId: items[0]!.id, quantity: "2.5" }), { message: "fractional-quantity-not-allowed" });
  });

  test("a record that an order made keeps the order's purchase and is not deleted", async () => {
    const scope = await setup("equipment-own-rules");
    const ref = { workspaceId: scope.workspaceId, userId: scope.userId };
    const order = await buy(scope, [{ ...scope1, quantity: "1" }]);
    const delivery = await take(scope, order, { Scope: { quantity: "1" } });
    const { id } = (await records(scope))[0]!;
    await refuses(scope, "purchase-from-order", () => updateEquipment({ ...ref, id, purchase: { netPrice: "1", currency: "EUR" } }));
    await refuses(scope, "purchase-from-order", () => updateEquipment({ ...ref, id, purchase: null }));
    await refuses(scope, "equipment-from-order", () => deleteEquipment({ workspaceId: scope.workspaceId, id }));
    await updateEquipment({ ...ref, id, notes: "Calibrated" });
    await undoDelivery(scope, order, delivery);
    assert.deepEqual(await records(scope), []);
  });
});

describe("equipment lines over REST (#895)", () => {
  test("whoever may change orders adds, receives and returns equipment, and the order names its records", async () => {
    const scope = await setup("equipment-rest");
    const { value: token } = await createTestToken(scope.userId, scope.workspaceId, {
      access: "custom",
      permissions: ["purchase-orders:read", "purchase-orders:write"]
    });
    const ref = { workspaceId: scope.workspaceId };
    const { id: orderId } = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency: "EUR" });
    const call = async (route: typeof addItemRoute, body?: object) => {
      const request = new Request("http://localhost/api/v1/purchase-orders", {
        method: body ? "POST" : "GET",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: body && JSON.stringify(body)
      });
      const response = await route(request, { params: Promise.resolve({ orderId }) });
      const answer = await response.json();
      return { ...answer, http: response.status, code: answer.error?.code };
    };

    const { itemId } = await call(addItemRoute, { isEquipment: true, description: "Scope", quantity: "2", unitPrice: "100" });
    await markOrdered({ ...ref, orderId });
    const line = { itemId, quantity: "2", locationId: scope.a };
    const tooMany = await call(receiveRoute, { items: [{ ...line, equipment: { serialNumbers: ["1", "2", "3"] } }] });
    assert.deepEqual([tooMany.http, tooMany.code], [400, "invalid-serial-numbers"]);
    const received = await call(receiveRoute, {
      items: [{ ...line, equipment: { records: "EACH", serialNumbers: ["SN-1", "SN-2"], warrantyEndsOn: "2029-01-01" } }]
    });
    assert.equal(received.http, 200, JSON.stringify(received));
    const order = await call(orderRoute);
    assert.deepEqual(
      order.equipment.map((row: Record<string, unknown>) => [row.itemId, row.equipmentName, row.state, row.quantity, row.isNew]),
      [[itemId, "Scope (SN-1)", "WORKING", 1, true], [itemId, "Scope (SN-2)", "WORKING", 1, true]]
    );

    const back = { itemId, quantity: "1" };
    const unnamed = await call(returnRoute, back);
    assert.deepEqual([unnamed.http, unnamed.code], [400, "equipment-record-required"]);
    const returned = await call(returnRoute, { ...back, equipmentId: order.equipment[1].equipmentId });
    assert.equal(returned.http, 200, JSON.stringify(returned));
    assert.equal((await call(orderRoute)).returns[0].equipmentName, "Scope (SN-2)");
    await assertAgree(scope);
    assert.deepEqual((await records(scope)).map(({ warrantyEndsOn }) => warrantyEndsOn && calendarDay(warrantyEndsOn)), ["2029-01-01", "2029-01-01"]);
  });
});
