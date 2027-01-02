import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { addMonthsToDay } from "../../src/lib/equipment";
import { calendarDay, saveManualExchangeRate } from "../../src/server/currency/exchangeRates";
import { changeEquipmentState, createEquipment, updateEquipment } from "../../src/server/equipment/equipment";
import { closeOrder } from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  addReceivedToEquipment,
  undoAddReceivedToEquipment
} from "../../src/server/purchase-orders/receivedToEquipment";
import {
  DELETE as undoAddRoute,
  POST as addRoute
} from "../../src/app/api/v1/purchase-orders/[orderId]/items/[itemId]/equipment/route";
import { bearer, createTestToken } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import {
  assertAgree,
  buy,
  everything,
  giveBack,
  open,
  read,
  records,
  refuses,
  shelf,
  take,
  undoDelivery,
  undoReturned,
  type Ordered
} from "./orderEquipmentFixtures";
import { setup, undoSentBack, type Scope } from "./receiptFixtures";

/**
 * Records for what was received without one (#896, ADR 0056): items of old orders, and equipment that the release
 * before received.
 */

const meter = { name: "Meter", quantity: "2", price: "100" };
const leads = { name: "Leads", quantity: "10", price: "3" };
const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

type Details = Partial<Omit<Parameters<typeof addReceivedToEquipment>[0], "workspaceId" | "orderId" | "itemId">>;

const input = (scope: Scope, order: Ordered, name: string) => ({
  workspaceId: scope.workspaceId,
  orderId: order.orderId,
  itemId: order.items[name]!,
  userId: scope.userId
});

/** Tries it; `add` also checks that the order and its records agree. */
const tryAdd = (scope: Scope, order: Ordered, name: string, details: Details = {}) =>
  addReceivedToEquipment({ ...input(scope, order, name), locationId: scope.a, ...details });

async function add(scope: Scope, order: Ordered, name: string, details: Details = {}) {
  await tryAdd(scope, order, name, details);
  await assertAgree(scope);
}

const tryTakeBack = (scope: Scope, order: Ordered, name: string) => undoAddReceivedToEquipment(input(scope, order, name));

async function takeBack(scope: Scope, order: Ordered, name: string) {
  await tryTakeBack(scope, order, name);
  await assertAgree(scope);
}

/** The order as it is read, without what may change of it: the line's kind and its records. */
async function orderOnly(scope: Scope, order: Ordered) {
  const { equipment, items, updatedAt, ...rest } = await read(scope, order);
  void equipment;
  void updatedAt;
  return { ...rest, items: items.map((item) => ({ ...item, isEquipment: null })) };
}

describe("adding what was received to equipment (#896)", () => {
  test("a received, a partly received and a closed order: a record for each piece with its supplier, day and price", async () => {
    const scope = await setup("add-equipment-each");
    for (const state of ["RECEIVED", "ORDERED", "CLOSED"]) {
      const order = await buy(scope, [meter, { ...leads, price: "0" }], { shipping: "20" });
      const everyPiece = state === "RECEIVED";
      await take(
        scope,
        order,
        { Meter: { quantity: "2" }, Leads: { quantity: everyPiece ? "10" : "4" } },
        { receivedAt: null }
      );
      if (state === "CLOSED") await closeOrder({ workspaceId: scope.workspaceId, orderId: order.orderId });
      const before = await orderOnly(scope, order);
      assert.equal(before.status, state);
      const known = new Set((await records(scope)).map(({ id }) => id));

      await add(scope, order, "Meter", { serialNumbers: ["M-1", "M-2"], warrantyMonths: 24 });
      assert.deepEqual(await orderOnly(scope, order), before);
      const made = (await records(scope)).filter(({ id }) => !known.has(id));
      const today = calendarDay(new Date());
      assert.deepEqual(
        made.map((row) => [
          row.name,
          row.serialNumber,
          row.quantity,
          row.supplierId,
          row.purchaseOrderNumber,
          row.locationId,
          row.purchasedOn && calendarDay(row.purchasedOn),
          row.warrantyEndsOn && calendarDay(row.warrantyEndsOn)
        ]),
        ["M-1", "M-2"].map((serial) => [
          "Meter", serial, 1, scope.supplierId, order.orderNumber, scope.a, today, addMonthsToDay(today, 24)
        ])
      );
      const { purchase } = (await open(scope, made[0]!.id))!.equipment;
      // 20 of shipping on two pieces; the leads cost nothing.
      assert.deepEqual(
        [purchase?.purchaseOrderId, purchase?.netPrice, purchase?.grossPrice, purchase?.currency],
        [order.orderId, "110.00", "135.30", "EUR"]
      );
      const { equipment, items } = await read(scope, order);
      assert.deepEqual(equipment.map((row) => [row.quantity, row.isNew, row.addedLater]), [[1, true, true], [1, true, true]]);
      assert.deepEqual(items.map(({ isEquipment }) => isEquipment), [true, false]);

      await refuses(scope, "no-pieces-without-record", () => tryAdd(scope, order, "Meter"));
    }
  });

  test("two deliveries on other days: one record with the quantity, and the price and rate of each day", async () => {
    const scope = await setup("add-equipment-one");
    const from = "XTS";
    const days = [daysAgo(20), daysAgo(5)];
    const rates = new Map([[days[0]!, "0.5"], [days[1]!, "0.25"], [new Date(), "2"]]);
    for (const [date, rate] of rates) {
      await saveManualExchangeRate({ workspaceId: scope.workspaceId, userId: scope.userId, from, to: "EUR", day: calendarDay(date), rate });
    }
    const order = await buy(scope, [leads, meter], { currency: from, taxRate: "0" });
    await prisma.purchaseOrder.update({ where: { id: order.orderId }, data: { orderedAt: daysAgo(30), rateDay: null } });
    await take(scope, order, { Leads: { quantity: "4" }, Meter: { quantity: "1" } }, { receivedAt: days[0]! });
    await take(scope, order, { Leads: { quantity: "6" }, Meter: { quantity: "1" } }, { receivedAt: days[1]! });
    const before = await everything(scope);

    await add(scope, order, "Leads", { records: "ONE", warrantyMonths: 6 });
    assert.deepEqual(await shelf(scope), [{ name: "Leads", serialNumber: null, quantity: 10, state: "WORKING" }]);
    const [pack] = await records(scope);
    const firstDay = calendarDay(days[0]!);
    assert.equal(calendarDay(pack!.purchasedOn!), firstDay);
    assert.equal(calendarDay(pack!.warrantyEndsOn!), addMonthsToDay(firstDay, 6));
    const { orders } = (await open(scope, pack!.id))!;
    assert.deepEqual(
      orders.map((row) => [row.quantity, row.receivedAt?.slice(0, 10), row.netPrice, row.netPricePrimary]),
      [[4, firstDay, "3.00", "1.50"], [6, calendarDay(days[1]!), "3.00", "0.75"]]
    );

    await add(scope, order, "Meter");
    const meters = (await records(scope)).filter(({ name }) => name === "Meter");
    assert.deepEqual(meters.map(({ purchasedOn }) => calendarDay(purchasedOn!)), days.map((date) => calendarDay(date)));

    await takeBack(scope, order, "Leads");
    await takeBack(scope, order, "Meter");
    assert.deepEqual(await everything(scope), before);
  });

  test("more of a record that is there, which keeps its own price, and back", async () => {
    const scope = await setup("add-equipment-existing");
    const ref = { workspaceId: scope.workspaceId, userId: scope.userId };
    const { id } = await createEquipment({
      ...ref, name: "Test leads", quantity: 5, locationId: scope.b, purchase: { netPrice: "1", currency: "EUR" }
    });
    const order = await buy(scope, [leads]);
    await take(scope, order, { Leads: { quantity: "10" } });
    const before = await everything(scope);

    await refuses(scope, "equipment-record-required", () => tryAdd(scope, order, "Leads", { records: "EXISTING" }));
    await refuses(scope, "invalid-warranty", () => tryAdd(scope, order, "Leads", { equipmentId: id, warrantyMonths: 12 }));
    await add(scope, order, "Leads", { equipmentId: id, locationId: null });
    const { equipment: record, orders } = (await open(scope, id))!;
    assert.deepEqual([record.quantity, record.locationId, record.purchase?.netPrice], [15, scope.b, "1.00"]);
    assert.deepEqual(orders.map(({ orderNumber, quantity }) => [orderNumber, quantity]), [[order.orderNumber, 10]]);

    await takeBack(scope, order, "Leads");
    assert.deepEqual(await everything(scope), before);
  });

  test("only pieces that are here: not those returned, gone or still to come, which get theirs when received", async () => {
    const scope = await setup("add-equipment-here");
    const order = await buy(scope, [{ ...meter, quantity: "6" }]);
    await take(scope, order, { Meter: { quantity: "4", goneQuantity: "1" } });
    const returnId = await giveBack(scope, order, "Meter", "1", { replacement: true });
    await add(scope, order, "Meter");
    assert.equal((await records(scope)).length, 2);

    // The return that is undone afterwards brings a piece back that has no record yet.
    await undoReturnedWithoutRecord(scope, order, returnId);
    await add(scope, order, "Meter");
    assert.equal((await records(scope)).length, 3);

    const delivery = await take(scope, order, { Meter: { quantity: "2" } });
    assert.equal((await records(scope)).length, 5);
    assert.equal((await read(scope, order)).status, "RECEIVED");
    await refuses(scope, "equipment-received-since", () => tryTakeBack(scope, order, "Meter"), { item: "Meter" });
    await undoDelivery(scope, order, delivery);
    await takeBack(scope, order, "Meter");
    assert.deepEqual(await records(scope), []);
  });

  test("a return of it works as one of equipment, and undoing its delivery takes its records along", async () => {
    const scope = await setup("add-equipment-return");
    const order = await buy(scope, [meter]);
    const delivery = await take(scope, order, { Meter: { quantity: "2" } });
    await add(scope, order, "Meter", { serialNumbers: ["M-1", "M-2"] });
    const [first] = await records(scope);
    const returnId = await giveBack(scope, order, "Meter", "1", { equipmentId: first!.id, replacement: true });
    assert.deepEqual((await shelf(scope)).map(({ state }) => state), ["RETURNED", "WORKING"]);
    const replacement = await take(scope, order, { Meter: { quantity: "1", equipment: { serialNumbers: ["M-3"] } } });
    assert.equal((await records(scope)).at(-1)!.replacesId, first!.id);
    await undoDelivery(scope, order, replacement);
    await undoReturned(scope, order, returnId);
    await undoDelivery(scope, order, delivery);
    assert.deepEqual(await records(scope), []);
  });

  test("equipment that the release before received gets its records, and stays equipment when that is undone", async () => {
    const scope = await setup("add-equipment-old-release");
    const order = await buy(scope, [{ ...meter, isEquipment: true }]);
    await take(scope, order, { Meter: { quantity: "1" } });
    // That release makes no record of what it receives.
    const where = { workspaceId: scope.workspaceId };
    await prisma.purchaseOrderEquipment.deleteMany({ where });
    await prisma.equipment.deleteMany({ where });
    await add(scope, order, "Meter");
    await take(scope, order, { Meter: { quantity: "1" } });
    assert.equal((await records(scope)).length, 2);
    // Its first piece is without a record again, as that release had left it.
    await tryTakeBack(scope, order, "Meter");
    assert.equal((await records(scope)).length, 1);
    assert.equal((await read(scope, order)).items[0]!.isEquipment, true);
    await refuses(scope, "nothing-added-to-equipment", () => tryTakeBack(scope, order, "Meter"));
  });

  test("pieces received before deliveries were kept are of the order's day", async () => {
    const scope = await setup("add-equipment-no-receipts");
    const order = await buy(scope, [meter]);
    await take(scope, order, { Meter: { quantity: "2" } });
    await prisma.purchaseOrderReceipt.deleteMany({ where: { workspaceId: scope.workspaceId } });
    await prisma.purchaseOrder.update({ where: { id: order.orderId }, data: { receivedAt: daysAgo(400) } });
    await add(scope, order, "Meter");
    const day = calendarDay(daysAgo(400));
    assert.deepEqual((await records(scope)).map(({ purchasedOn }) => calendarDay(purchasedOn!)), [day, day]);
    assert.equal((await open(scope, (await records(scope))[0]!.id))!.orders[0]!.receivedAt?.slice(0, 10), day);
    await takeBack(scope, order, "Meter");
    assert.deepEqual(await records(scope), []);
  });

  test("what cannot become equipment is refused, and leaves nothing", async () => {
    const scope = await setup("add-equipment-refusals");
    const order = await buy(scope, [
      meter,
      { name: "NE555", quantity: "1", price: "1", partId: scope.partId },
      { name: "Cable", quantity: "2.5", price: "1" },
      { name: "Screws", quantity: "60", price: "1" },
      { name: "Late", quantity: "1", price: "1" }
    ]);
    await refuses(scope, "no-pieces-without-record", () => tryAdd(scope, order, "Meter"));
    await take(scope, order, {
      Meter: { quantity: "2" }, NE555: { quantity: "1" }, Cable: { quantity: "2" }, Screws: { quantity: "60" }
    });
    await refuses(scope, "invalid-equipment-item", () => tryAdd(scope, order, "NE555"));
    await refuses(scope, "fractional-quantity-not-allowed", () => tryAdd(scope, order, "Cable"));
    await refuses(scope, "too-many-equipment-records", () => tryAdd(scope, order, "Screws"));
    await refuses(scope, "no-pieces-without-record", () => tryAdd(scope, order, "Late"));
    await refuses(scope, "invalid-serial-numbers", () => tryAdd(scope, order, "Meter", { serialNumbers: ["1", "2", "3"] }));
    await refuses(scope, "location-not-found", () => tryAdd(scope, order, "Meter", { locationId: "nowhere" }));
    await refuses(scope, "equipment-not-found", () => tryAdd(scope, order, "Meter", { equipmentId: "nowhere" }));
    await refuses(scope, "nothing-added-to-equipment", () => tryTakeBack(scope, order, "Meter"));
    const other = { ...order, items: { Meter: "nowhere" } };
    await refuses(scope, "purchase-order-item-not-found", () => tryAdd(scope, other, "Meter"));
    await refuses(scope, "purchase-order-item-not-found", () => tryTakeBack(scope, other, "Meter"));
  });

  test("without a location the API makes the records all the same, and they get one later (#908)", async () => {
    const scope = await setup("add-equipment-no-location");
    const order = await buy(scope, [{ name: "NE555", partId: scope.partId, quantity: "1", price: "2" }, meter]);
    // As an old order was received: the free-text line with no location.
    await take(scope, order, { NE555: { quantity: "1" }, Meter: { quantity: "2" } });
    const { value } = await createTestToken(scope.userId, scope.workspaceId, { access: "read-write" });
    const call = async (body: Record<string, unknown>) => {
      const response = await addRoute(
        new Request("http://localhost/api/v1", { method: "POST", headers: bearer(value), body: JSON.stringify(body) }),
        { params: Promise.resolve({ orderId: order.orderId, itemId: order.items.Meter! }) }
      );
      assert.equal(response.status, 200);
    };
    const before = await everything(scope);

    for (const [body, quantities] of [
      [{}, [1, 1]],
      [{ records: "EACH", locationId: null }, [1, 1]],
      [{ records: "ONE" }, [2]]
    ] as const) {
      await call(body);
      await assertAgree(scope, { unplaced: ["Meter"] });
      const made = await records(scope);
      assert.deepEqual(
        made.map((row) => [row.quantity, row.state, row.supplierId, row.locationId, row.purchasedOn && calendarDay(row.purchasedOn)]),
        quantities.map((quantity) => [quantity, "WORKING", scope.supplierId, null, calendarDay(new Date())])
      );
      assert.equal((await open(scope, made[0]!.id))!.equipment.purchase?.netPrice, "100.00");
      await takeBack(scope, order, "Meter");
      assert.deepEqual(await everything(scope), before);
    }

    await call({ records: "ONE" });
    const [record] = await records(scope);
    await updateEquipment({ workspaceId: scope.workspaceId, userId: scope.userId, id: record!.id, locationId: scope.b });
    await assertAgree(scope);
  });

  test("receiving needs a location for a part only, and names its item (#906, #908)", async () => {
    const scope = await setup("receive-no-location");
    const order = await buy(scope, [
      { name: "NE555", partId: scope.partId, quantity: "1", price: "2" },
      { name: "Note", quantity: "1" },
      { name: "Scope", quantity: "1", price: "100", isEquipment: true }
    ]);
    const before = await everything(scope);
    const lines = { Note: { quantity: "1", locationId: null }, Scope: { quantity: "1", locationId: null } };
    const refusal = await take(scope, order, { Scope: lines.Scope, NE555: { quantity: "1", locationId: null }, Note: lines.Note }).then(
      () => assert.fail("received a part without a location"),
      (error: Error & { issues: Array<{ path: string; message: string }> }) => error
    );

    assert.equal(refusal.message, "invalid-entry-shape");
    assert.deepEqual(refusal.issues.map(({ path }) => path), ["items.1.locationId"]);
    assert.match(refusal.issues[0]!.message, new RegExp(`${order.items.NE555}.*the part goes`));
    assert.deepEqual(await everything(scope), before);

    await take(scope, order, { ...lines, NE555: { quantity: "1" } }, { unplaced: ["Scope"] });
    assert.deepEqual((await records(scope)).map(({ name, locationId }) => [name, locationId]), [["Scope", null]]);
  });

  test("two at the same moment make the records once", async () => {
    const scope = await setup("add-equipment-twice");
    const order = await buy(scope, [meter]);
    await take(scope, order, { Meter: { quantity: "2" } });
    const answers = await Promise.allSettled([tryAdd(scope, order, "Meter"), tryAdd(scope, order, "Meter")]);
    const refusals = answers.flatMap((answer) => (answer.status === "rejected" ? [(answer.reason as Error).message] : []));
    assert.deepEqual(refusals, ["no-pieces-without-record"]);
    assert.equal((await records(scope)).length, 2);
    await assertAgree(scope);
    const undone = await Promise.allSettled([tryTakeBack(scope, order, "Meter"), tryTakeBack(scope, order, "Meter")]);
    assert.deepEqual(undone.map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
    assert.deepEqual(await records(scope), []);
  });

  test("taking back is refused once a record changed; moving or naming it does not matter", async () => {
    const scope = await setup("add-equipment-changed");
    const ref = { workspaceId: scope.workspaceId, userId: scope.userId };
    const order = await buy(scope, [meter]);
    await take(scope, order, { Meter: { quantity: "2" } });
    await add(scope, order, "Meter", { serialNumbers: ["M-1"] });
    const [first] = await records(scope);
    await changeEquipmentState({ ...ref, id: first!.id, state: "BROKEN" });
    await refuses(scope, "added-equipment-changed", () => tryTakeBack(scope, order, "Meter"), {
      item: "Meter", equipment: "Meter (M-1)"
    });

    const second = await buy(scope, [meter]);
    await take(scope, second, { Meter: { quantity: "2" } });
    await add(scope, second, "Meter");
    await updateEquipment({ ...ref, id: (await records(scope)).at(-1)!.id, name: "Bench meter", locationId: scope.b });
    await takeBack(scope, second, "Meter");
    assert.equal((await records(scope)).length, 2);
  });
});

/** The pieces of this return have no record, so the order has one more than its records until they are added. */
async function undoReturnedWithoutRecord(scope: Scope, order: Ordered, returnId: string) {
  await undoSentBack(scope, { orderId: order.orderId, itemId: order.items.Meter! }, returnId);
}

describe("adding what was received to equipment over REST (#896)", () => {
  test("whoever may change orders adds it and takes it back", async () => {
    const scope = await setup("add-equipment-rest");
    const order = await buy(scope, [meter]);
    await take(scope, order, { Meter: { quantity: "2" } });
    const tokenFor = async (permissions: Array<"purchase-orders:read" | "purchase-orders:write">) =>
      (await createTestToken(scope.userId, scope.workspaceId, { access: "custom", permissions })).value;
    const call = async (route: typeof addRoute, method: "POST" | "DELETE", token: string, body?: object) => {
      const response = await route(
        new Request("http://localhost/api/v1/purchase-orders", {
          method,
          headers: { ...bearer(token), "content-type": "application/json" },
          body: body && JSON.stringify(body)
        }),
        { params: Promise.resolve({ orderId: order.orderId, itemId: order.items.Meter! }) }
      );
      const answer = await response.json();
      return { http: response.status, code: answer.error?.code, details: answer.error?.details, equipment: answer.equipment };
    };
    const body = { records: "EACH", serialNumbers: ["M-1", null], locationId: scope.a };
    assert.equal((await call(addRoute, "POST", await tokenFor(["purchase-orders:read"]), body)).http, 403);

    const token = await tokenFor(["purchase-orders:read", "purchase-orders:write"]);
    const added = await call(addRoute, "POST", token, body);
    assert.equal(added.http, 200, JSON.stringify(added));
    assert.deepEqual(
      added.equipment.map((row: Record<string, unknown>) => [row.equipmentName, row.addedLater]),
      [["Meter (M-1)", true], ["Meter", true]]
    );
    const again = await call(addRoute, "POST", token, body);
    assert.deepEqual([again.http, again.code], [409, "no-pieces-without-record"]);

    const ref = { workspaceId: scope.workspaceId, userId: scope.userId };
    const [first] = await records(scope);
    await changeEquipmentState({ ...ref, id: first!.id, state: "LENT", lentTo: "A friend" });
    const refused = await call(undoAddRoute, "DELETE", token);
    assert.deepEqual([refused.http, refused.code, refused.details?.equipment], [409, "added-equipment-changed", "Meter (M-1)"]);
    await assertAgree(scope);

    await prisma.equipment.update({ where: { id: first!.id }, data: { state: "WORKING", lentTo: null, changeCount: 0 } });
    const back = await call(undoAddRoute, "DELETE", token);
    assert.deepEqual([back.http, back.equipment], [200, []]);
  });
});
