import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { readDigiKeyLifecycleStatus } from "../../src/server/integrations/digikeyLifecycle";

/** DigiKey's product status as a part's lifecycle status (#630). */
describe("DigiKey's product status", () => {
  test("the four texts about the manufacturer's production are read", () => {
    const read = (Status: string) => readDigiKeyLifecycleStatus({ ProductStatus: { Id: 0, Status } });

    assert.equal(read("Active"), "ACTIVE");
    assert.equal(read("Not For New Designs"), "NRND");
    assert.equal(read("Last Time Buy"), "LAST_TIME_BUY");
    assert.equal(read("Obsolete"), "OBSOLETE");
    assert.equal(read("  not for  new designs "), "NRND");
  });

  test("a plain text is read like the object of version 4", () => {
    assert.equal(readDigiKeyLifecycleStatus({ ProductStatus: "Obsolete" }), "OBSOLETE");
  });

  test("DigiKey's own offer, any other text and no status are unknown", () => {
    for (const ProductStatus of [
      { Id: 2, Status: "Discontinued at Digi-Key" },
      { Id: 9, Status: "Preliminary" },
      { Id: 9, Status: "Inactive" },
      { Id: 9, Status: "" },
      { Id: 1 },
      { Id: 1, Status: null },
      1,
      null,
      undefined
    ]) {
      assert.equal(readDigiKeyLifecycleStatus({ ProductStatus }), null, JSON.stringify(ProductStatus));
    }

    // Other fields that speak of an end say nothing on their own.
    assert.equal(readDigiKeyLifecycleStatus({ EndOfLife: true, Discontinued: true }), null);
  });
});
