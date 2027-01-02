import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { addMonthsToDay, isEquipmentGone, type EquipmentState } from "@/lib/equipment";
import { equipmentLabel, MAX_NEW_EQUIPMENT_RECORDS, type EquipmentRecordsChoice } from "@/lib/orderEquipment";
import { dayToDate, assertDay } from "@/server/currency/exchangeRates";
import { createAscendingIds } from "@/server/db/ascendingIds";
import { assertMovementLocations } from "@/server/inventory/entryMutations";
import { UndoRefusedError } from "@/server/purchase-orders/undoRefusal";

/**
 * What an order does to the records of workshop equipment (#895, ADR 0056): a delivery makes them or adds to
 * them, a return takes pieces out, and undoing either puts them back as they were.
 *
 * Every caller holds the order's lock, and then its parts'. The records are locked here, in id order, before
 * any location, as every other change of a record locks them. Two things keep the order and its records in
 * agreement:
 *
 * - `PurchaseOrderEquipment` says which received pieces are in which record. Its rows stand as long as the
 *   delivery does.
 * - `Equipment.changeCount` counts the changes of a record's state and quantity. What an order does counts as
 *   one and writes down what the record was before it, so it can be undone exactly while the count has not
 *   moved on. Undoing sets the count back too. A change of place does not count.
 */

type Tx = Prisma.TransactionClient;

/** A record before an order changed it, as it is stored (`PurchaseOrderEquipment`, `PurchaseOrderReturn`). */
export type EquipmentBefore = {
  state: EquipmentState;
  quantity: number;
  locationId: string | null;
  lentTo: string | null;
  lentUntil: string | null;
  changeCount: number;
};

const recordSelect = {
  id: true,
  name: true,
  manufacturerId: true,
  model: true,
  category: true,
  manualUrl: true,
  serialNumber: true,
  quantity: true,
  state: true,
  locationId: true,
  lentTo: true,
  lentUntil: true,
  changeCount: true
} satisfies Prisma.EquipmentSelect;

type Held = Prisma.EquipmentGetPayload<{ select: typeof recordSelect }>;

/** The records as they are now, held until the transaction ends. One that is not there is not in the answer. */
async function lockRecords(tx: Tx, workspaceId: string, ids: string[]): Promise<Map<string, Held>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  await tx.$queryRaw`
    SELECT id FROM "Equipment" WHERE "workspaceId" = ${workspaceId} AND id IN (${Prisma.join(unique)}) ORDER BY id FOR UPDATE
  `;
  const rows = await tx.equipment.findMany({ where: { workspaceId, id: { in: unique } }, select: recordSelect });
  return new Map(rows.map((row) => [row.id, row]));
}

const snapshot = ({ state, quantity, locationId, lentTo, lentUntil, changeCount }: Held): EquipmentBefore => ({
  state,
  quantity,
  locationId,
  lentTo,
  lentUntil: lentUntil?.toISOString().slice(0, 10) ?? null,
  changeCount
});

/** Writes the state, quantity and place of records that are there, in one statement whatever their number. */
async function storeRecords(tx: Tx, workspaceId: string, records: Held[]) {
  if (records.length === 0) return;
  await tx.$executeRaw`
    UPDATE "Equipment" record
    SET "state" = change.state::"EquipmentState", "quantity" = change.quantity, "locationId" = change.location_id,
        "lentTo" = change.lent_to, "lentUntil" = change.lent_until::date, "changeCount" = change.change_count,
        "updatedAt" = ${new Date()}
    FROM UNNEST(
      ${records.map(({ id }) => id)}::text[],
      ${records.map(({ state }) => state)}::text[],
      ${records.map(({ quantity }) => quantity)}::int[],
      ${records.map(({ locationId }) => locationId)}::text[],
      ${records.map(({ lentTo }) => lentTo)}::text[],
      ${records.map(({ lentUntil }) => lentUntil?.toISOString().slice(0, 10) ?? null)}::text[],
      ${records.map(({ changeCount }) => changeCount)}::int[]
    ) AS change(id, state, quantity, location_id, lent_to, lent_until, change_count)
    WHERE record.id = change.id AND record."workspaceId" = ${workspaceId}
  `;
}

type HistoryEntry = Omit<Prisma.EquipmentHistoryEntryCreateManyInput, "workspaceId" | "createdByUserId">;

/** What an order changed of a record, for its history. */
function historyOf(before: EquipmentBefore, after: Held, note: string | null = null): HistoryEntry {
  const changesState = before.state !== after.state;
  return {
    equipmentId: after.id,
    ...(changesState && { fromState: before.state, toState: after.state }),
    ...(changesState && after.state === "LENT" && { lentTo: after.lentTo, lentUntil: after.lentUntil }),
    ...(before.locationId !== after.locationId && { fromLocationId: before.locationId, toLocationId: after.locationId }),
    ...(before.quantity !== after.quantity && { fromQuantity: before.quantity, toQuantity: after.quantity }),
    note
  };
}

// --- Ordering ---

/** An item of an order as it is sent: with either of the two it is an equipment line (#895). */
export type EquipmentLineInput = {
  isEquipment?: boolean | null;
  /** The record that more is bought of. */
  equipmentId?: string | null;
};

export type EquipmentNames = Map<string, { name: string; state: EquipmentState }>;

/** The records that lines to be added name, for {@link readEquipmentLine}. */
export async function readEquipmentNames(
  db: Tx,
  workspaceId: string,
  lines: EquipmentLineInput[]
): Promise<EquipmentNames> {
  const ids = lines.flatMap(({ equipmentId }) => equipmentId || []);
  if (ids.length === 0) return new Map();
  const rows = await db.equipment.findMany({
    where: { workspaceId, id: { in: ids } },
    select: { id: true, name: true, state: true }
  });
  return new Map(rows.map((row) => [row.id, row]));
}

/**
 * What is stored of a new line's kind, and the name it has: its own, else its record's. The name is kept as
 * that of an Other item, which is what the release before reads.
 */
export function readEquipmentLine(
  line: EquipmentLineInput & { partId?: string | null; description?: string | null },
  names: EquipmentNames
) {
  const equipmentId = line.equipmentId || null;
  const isEquipment = line.isEquipment || equipmentId !== null;
  if (!isEquipment) return { isEquipment, equipmentId, description: line.description };
  if (line.partId || (equipmentId && line.isEquipment === false)) throw new Error("invalid-equipment-item");
  const record = equipmentId ? names.get(equipmentId) : null;
  if (record === undefined) throw new Error("equipment-not-found");
  if (record && isEquipmentGone(record.state)) throw new Error("equipment-is-gone");
  return { isEquipment, equipmentId, description: line.description?.trim() || record?.name };
}

const ONE = new Prisma.Decimal(1);
/** Of a share or a rate; far finer than the 4 decimals of a price. */
const PRECISION = 12;

// --- Receiving ---

/** What the receiver said of an equipment line's records. */
export type ReceivedEquipmentInput = {
  /** Left out: more of the record that `equipmentId` or the line names, else a record for each piece. */
  records?: EquipmentRecordsChoice | null;
  /** Another record than the line's for EXISTING. */
  equipmentId?: string | null;
  /** Of the new records, in the order they are made; an empty one leaves a record without. */
  serialNumbers?: Array<string | null> | null;
  /** Counted from the day of the delivery; or its last day. For every new record. */
  warrantyMonths?: number | null;
  warrantyEndsOn?: string | null;
};

type ReceivedLot = {
  /** Null for pieces received before deliveries were kept (#896). */
  receiptLineId: string | null;
  /** The return whose replacements these are; null for ordered pieces. */
  returnId: string | null;
  quantity: Prisma.Decimal;
  covered: Prisma.Decimal;
  gone: Prisma.Decimal;
  /** The day they arrived, `YYYY-MM-DD`. */
  day: string;
  /** That day's rate for the order's currency; null where that is the primary one. Asked only where it counts. */
  getRate: () => Prisma.Decimal | null;
};

export type ReceivedEquipmentItem = {
  item: { id: string; description: string | null; equipmentId: string | null };
  input: ReceivedEquipmentInput;
  /** Where the new records are; null while that is not known. */
  locationId: string | null;
  /** Oldest first. */
  lots: ReceivedLot[];
  /** They were received without a record (#896); then ONE is one record for all the deliveries. */
  addedLater?: boolean;
};

type Pieces = Omit<Prisma.PurchaseOrderEquipmentCreateManyInput, "workspaceId">;

export type EquipmentPlan = {
  created: Array<Omit<Prisma.EquipmentCreateManyInput, "workspaceId"> & { id: string }>;
  joined: Held[];
  history: HistoryEntry[];
  pieces: Pieces[];
  /** The locations it puts records in. One without a location gets none (the owner, 2027-01-02, #908). */
  locationIds: string[];
};

/**
 * Works out what a delivery's equipment becomes, and refuses what cannot be; writes nothing. Pieces that were
 * gone when the delivery was entered become nothing (#789). A replacement goes back into the record it was
 * returned from where that holds several pieces; for a device it is a new record that names the returned one.
 */
export async function planReceivedEquipment(
  tx: Tx,
  input: {
    workspaceId: string;
    order: { supplierId: string; orderNumber: string | null };
    items: ReceivedEquipmentItem[];
  }
): Promise<EquipmentPlan> {
  const { workspaceId } = input;
  const plan: EquipmentPlan = { created: [], joined: [], history: [], pieces: [], locationIds: [] };
  const sources = await readReplacedRecords(tx, input);
  const chosen = new Map(
    input.items.map(({ item, input: { records, equipmentId } }) => {
      const named = equipmentId || item.equipmentId;
      if (equipmentId && records && records !== "EXISTING") throw new Error("invalid-equipment-records");
      if (records === "EXISTING" && !named) throw new Error("equipment-record-required");
      return [item.id, (records ?? (named ? "EXISTING" : "EACH")) === "EXISTING" ? named : null];
    })
  );
  const held = await lockRecords(tx, workspaceId, [
    ...[...chosen.values()].filter((id) => id !== null),
    ...[...sources.values()].map(({ equipmentId }) => equipmentId)
  ]);
  const joined = new Set<Held>();
  // Enough for every line, so that the records stand in the order of the delivery.
  const mostNewRecords = input.items.flatMap(({ lots }) =>
    lots.map(({ quantity }) => Math.min(quantity.toNumber(), MAX_NEW_EQUIPMENT_RECORDS))
  );
  const newIds = createAscendingIds(mostNewRecords.reduce((sum, count) => sum + count, 0));

  for (const received of input.items) {
    const { item, input: details } = received;
    const target = chosen.get(item.id) ?? null;
    const record = target && held.get(target);
    if (target && !record) throw new Error("equipment-not-found");
    const serialNumbers = (details.serialNumbers ?? []).map((serial) => serial?.replace(/\s+/g, " ").trim() || null);
    const hasWarranty = Boolean(details.warrantyMonths || details.warrantyEndsOn);
    let onlyRecord: EquipmentPlan["created"][number] | null = null;
    let newRecords = 0;
    let takesLocation = false;

    for (const lot of received.lots) {
      const here = lot.quantity.minus(lot.gone).toNumber();
      if (here === 0) continue;
      const source = lot.returnId === null ? undefined : sources.get(lot.returnId);
      const replaced = source && held.get(source.equipmentId);
      const share = lot.covered.equals(lot.quantity) ? ONE : lot.covered.div(lot.quantity);
      const pieces = {
        purchaseOrderItemId: item.id,
        receiptLineId: lot.receiptLineId,
        // A replacement costs what the piece it is for did, whatever day it comes on (ADR 0050).
        exchangeRate: source ? source.exchangeRate : lot.getRate(),
        priceShare: share.mul(source?.priceShare ?? ONE).toDecimalPlaces(PRECISION),
        addedLater: received.addedLater ?? false
      };

      const goesBack = source?.holdsSeveral && replaced && (replaced.state === "WORKING" || replaced.state === "RETURNED");
      // For the replacement of a device, the line's record is no answer: only one that is asked for now.
      const joins = goesBack ? replaced : replaced && details.records !== "EXISTING" ? null : (record ?? null);
      if (joins) {
        const before = snapshot(joins);
        if (joins.state === "RETURNED" && goesBack) {
          Object.assign(joins, { state: "WORKING", quantity: here, locationId: received.locationId });
          takesLocation = true;
        } else {
          if (isEquipmentGone(joins.state)) throw new Error("equipment-is-gone");
          if (joins.state !== "WORKING") throw new Error("equipment-not-working");
          joins.quantity += here;
        }
        joins.changeCount += 1;
        joined.add(joins);
        plan.history.push(historyOf(before, joins));
        plan.pieces.push({ ...pieces, equipmentId: joins.id, quantity: here, equipmentBefore: before });
        continue;
      }

      const together = details.records === "ONE";
      if (together && onlyRecord && !replaced) {
        // A later delivery of the same pack: it joins what the first one made, so each can be undone.
        const before = newRecordBefore(onlyRecord);
        onlyRecord.quantity = before.quantity + here;
        onlyRecord.changeCount = before.changeCount + 1;
        plan.history.push({ equipmentId: onlyRecord.id, fromQuantity: before.quantity, toQuantity: onlyRecord.quantity });
        plan.pieces.push({ ...pieces, equipmentId: onlyRecord.id, quantity: here, equipmentBefore: before });
        continue;
      }

      takesLocation = true;
      const count = together ? 1 : here;
      if (newRecords + count > MAX_NEW_EQUIPMENT_RECORDS) throw new Error("too-many-equipment-records");
      for (const [index, id] of newIds.splice(0, count).entries()) {
        const quantity = together ? here : 1;
        const created = {
          id,
          name: replaced?.name ?? item.description!.replace(/\s+/g, " "),
          manufacturerId: replaced?.manufacturerId ?? null,
          model: replaced?.model ?? null,
          category: replaced?.category ?? null,
          manualUrl: replaced?.manualUrl ?? null,
          serialNumber: serialNumbers[newRecords] ?? null,
          quantity,
          locationId: received.locationId,
          warrantyEndsOn: readWarranty(details, lot.day),
          supplierId: input.order.supplierId,
          purchasedOn: dayToDate(lot.day),
          purchaseOrderNumber: input.order.orderNumber,
          // More pieces than were awaited replace nothing.
          replacesId: replaced && (together || lot.covered.greaterThan(index)) ? replaced.id : null
        };
        plan.created.push(created);
        if (together && received.addedLater) onlyRecord ??= created;
        plan.history.push({ equipmentId: id, toState: "WORKING", toLocationId: received.locationId, toQuantity: quantity });
        plan.pieces.push({ ...pieces, equipmentId: id, quantity });
        newRecords += 1;
      }
    }

    if (serialNumbers.slice(newRecords).some(Boolean)) throw new Error("invalid-serial-numbers");
    if (hasWarranty && newRecords === 0) throw new Error("invalid-warranty");
    if (takesLocation && received.locationId) plan.locationIds.push(received.locationId);
  }
  if ([...joined].some(({ quantity }) => quantity > MAX_QUANTITY)) throw new Error("invalid-quantity");
  plan.joined = [...joined];
  return plan;
}

/** What a record that is being made is so far. */
const newRecordBefore = ({ quantity, locationId, changeCount }: EquipmentPlan["created"][number]): EquipmentBefore => ({
  state: "WORKING",
  quantity: quantity ?? 1,
  locationId: locationId ?? null,
  lentTo: null,
  lentUntil: null,
  changeCount: changeCount ?? 0
});

/** What PostgreSQL's INTEGER holds. */
const MAX_QUANTITY = 2_147_483_647;

/** A quantity of equipment: whole pieces. */
export function assertEquipmentQuantity(quantity: Prisma.Decimal) {
  if (!quantity.isInteger()) throw new Error("fractional-quantity-not-allowed");
  if (quantity.greaterThan(MAX_QUANTITY)) throw new Error("invalid-quantity");
}

function readWarranty({ warrantyMonths, warrantyEndsOn }: ReceivedEquipmentInput, day: string): Date | null {
  if (warrantyMonths && warrantyEndsOn) throw new Error("invalid-warranty");
  if (warrantyMonths) return dayToDate(addMonthsToDay(day, warrantyMonths));
  if (!warrantyEndsOn) return null;
  assertDay(warrantyEndsOn);
  return dayToDate(warrantyEndsOn);
}

type ReplacedRecord = {
  equipmentId: string;
  /** Whether it is one of small alike accessories and not a device: then the replacements go back into it. */
  holdsSeveral: boolean;
  /** What the returned pieces had cost: of several deliveries, on average. */
  exchangeRate: Prisma.Decimal | null;
  priceShare: Prisma.Decimal;
};

/** By return, the record its pieces were in. A return of pieces without a record is not in the answer. */
async function readReplacedRecords(
  tx: Tx,
  { workspaceId, items }: { workspaceId: string; items: ReceivedEquipmentItem[] }
): Promise<Map<string, ReplacedRecord>> {
  const returnIds = items.flatMap(({ lots }) => lots.flatMap(({ returnId }) => returnId ?? []));
  if (returnIds.length === 0) return new Map();
  const returns = await tx.purchaseOrderReturn.findMany({
    where: { workspaceId, id: { in: returnIds }, equipmentId: { not: null } },
    select: { id: true, equipmentId: true, purchaseOrderItemId: true }
  });
  const rows = await tx.purchaseOrderEquipment.findMany({
    where: { workspaceId, equipmentId: { in: returns.map((row) => row.equipmentId!) } },
    select: {
      equipmentId: true,
      purchaseOrderItemId: true,
      quantity: true,
      equipmentBefore: true,
      exchangeRate: true,
      priceShare: true
    }
  });
  return new Map(
    returns.map((row) => {
      const inRecord = rows.filter(({ equipmentId }) => equipmentId === row.equipmentId);
      const own = inRecord.filter(({ purchaseOrderItemId }) => purchaseOrderItemId === row.purchaseOrderItemId);
      const count = own.reduce((sum, { quantity }) => sum + quantity, 0);
      const average = (valueOf: (piece: (typeof own)[number]) => Prisma.Decimal) =>
        own.reduce((sum, piece) => sum.plus(valueOf(piece).mul(piece.quantity)), new Prisma.Decimal(0)).div(count || 1);
      return [
        row.id,
        {
          equipmentId: row.equipmentId!,
          holdsSeveral: inRecord.some(({ quantity, equipmentBefore }) => quantity > 1 || equipmentBefore !== null),
          exchangeRate: own.every(({ exchangeRate }) => exchangeRate !== null)
            ? average(({ exchangeRate }) => exchangeRate!).toDecimalPlaces(PRECISION)
            : null,
          priceShare: own.length > 0 ? average(({ priceShare }) => priceShare) : ONE
        }
      ];
    })
  );
}

/** Writes what {@link planReceivedEquipment} worked out, once the delivery's own lines are there. */
export async function writeReceivedEquipment(
  tx: Tx,
  { workspaceId, userId }: { workspaceId: string; userId: string },
  plan: EquipmentPlan
) {
  if (plan.created.length > 0) {
    await tx.equipment.createMany({ data: plan.created.map((record) => ({ ...record, workspaceId })) });
  }
  await storeRecords(tx, workspaceId, plan.joined);
  if (plan.history.length > 0) await writeHistory(tx, { workspaceId, userId }, plan.history);
  if (plan.pieces.length > 0) {
    const ids = createAscendingIds(plan.pieces.length);
    await tx.purchaseOrderEquipment.createMany({
      data: plan.pieces.map((pieces, index) => ({ ...pieces, id: ids[index]!, workspaceId }))
    });
  }
}

const writeHistory = (tx: Tx, { workspaceId, userId }: { workspaceId: string; userId: string }, entries: HistoryEntry[]) =>
  tx.equipmentHistoryEntry.createMany({
    data: entries.map((entry) => ({ ...entry, workspaceId, createdByUserId: userId }))
  });

// --- Taking back ---

/**
 * Takes received pieces out of their records again: one made for them goes, and one they joined is what it was
 * before. Refused as soon as the state or the quantity of any of them changed since (that it was moved does not
 * matter), and while one that would go has files.
 */
export async function takeBackEquipment(
  tx: Tx,
  input: {
    workspaceId: string;
    userId: string;
    where: Prisma.PurchaseOrderEquipmentWhereInput;
    refusal?: "receipt-equipment-changed" | "added-equipment-changed";
  }
) {
  const { workspaceId, where } = input;
  const rows = await tx.purchaseOrderEquipment.findMany({
    where: { workspaceId, ...where },
    select: {
      id: true,
      equipmentId: true,
      equipmentBefore: true,
      purchaseOrderItem: { select: { description: true } }
    }
  });
  const held = await lockRecords(tx, workspaceId, rows.map(({ equipmentId }) => equipmentId));
  const beforeOf = (row: (typeof rows)[number]) => row.equipmentBefore as EquipmentBefore | null;
  // The last change first. Pieces that made their record come last of it.
  const order = (row: (typeof rows)[number]) => beforeOf(row)?.changeCount ?? -1;

  const removed: string[] = [];
  const restored = new Map<string, { at: EquipmentBefore; record: Held }>();
  for (const row of [...rows].sort((a, b) => order(b) - order(a))) {
    const record = held.get(row.equipmentId)!;
    const before = beforeOf(row);
    if (record.changeCount !== (before ? before.changeCount + 1 : 0)) {
      throw new UndoRefusedError(input.refusal ?? "receipt-equipment-changed", {
        item: row.purchaseOrderItem.description ?? "",
        equipment: equipmentLabel(record)
      });
    }
    if (!before) {
      removed.push(record.id);
      restored.delete(record.id);
      continue;
    }
    if (!restored.has(record.id)) restored.set(record.id, { at: snapshot(record), record });
    putBack(record, before);
  }

  // Their files would go with them, and nobody said so (#911). The records are locked, so none is added meanwhile.
  const kept = await tx.storedFile.findFirst({
    where: { workspaceId, equipmentId: { in: removed } },
    orderBy: [{ equipmentId: "asc" }],
    select: { equipmentId: true }
  });
  if (kept) {
    throw new UndoRefusedError("equipment-has-files", {
      item: rows.find(({ equipmentId }) => equipmentId === kept.equipmentId)?.purchaseOrderItem.description ?? "",
      equipment: equipmentLabel(held.get(kept.equipmentId!)!)
    });
  }

  if (removed.length > 0) await tx.equipment.deleteMany({ where: { workspaceId, id: { in: removed } } });
  const changed = [...restored.values()];
  await storeRecords(tx, workspaceId, changed.map(({ record }) => record));
  if (changed.length > 0) await writeHistory(tx, input, changed.map(({ at, record }) => historyOf(at, record)));
  await tx.purchaseOrderEquipment.deleteMany({ where: { workspaceId, id: { in: rows.map(({ id }) => id) } } });
}

/** Sets a record to what it was. It stays where it is now, unless it had left the workshop or leaves it again. */
function putBack(record: Held, before: EquipmentBefore) {
  const cameOrWent = isEquipmentGone(record.state) !== isEquipmentGone(before.state);
  Object.assign(record, {
    state: before.state,
    quantity: before.quantity,
    lentTo: before.lentTo,
    lentUntil: before.lentUntil ? dayToDate(before.lentUntil) : null,
    changeCount: before.changeCount,
    ...(cameOrWent && { locationId: before.locationId })
  });
}

// --- Returns ---

/**
 * Takes returned pieces out of the record they are in, and answers what the return keeps of it: null for pieces
 * that have none. A record whose every piece goes back is RETURNED; of any other the quantity goes down.
 */
export async function returnEquipment(
  tx: Tx,
  input: {
    workspaceId: string;
    userId: string;
    itemId: string;
    quantity: Prisma.Decimal;
    /** How many of the item's pieces came and were not returned or gone. */
    returnable: Prisma.Decimal;
    equipmentId: string | null;
    reason: string | null;
  }
): Promise<{ equipmentId: string; equipmentBefore: EquipmentBefore } | null> {
  const { workspaceId, itemId } = input;
  assertEquipmentQuantity(input.quantity);
  const quantity = input.quantity.toNumber();
  const inRecords = await getPiecesInRecords(tx, { workspaceId, itemId });

  let equipmentId = input.equipmentId;
  if (equipmentId === null) {
    const recorded = [...inRecords.values()].reduce((sum, pieces) => sum + pieces, 0);
    if (input.returnable.minus(recorded).greaterThanOrEqualTo(quantity)) return null;
    const candidates = [...inRecords].filter(([, pieces]) => pieces > 0);
    if (candidates.length !== 1) throw new Error("equipment-record-required");
    equipmentId = candidates[0]![0];
  }
  const pieces = inRecords.get(equipmentId) ?? 0;
  const record = pieces > 0 ? (await lockRecords(tx, workspaceId, [equipmentId])).get(equipmentId) : undefined;
  if (!record) throw new Error("equipment-not-on-item");
  if (isEquipmentGone(record.state)) throw new Error("equipment-is-gone");
  if (quantity > pieces || quantity > record.quantity) throw new Error("return-exceeds-equipment");

  const before = snapshot(record);
  if (quantity === record.quantity) {
    Object.assign(record, { state: "RETURNED", locationId: null, lentTo: null, lentUntil: null });
  } else {
    record.quantity -= quantity;
  }
  record.changeCount += 1;
  await storeRecords(tx, workspaceId, [record]);
  await writeHistory(tx, input, [historyOf(before, record, input.reason)]);
  return { equipmentId, equipmentBefore: before };
}

/** By record, how many of an item's pieces are in it: what its deliveries put there, less what was returned. */
async function getPiecesInRecords(tx: Tx, { workspaceId, itemId }: { workspaceId: string; itemId: string }) {
  const received = await tx.purchaseOrderEquipment.findMany({
    where: { workspaceId, purchaseOrderItemId: itemId },
    select: { equipmentId: true, quantity: true }
  });
  const returned = await tx.purchaseOrderReturn.findMany({
    where: { workspaceId, purchaseOrderItemId: itemId, undoneAt: null, equipmentId: { not: null } },
    select: { equipmentId: true, quantity: true }
  });
  const pieces = new Map<string, number>();
  const add = (id: string, quantity: number) => pieces.set(id, (pieces.get(id) ?? 0) + quantity);
  for (const row of received) add(row.equipmentId, row.quantity);
  for (const row of returned) add(row.equipmentId!, -row.quantity.toNumber());
  return pieces;
}

/** Puts a record back to what it was before a return. Refused once its state or quantity changed since. */
export async function undoEquipmentReturn(
  tx: Tx,
  input: { workspaceId: string; userId: string; equipmentId: string; before: EquipmentBefore; item: string }
) {
  const { workspaceId, equipmentId, before, item } = input;
  const record = (await lockRecords(tx, workspaceId, [equipmentId])).get(equipmentId);
  if (!record) throw new UndoRefusedError("return-cannot-be-undone", { item });
  if (record.changeCount !== before.changeCount + 1) {
    throw new UndoRefusedError("return-equipment-changed", { item, equipment: equipmentLabel(record) });
  }
  const at = snapshot(record);
  putBack(record, before);
  // Its old place may have been archived meanwhile.
  if (record.locationId && record.locationId !== at.locationId) {
    await assertMovementLocations(tx, { workspaceId, locationIds: [record.locationId] });
  }
  await storeRecords(tx, workspaceId, [record]);
  await writeHistory(tx, input, [historyOf(at, record)]);
}
