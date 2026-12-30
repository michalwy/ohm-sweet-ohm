import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { getReturnSources, getReturnState, returnableQuantity } from "../../src/lib/purchaseOrderReturns";

describe("what the return dialog offers (#423)", () => {
  test("no more can be returned than was received and not returned yet", () => {
    assert.equal(returnableQuantity({ receivedQuantity: "10", returnedQuantity: "0", goneQuantity: "0" }), "10");
    assert.equal(returnableQuantity({ receivedQuantity: "2.5", returnedQuantity: "0.75", goneQuantity: "0" }), "1.75");
    assert.equal(returnableQuantity({ receivedQuantity: "3", returnedQuantity: "3", goneQuantity: "0" }), "0");
    assert.equal(returnableQuantity({ receivedQuantity: "0", returnedQuantity: "0", goneQuantity: "0" }), "0");
    assert.equal(returnableQuantity({ receivedQuantity: "10", returnedQuantity: "1", goneQuantity: "7" }), "2");
    assert.equal(returnableQuantity({ receivedQuantity: "10", returnedQuantity: "0", goneQuantity: "10" }), "0");
  });

  test("pieces are taken from where some are free, named by full path", () => {
    const locations = [
      { id: "shelf", parentId: null, name: "Shelf" },
      { id: "bin", parentId: "shelf", name: "Bin 2" },
      { id: "box", parentId: null, name: "Box" }
    ];
    const held = (condition: "NEW" | "USED", quantity: string) => ({ condition, quantity });

    assert.deepEqual(
      getReturnSources(
        [
          { locationId: "bin", availableQuantity: "3", conditions: [held("NEW", "4"), held("USED", "0")] },
          { locationId: "shelf", availableQuantity: "0", conditions: [held("NEW", "2")] },
          { locationId: "box", availableQuantity: "1", conditions: [held("USED", "1")] }
        ],
        locations
      ),
      [
        { locationId: "box", path: "Box", availableQuantity: "1", conditions: [held("USED", "1")] },
        { locationId: "bin", path: "Shelf / Bin 2", availableQuantity: "3", conditions: [held("NEW", "4")] }
      ]
    );
  });

  test("a return says what became of it", () => {
    const row = { quantity: "3", replacement: true, awaitedQuantity: "0", replacedQuantity: "0" };

    assert.equal(getReturnState({ ...row, replacement: false }), "money");
    assert.equal(getReturnState({ ...row, awaitedQuantity: "1", replacedQuantity: "2" }), "awaited");
    assert.equal(getReturnState({ ...row, replacedQuantity: "3" }), "replaced");
    assert.equal(getReturnState({ ...row, replacedQuantity: "2" }), "given-up");
  });
});
