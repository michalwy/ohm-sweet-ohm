import type { StockCondition } from "@/lib/stockConditions";

/** Why something booked on an order stays, and for which part: the refusal's `details`. */
export type UndoRefusalDetails = {
  /** The part's catalog number, or the free-text item's description. */
  item?: string;
  /** The equipment record, by its name and serial number (#895). */
  equipment?: string;
  /** The additional cost's label. */
  cost?: string;
  locationName?: string;
  condition?: StockCondition;
  /** How many pieces have to be there, and how many are. */
  neededQuantity?: string;
  heldQuantity?: string;
};

/**
 * Undoing a delivery (#713, ADR 0052):
 *
 * - `receipt-followed-by-receipt`: the item was received again since; that delivery is undone first.
 * - `receipt-followed-by-cost`: an additional cost was added to the order since; it is removed first.
 * - `receipt-pieces-used`: pieces of the part were taken out of stock since, or sent back.
 * - `receipt-pieces-moved`: fewer pieces than it brought are where it put them, in that condition.
 * - `receipt-equipment-changed`: the state or the quantity of a record it made or added to changed since.
 * - `receipt-cannot-be-undone`: the part's stock no longer follows from its movements.
 *
 * Pieces a started build holds there are `stock-reserved-by-build`, as for any issue.
 *
 * Undoing a return (#748, ADR 0050):
 *
 * - `return-followed-by-receipt`: the item was received again since, a replacement above all; that
 *   delivery is undone first.
 * - `return-followed-by-return`: more of the item was sent back since; that return is undone first.
 * - `return-followed-by-cost`: an additional cost was added to the order since; it is removed first.
 * - `return-pieces-used`: pieces of the part were taken out of stock since.
 * - `return-equipment-changed`: the state or the quantity of the equipment record changed since.
 * - `return-cannot-be-undone`: it was recorded before #748, or the part's stock no longer follows from
 *   its movements.
 *
 * Taking back what was added to equipment after it had been received (#896, ADR 0056):
 *
 * - `added-equipment-changed`: the state or the quantity of a record it made or added to changed since.
 * - `equipment-received-since`: more of the line was received as equipment since; that delivery is undone first.
 *
 * Undoing a delivery, and taking back what was added to equipment (#911):
 *
 * - `equipment-has-files`: a record it would delete has files, which would be lost with it; they are deleted first.
 *
 * Removing an additional cost that was added after a receipt (#714, ADR 0015):
 *
 * - `cost-followed-by-receipt`: more of the order was received since; that delivery is undone first.
 * - `cost-pieces-used`: pieces of a part whose average it raised were taken out of stock since.
 * - `cost-cannot-be-removed`: the part's stock no longer follows from its movements.
 */
export class UndoRefusedError extends Error {
  constructor(
    code:
      | "receipt-followed-by-receipt"
      | "receipt-followed-by-cost"
      | "receipt-pieces-used"
      | "receipt-pieces-moved"
      | "receipt-equipment-changed"
      | "receipt-cannot-be-undone"
      | "return-followed-by-receipt"
      | "return-followed-by-return"
      | "return-followed-by-cost"
      | "return-pieces-used"
      | "return-equipment-changed"
      | "return-cannot-be-undone"
      | "added-equipment-changed"
      | "equipment-received-since"
      | "equipment-has-files"
      | "cost-followed-by-receipt"
      | "cost-pieces-used"
      | "cost-cannot-be-removed",
    readonly details: UndoRefusalDetails
  ) {
    super(code);
    this.name = "UndoRefusedError";
  }
}
