import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { GET as listOrders } from "../../src/app/api/v1/purchase-orders/route";
import {
  addOrderItem,
  createPurchaseOrder,
  getPurchaseOrders
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { bearer, createTestToken } from "./apiFixtures";
import { order, setup, type Scope } from "./receiptFixtures";

/** The net total filter of the orders list (#740): its negations and what it refuses. */

/** One order with a net total of 40.00 and one without prices. */
async function twoOrders(label: string) {
  const scope = await setup(label);
  const priced = (await order(scope, "4", "10")).orderId;
  const ref = { workspaceId: scope.workspaceId };
  const unpriced = (await createPurchaseOrder({ ...ref, supplierId: scope.supplierId, currency: "EUR" })).id;
  await addOrderItem({ ...ref, orderId: unpriced, partId: scope.partId, quantity: "1" });
  return { scope, priced, unpriced };
}

const listed = async (scope: Scope, totalNetValueFilter: string) =>
  (await getPurchaseOrders(scope.workspaceId, { totalNetValueFilter })).items.map((row) => row.id).sort();

describe("the net total filter (#740)", () => {
  test("the negated filters include the orders without a total", async () => {
    const { scope, priced, unpriced } = await twoOrders("total-negated");
    const both = [priced, unpriced].sort();

    assert.deepEqual(await listed(scope, "neq:40"), [unpriced]);
    assert.deepEqual(await listed(scope, "not-between:1:2"), both);
    assert.deepEqual(await listed(scope, "not-between:30:50"), [unpriced]);
    // The others still leave them out, and a decimal comma reads as in the filter's field.
    assert.deepEqual(await listed(scope, "eq:40,00"), [priced]);
    assert.deepEqual(await listed(scope, "between:30:50"), [priced]);
    assert.deepEqual(await listed(scope, "gte:0"), [priced]);
    assert.deepEqual(await listed(scope, "lt:41"), [priced]);
  });

  test("a value that is not a number is refused, and so is a filter that cannot be read", async () => {
    const { scope } = await twoOrders("total-refused");
    const { value: token } = await createTestToken(scope.userId, scope.workspaceId, { access: "read-write" });

    for (const filter of ["eq:40abc", "neq:abc", "between:1:2x", "not-between:x:2", "gt:1e3", "about:40", "40", "between:1"]) {
      await assert.rejects(listed(scope, filter), { message: "invalid-total-net-value-filter" }, filter);
      const response = await listOrders(
        new Request(`http://localhost/api/v1/purchase-orders?totalNetValue=${encodeURIComponent(filter)}`, {
          headers: bearer(token)
        })
      );
      assert.equal(response.status, 400, filter);
    }
  });
});
