import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { PATCH as updatePartRoute } from "../../src/app/api/v1/parts/[id]/route";
import {
  addOrderItem,
  closeOrder,
  createPurchaseOrder,
  markOrdered,
  receiveItems
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { bearer, createTestToken } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { move, order, receive, sendBack, setup, undo, undoSentBack, type Scope } from "./receiptFixtures";

/**
 * Every place that could still put a fraction of a part somewhere keeps it divisible (#738). Stock
 * per location, builds, shopping lists, draft orders and pinned BOM lines are tested in
 * `divisible-parts.test.ts` and `whole-quantity-orders.test.ts`.
 */

async function switchOff(scope: Scope) {
  const { value: token } = await createTestToken(scope.userId, scope.workspaceId, { access: "read-write" });
  const response = await updatePartRoute(
    new Request(`http://localhost/api/v1/parts/${scope.partId}`, {
      method: "PATCH",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ divisible: false })
    }),
    { params: Promise.resolve({ id: scope.partId }) }
  );
  const body = (await response.json()) as { error?: { code: string } };
  return response.status === 200 ? "switched" : (body.error?.code ?? String(response.status));
}

const REFUSED = "part-has-fractional-stock";

/** Brings the stock back to a whole number. */
const addHalf = (scope: Scope, condition?: "NEW") =>
  move(scope, { entryType: "RECEIPT", quantity: "0.5", toLocationId: scope.a, condition });
const take = (scope: Scope, quantity: string) =>
  move(scope, { entryType: "ISSUE", quantity, fromLocationId: scope.a });

describe("switching Divisible off (#738)", () => {
  test("refused while undoing a delivery would take a fraction out that is less than what it brought (#789)", async () => {
    const scope = await setup("off-gone");
    const old = await order(scope, "10", "1");
    const receipt = await receive(scope, old, "10", { goneQuantity: "2.5" });
    await addHalf(scope);
    assert.equal(await switchOff(scope), REFUSED);
    await undo(scope, old, receipt);
    await take(scope, "0.5");
    assert.equal(await switchOff(scope), "switched");
  });

  test("refused while a delivery whose pieces were all gone can be undone, whatever left stock since (#789)", async () => {
    const scope = await setup("off-all-gone");
    const old = await order(scope, "5", "1");
    await receive(scope, old, "2.5", { goneQuantity: "2.5" });
    const last = await receive(scope, old, "2.5", { goneQuantity: "2.5" });
    await receive(scope, await order(scope, "3", "1"), "3");
    await take(scope, "1");
    assert.equal(await switchOff(scope), REFUSED);
    // It can: the order then waits for the half again.
    await undo(scope, old, last);
    assert.equal((await prisma.part.findUniqueOrThrow({ where: { id: scope.partId } })).onOrderQty.toString(), "2.5");
  });

  test("refused while half of an order line is still to come, although the line and the stock are whole", async () => {
    const scope = await setup("off-outstanding");
    await receive(scope, await order(scope, "5", "1"), "2.5");
    await addHalf(scope);
    assert.equal(await switchOff(scope), REFUSED);
  });

  test("refused while a fraction is awaited as a replacement", async () => {
    const scope = await setup("off-awaited");
    const bought = await order(scope, "5", "1");
    await receive(scope, bought, "5");
    await sendBack(scope, bought, "0.5", true);
    await addHalf(scope);
    assert.equal(await switchOff(scope), REFUSED);
  });

  test("refused while one condition at a location holds a fraction of a whole stock", async () => {
    const scope = await setup("off-condition");
    await move(scope, { entryType: "RECEIPT", quantity: "1", toLocationId: scope.a, condition: "NEW" });
    await move(scope, {
      entryType: "TRANSFER",
      quantity: "0.5",
      fromLocationId: scope.a,
      condition: "NEW",
      toCondition: "USED"
    });
    assert.equal(await switchOff(scope), REFUSED);
  });

  test("refused while undoing a receipt would bring a fraction back, and allowed once it is undone", async () => {
    const scope = await setup("off-undo");
    const bought = await order(scope, "5", "1");
    const first = await receive(scope, bought, "2.5");
    const second = await receive(scope, bought, "2.5");
    // The order is received and everything on it and in stock is whole.
    assert.equal(await switchOff(scope), REFUSED);

    await undo(scope, bought, second);
    await undo(scope, bought, first);
    assert.equal(await switchOff(scope), "switched");
  });

  test("allowed once the fractional receipts can no longer be undone: pieces were used", async () => {
    const scope = await setup("off-used");
    const bought = await order(scope, "5", "1");
    await receive(scope, bought, "2.5");
    await receive(scope, bought, "2.5");
    await take(scope, "1");
    assert.equal(await switchOff(scope), "switched");
  });

  test("allowed once the fractional receipts can no longer be undone: pieces were sent back", async () => {
    const scope = await setup("off-returned");
    const bought = await order(scope, "5", "1");
    await receive(scope, bought, "2.5");
    await receive(scope, bought, "2.5");
    const { returnId } = await sendBack(scope, bought, "1");
    // The return can be undone, and then the receipts can (#748).
    assert.equal(await switchOff(scope), REFUSED);

    // One recorded before #748 stays for good.
    await prisma.purchaseOrderReturn.update({ where: { id: returnId }, data: { orderBefore: Prisma.DbNull } });
    assert.equal(await switchOff(scope), "switched");
  });

  test("refused while undoing a return would bring a fraction back, and allowed once it is undone or cannot be", async () => {
    for (const settle of ["undo", "use"]) {
      const scope = await setup(`off-return-${settle}`);
      const bought = await order(scope, "5", "1");
      await receive(scope, bought, "5");
      const { returnId } = await sendBack(scope, bought, "0.5");
      await addHalf(scope, "NEW");
      assert.equal(await switchOff(scope), REFUSED);

      if (settle === "undo") {
        await undoSentBack(scope, bought, returnId);
        await take(scope, "0.5");
      } else {
        await take(scope, "1");
      }
      assert.equal(await switchOff(scope), "switched");
    }
  });

  test("refused while undoing a return would bring back the fraction a closed order had dropped", async () => {
    const scope = await setup("off-return-closed");
    const bought = await order(scope, "2.5", "1");
    await receive(scope, bought, "2");
    await closeOrder({ workspaceId: scope.workspaceId, orderId: bought.orderId });
    await sendBack(scope, bought, "1", true);
    await receive(scope, bought, "1");
    assert.equal(await switchOff(scope), REFUSED);
  });

  test("refused while undoing a receipt would reopen a closed order for a fraction", async () => {
    const scope = await setup("off-closed");
    const bought = await order(scope, "2.5", "1");
    await receive(scope, bought, "2");
    await closeOrder({ workspaceId: scope.workspaceId, orderId: bought.orderId });
    assert.equal(await switchOff(scope), REFUSED);

    await take(scope, "1");
    assert.equal(await switchOff(scope), "switched");
  });

  test("refused while undoing another part's receipt would reopen an order for a fraction of this one", async () => {
    const scope = await setup("off-other-line");
    const ref = { workspaceId: scope.workspaceId };
    const { id: orderId } = await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency: "EUR" });
    await addOrderItem({ ...ref, orderId, partId: scope.partId, quantity: "2.5" });
    const other = await addOrderItem({ ...ref, orderId, partId: scope.twinId, quantity: "1" });
    await markOrdered({ ...ref, orderId });
    await receiveItems({
      ...ref,
      orderId,
      createdByUserId: scope.userId,
      items: [{ itemId: other.id, quantity: "1", locationId: scope.a }]
    });
    await closeOrder({ ...ref, orderId });
    assert.equal(await switchOff(scope), REFUSED);
  });

  test("a receipt at the same moment as the switch never leaves a fraction on a whole-number part", async () => {
    for (let round = 0; round < 5; round += 1) {
      const scope = await setup(`off-race-${round}`);
      const bought = await order(scope, "5", "1");
      const [received, switched] = await Promise.allSettled([receive(scope, bought, "2.5"), switchOff(scope)]);

      assert.equal(switched.status, "fulfilled");
      const part = await prisma.part.findUniqueOrThrow({
        where: { id: scope.partId },
        select: { divisible: true, currentStock: true }
      });
      if (part.divisible) {
        assert.equal(received.status, "fulfilled");
      } else {
        assert.equal(part.currentStock.toString(), "0");
        assert.equal(received.status, "rejected");
      }
    }
  });
});
