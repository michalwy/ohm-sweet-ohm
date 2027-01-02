import { isEquipmentGone, MAX_WARRANTY_MONTHS } from "@/lib/equipment";
import { returnableQuantity } from "@/lib/purchaseOrderReturns";
import type {
  PurchaseOrderEquipmentPieces,
  PurchaseOrderReturnRecord
} from "@/server/purchase-orders/purchaseOrderMutations";

/**
 * Equipment lines of purchase orders (#895, ADR 0056): what the windows, the API's schemas and the server share.
 * Pure, so unit tests and the browser can load it.
 */

/** What becomes of an equipment line's pieces: a record each, one record with all of them, or more of one there is. */
export const EQUIPMENT_RECORDS_CHOICES = ["EACH", "ONE", "EXISTING"] as const;
export type EquipmentRecordsChoice = (typeof EQUIPMENT_RECORDS_CHOICES)[number];

/** How many records one line of a delivery can make. */
export const MAX_NEW_EQUIPMENT_RECORDS = 50;

/** How a record is named where several of one name may stand together. */
export const equipmentLabel = ({ name, serialNumber }: { name: string; serialNumber: string | null }) =>
  serialNumber ? `${name} (${serialNumber})` : name;

// --- What the order's windows show and send ---

type OrderRecords = {
  equipment: PurchaseOrderEquipmentPieces[];
  returns: Array<Pick<PurchaseOrderReturnRecord, "itemId" | "equipmentId" | "quantity" | "awaitedQuantity" | "undoneAt">>;
};

/** The fields of an equipment line in the receive window. */
export type ReceivedEquipmentTexts = {
  records: EquipmentRecordsChoice;
  /** The record for EXISTING. */
  equipmentId: string;
  /** By the order of the new records; those after the last one are not sent. */
  serialNumbers: string[];
  /** One of the two. */
  warrantyMonths: string;
  warrantyEndsOn: string;
};

/**
 * What the window starts with: more of the record the line names, or of the one pack an earlier delivery of it
 * went into; else a record for each piece.
 */
export function startReceivedEquipment(
  { equipment }: Pick<OrderRecords, "equipment">,
  item: { id: string; equipmentId: string | null; outstandingQuantity: string }
): ReceivedEquipmentTexts {
  const pack = equipment.find(({ itemId, quantity, state }) => itemId === item.id && quantity > 1 && state === "WORKING");
  const equipmentId = item.equipmentId ?? pack?.equipmentId ?? "";
  return {
    records: equipmentId ? "EXISTING" : Number(item.outstandingQuantity) > MAX_NEW_EQUIPMENT_RECORDS ? "ONE" : "EACH",
    equipmentId,
    serialNumbers: [],
    warrantyMonths: "",
    warrantyEndsOn: ""
  };
}

/**
 * The record that what is still to come of an item goes back into by itself: every piece is a replacement for
 * accessories that were returned from it. Null where the receiver says what becomes of them.
 */
export function getReplacedRecord(
  { equipment, returns }: OrderRecords,
  item: { id: string; outstandingQuantity: string }
): { name: string; isReturned: boolean } | null {
  const awaited = returns.filter((row) => row.itemId === item.id && row.undoneAt === null && Number(row.awaitedQuantity) > 0);
  const sum = awaited.reduce((total, row) => total + Number(row.awaitedQuantity), 0);
  const [equipmentId] = new Set(awaited.map((row) => row.equipmentId));
  if (!equipmentId || sum !== Number(item.outstandingQuantity)) return null;
  if (awaited.some((row) => row.equipmentId !== equipmentId)) return null;
  const pieces = equipment.filter((row) => row.equipmentId === equipmentId);
  const state = pieces[0]?.state;
  if (!pieces.some(({ quantity, isNew }) => quantity > 1 || !isNew)) return null;
  if (state !== "WORKING" && state !== "RETURNED") return null;
  return { name: pieces[0]!.equipmentName, isReturned: state === "RETURNED" };
}

/** How many records a line of the window makes of the pieces that are here. */
export const countNewRecords = ({ records }: Pick<ReceivedEquipmentTexts, "records">, pieces: number): number =>
  records === "EACH" ? pieces : records === "ONE" && pieces > 0 ? 1 : 0;

/** `takesLocation`: it makes records, which can be given a place; they may also have none (#908). */
export type ReadReceivedEquipment =
  | { ok: true; equipment: SentEquipment; takesLocation: boolean }
  | { ok: false; code: "too-many-equipment-records" | "equipment-record-required" | "invalid-warranty" };
type SentEquipment = {
  records: EquipmentRecordsChoice;
  equipmentId: string | null;
  serialNumbers: Array<string | null>;
  warrantyMonths: number | null;
  warrantyEndsOn: string | null;
};

/** What is sent of a line's fields for the pieces that are here, or why it would be refused. */
export function readReceivedEquipment(texts: ReceivedEquipmentTexts, pieces: number): ReadReceivedEquipment {
  const count = countNewRecords(texts, pieces);
  if (count > MAX_NEW_EQUIPMENT_RECORDS) return { ok: false, code: "too-many-equipment-records" };
  if (texts.records === "EXISTING" && !texts.equipmentId) return { ok: false, code: "equipment-record-required" };
  const months = count > 0 && texts.warrantyMonths.trim() ? Number(texts.warrantyMonths) : null;
  if (months !== null && !(Number.isInteger(months) && months >= 1 && months <= MAX_WARRANTY_MONTHS)) {
    return { ok: false, code: "invalid-warranty" };
  }
  return {
    ok: true,
    equipment: {
      records: texts.records,
      equipmentId: texts.records === "EXISTING" ? texts.equipmentId : null,
      serialNumbers: Array.from({ length: count }, (_, index) => texts.serialNumbers[index]?.trim() || null),
      warrantyMonths: months,
      warrantyEndsOn: count > 0 && months === null ? texts.warrantyEndsOn || null : null
    },
    takesLocation: count > 0
  };
}

export type ReturnableRecord = { equipmentId: string; name: string; quantity: number };

/** The records an item's pieces can go back from, and how many of them each holds. One that is gone has none. */
export function getReturnableRecords({ equipment, returns }: OrderRecords, itemId: string): ReturnableRecord[] {
  const records = new Map<string, ReturnableRecord>();
  for (const row of equipment) {
    if (row.itemId !== itemId || isEquipmentGone(row.state)) continue;
    const quantity = (records.get(row.equipmentId)?.quantity ?? 0) + row.quantity;
    records.set(row.equipmentId, { equipmentId: row.equipmentId, name: row.equipmentName, quantity });
  }
  for (const row of returns) {
    const record = row.itemId === itemId && row.undoneAt === null && row.equipmentId ? records.get(row.equipmentId) : undefined;
    if (record) record.quantity -= Number(row.quantity);
  }
  return [...records.values()].filter(({ quantity }) => quantity > 0);
}

/**
 * How many received pieces of an item have no record and could get one (#896): all of an Other item's that were
 * not returned, and what the release before received of an equipment line. 0 for a part, and where they are not whole.
 */
export function countPiecesWithoutRecord(
  { equipment, returns }: OrderRecords,
  item: {
    id: string;
    partId: string | null;
    quantity: string;
    receivedQuantity: string;
    returnedQuantity: string;
    goneQuantity: string;
  }
): number {
  if (item.partId !== null || !Number.isInteger(Number(item.quantity))) return 0;
  const inRecords = equipment.reduce((sum, row) => (row.itemId === item.id ? sum + row.quantity : sum), 0);
  const returned = returns.reduce(
    (sum, row) => (row.itemId === item.id && row.undoneAt === null && row.equipmentId ? sum + Number(row.quantity) : sum),
    0
  );
  const pieces = Number(returnableQuantity(item)) - inRecords + returned;
  return Number.isInteger(pieces) && pieces > 0 ? pieces : 0;
}

/** The records that {@link countPiecesWithoutRecord}'s pieces of an item went into afterwards. */
export const getRecordsAddedLater = ({ equipment }: Pick<OrderRecords, "equipment">, itemId: string) =>
  equipment.filter((row) => row.itemId === itemId && row.addedLater);
