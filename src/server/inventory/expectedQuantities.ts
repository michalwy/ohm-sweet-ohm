import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { numericArray } from "@/server/db/numericArray";

/** What a part has planned and on order, moved by one line of a shopping list or an order. */
export type ExpectedQuantityMove = { partId: string | null; planned?: Prisma.Decimal; onOrder?: Prisma.Decimal };

/**
 * Moves what parts have planned or on order in one statement, whatever the number of lines. The caller
 * holds the parts' locks (`lockPartsInIdOrder`).
 */
export async function moveExpectedQuantities(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  moves: ExpectedQuantityMove[]
): Promise<void> {
  const zero = new Prisma.Decimal(0);
  const byPart = new Map<string, { planned: Prisma.Decimal; onOrder: Prisma.Decimal }>();
  for (const { partId, planned = zero, onOrder = zero } of moves) {
    if (partId === null) continue;
    const sum = byPart.get(partId) ?? { planned: zero, onOrder: zero };
    byPart.set(partId, { planned: sum.planned.plus(planned), onOrder: sum.onOrder.plus(onOrder) });
  }
  const moved = [...byPart].filter(([, sum]) => !sum.planned.isZero() || !sum.onOrder.isZero());
  if (moved.length === 0) return;

  await tx.$executeRaw`
    UPDATE "Part" part
    SET "plannedQty" = part."plannedQty" + change.planned,
        "onOrderQty" = part."onOrderQty" + change."onOrder",
        "updatedAt" = ${new Date()}
    FROM UNNEST(
      ${moved.map(([partId]) => partId)}::text[],
      ${numericArray(moved.map(([, sum]) => sum.planned))},
      ${numericArray(moved.map(([, sum]) => sum.onOrder))}
    ) AS change(id, planned, "onOrder")
    WHERE part.id = change.id AND part."workspaceId" = ${workspaceId}
  `;
}
