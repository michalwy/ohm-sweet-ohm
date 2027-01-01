import { Prisma } from "@/generated/prisma/client";

/** Pieces of one delivery that have no record. */
export type UnrecordedLot = {
  /** Null for pieces received before deliveries were kept (ADR 0052). */
  receiptLineId: string | null;
  /** The return that they came for. */
  returnId: string | null;
  /** All the pieces of the delivery, and how many of them the order waited for. */
  quantity: Prisma.Decimal;
  covered: Prisma.Decimal;
  /** How many have no record and were not returned. */
  free: Prisma.Decimal;
  arrivedAt: Date;
  /** When the pieces that these replace arrived: a replacement costs what they did (ADR 0050). */
  pricedAt: Date;
};

type ReceivedLine = {
  id: string;
  purchaseOrderReturnId: string | null;
  quantity: Prisma.Decimal;
  coveredQuantity: Prisma.Decimal;
  goneQuantity: Prisma.Decimal;
  receipt: { createdAt: Date; receivedAt: Date | null };
};

const ZERO = new Prisma.Decimal(0);
const sumOf = (quantities: Prisma.Decimal[]) => quantities.reduce((sum, quantity) => sum.plus(quantity), ZERO);

/**
 * Finds an item's received pieces without a record, oldest delivery first. Which pieces went back is not
 * known, so a return takes the oldest that were there when it was booked.
 */
export function findUnrecordedLots(item: {
  quantity: Prisma.Decimal;
  receivedQuantity: Prisma.Decimal;
  /** The day of pieces that no delivery names. */
  fallbackDate: Date;
  /** Of the deliveries that stand. */
  lines: ReceivedLine[];
  /** Returns that stand, of pieces without a record. */
  returns: Array<{ id: string; quantity: Prisma.Decimal; createdAt: Date }>;
  /** What is in records, by delivery line. */
  recorded: Array<{ receiptLineId: string | null; quantity: number }>;
}): UnrecordedLot[] {
  const recordedOf = (lineId: string | null) =>
    sumOf(item.recorded.filter((row) => row.receiptLineId === lineId).map((row) => new Prisma.Decimal(row.quantity)));
  const byEntry = [...item.lines].sort(
    (a, b) => a.receipt.createdAt.getTime() - b.receipt.createdAt.getTime() || (a.id < b.id ? -1 : 1)
  );
  const lots: Array<UnrecordedLot & { enteredAt: Date }> = byEntry.map((line) => {
    const arrivedAt = line.receipt.receivedAt ?? line.receipt.createdAt;
    return {
      receiptLineId: line.id,
      returnId: line.purchaseOrderReturnId,
      quantity: line.quantity,
      covered: line.coveredQuantity,
      free: line.quantity.minus(line.goneQuantity).minus(recordedOf(line.id)),
      arrivedAt,
      pricedAt: arrivedAt,
      enteredAt: line.receipt.createdAt
    };
  });
  const unnamed = item.receivedQuantity.minus(sumOf(item.lines.map(({ quantity }) => quantity)));
  if (unnamed.greaterThan(0)) {
    lots.unshift({
      receiptLineId: null,
      returnId: null,
      quantity: unnamed,
      covered: Prisma.Decimal.min(unnamed, item.quantity),
      free: unnamed.minus(recordedOf(null)),
      arrivedAt: item.fallbackDate,
      pricedAt: item.fallbackDate,
      enteredAt: new Date(0)
    });
  }

  for (const row of [...item.returns].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    let left = row.quantity;
    let pricedAt: Date | null = null;
    for (const lot of lots) {
      if (lot.enteredAt > row.createdAt || left.isZero()) continue;
      const taken = Prisma.Decimal.min(left, lot.free);
      if (taken.lessThanOrEqualTo(0)) continue;
      lot.free = lot.free.minus(taken);
      left = left.minus(taken);
      pricedAt ??= lot.pricedAt;
    }
    for (const lot of lots) if (lot.returnId === row.id && pricedAt) lot.pricedAt = pricedAt;
  }

  return lots
    .filter(({ free }) => free.greaterThan(0))
    .map(({ receiptLineId, returnId, quantity, covered, free, arrivedAt, pricedAt }) => ({
      receiptLineId,
      returnId,
      quantity,
      covered,
      free,
      arrivedAt,
      pricedAt
    }));
}
