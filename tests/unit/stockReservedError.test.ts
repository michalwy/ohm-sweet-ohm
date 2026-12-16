import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { errorStatusForCode } from "../../src/server/api/errorStatus";
import { formatStockReservedMessage } from "../../src/lib/stockReservedMessage";
import {
  formatBuildLabel,
  StockReservedByBuildError
} from "../../src/server/inventory/stockReservedError";

/** #409: a refusal to take reserved stock names the free quantity and the builds holding the rest. */
describe("stock-reserved-by-build", () => {
  const error = new StockReservedByBuildError({
    partId: "part-1",
    catalogNumber: "RES-10K",
    locationId: "loc-a",
    locationName: "Drawer A",
    requestedQuantity: "6",
    freeQuantity: "1",
    builds: [
      { buildId: "b1", label: formatBuildLabel({ designName: "Board", revisionNumber: 1, targetQuantity: 2 }), quantity: "4" },
      { buildId: "b2", label: formatBuildLabel({ designName: "Amp", revisionNumber: 3, targetQuantity: 1 }), quantity: "1" }
    ]
  });

  test("is a domain code the actions and the API pass on, with string details", () => {
    assert.equal(error.message, "stock-reserved-by-build");
    assert.equal(error.code, "stock-reserved-by-build");
    assert.equal(errorStatusForCode(error.code), 409);
    assert.deepEqual(error.details, {
      partId: "part-1",
      catalogNumber: "RES-10K",
      locationId: "loc-a",
      locationName: "Drawer A",
      requestedQuantity: "6",
      freeQuantity: "1",
      buildIds: "b1,b2",
      builds: "Board r1 ×2 (4), Amp r3 ×1 (1)"
    });
  });

  test("fills the copy template", () => {
    assert.equal(
      formatStockReservedMessage(
        "Only {free} of {part} free at {location}; the rest is reserved by {builds}. Needs {requested}.",
        error.details
      ),
      "Only 1 of RES-10K free at Drawer A; the rest is reserved by Board r1 ×2 (4), Amp r3 ×1 (1). Needs 6."
    );
    assert.equal(formatStockReservedMessage("Only {free} free.", undefined), "Only 0 free.");
  });
});
