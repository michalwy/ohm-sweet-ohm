import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Prisma } from "@/generated/prisma/client";
import { findUnrecordedLots } from "@/server/purchase-orders/unrecordedPieces";

const day = (number: number) => new Date(Date.UTC(2026, 0, number));
const decimal = (value: number) => new Prisma.Decimal(value);

type Line = { id: string; quantity: number; on: number; arrived?: number; covered?: number; gone?: number; returnId?: string };
type Return = { id: string; quantity: number; on: number };

/** `[delivery line, pieces without a record, the day they arrived, the day their price is of]` of each. */
function find(item: {
  ordered: number;
  received?: number;
  lines: Line[];
  returns?: Return[];
  recorded?: Array<{ receiptLineId: string | null; quantity: number }>;
}) {
  const lots = findUnrecordedLots({
    quantity: decimal(item.ordered),
    receivedQuantity: decimal(item.received ?? item.lines.reduce((sum, { quantity }) => sum + quantity, 0)),
    fallbackDate: day(31),
    lines: item.lines.map((line) => ({
      id: line.id,
      purchaseOrderReturnId: line.returnId ?? null,
      quantity: decimal(line.quantity),
      coveredQuantity: decimal(line.covered ?? line.quantity),
      goneQuantity: decimal(line.gone ?? 0),
      receipt: { createdAt: day(line.on), receivedAt: line.arrived ? day(line.arrived) : null }
    })),
    returns: (item.returns ?? []).map((row) => ({ id: row.id, quantity: decimal(row.quantity), createdAt: day(row.on) })),
    recorded: item.recorded ?? []
  });
  return lots.map((lot) => [lot.receiptLineId, lot.free.toNumber(), lot.arrivedAt.getUTCDate(), lot.pricedAt.getUTCDate()]);
}

describe("findUnrecordedLots (#896)", () => {
  const two: Line[] = [{ id: "second", quantity: 3, on: 9, arrived: 4 }, { id: "first", quantity: 2, on: 5 }];

  test("each delivery's pieces, in the order of entry, on the day they arrived", () => {
    assert.deepEqual(find({ ordered: 5, lines: two }), [["first", 2, 5, 5], ["second", 3, 4, 4]]);
  });

  test("not those that are gone or in a record", () => {
    const recorded = [{ receiptLineId: "first", quantity: 1 }, { receiptLineId: "first", quantity: 1 }];
    assert.deepEqual(find({ ordered: 5, lines: two, recorded }), [["second", 3, 4, 4]]);
    assert.deepEqual(find({ ordered: 3, lines: [{ id: "old", quantity: 3, gone: 2, on: 5 }] }), [["old", 1, 5, 5]]);
    assert.deepEqual(find({ ordered: 3, lines: [{ id: "old", quantity: 3, gone: 3, on: 5 }] }), []);
  });

  test("a return takes the oldest pieces that were there, and its replacement costs what they did", () => {
    const returns = [{ id: "return", quantity: 1, on: 6 }];
    assert.deepEqual(find({ ordered: 5, lines: two, returns }), [["first", 1, 5, 5], ["second", 3, 4, 4]]);
    const lines: Line[] = [...two, { id: "replacement", quantity: 1, on: 12, returnId: "return" }];
    assert.deepEqual(find({ ordered: 5, lines, returns }), [
      ["first", 1, 5, 5],
      ["second", 3, 4, 4],
      ["replacement", 1, 12, 5]
    ]);
    // Everything of the first went back before the second came.
    assert.deepEqual(find({ ordered: 5, lines: two, returns: [{ id: "return", quantity: 2, on: 6 }] }), [["second", 3, 4, 4]]);
  });

  test("pieces received before deliveries were kept come first, on the order's day", () => {
    assert.deepEqual(find({ ordered: 5, received: 4, lines: [{ id: "kept", quantity: 1, on: 9 }] }), [
      [null, 3, 31, 31],
      ["kept", 1, 9, 9]
    ]);
    const recorded = [{ receiptLineId: null, quantity: 2 }];
    assert.deepEqual(find({ ordered: 2, received: 2, lines: [], recorded }), []);
  });
});
