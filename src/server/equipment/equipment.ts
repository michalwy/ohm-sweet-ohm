import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { sortInnerListRows, type SortValue } from "@/app/inner-list-layout";
import {
  addMonthsToDay,
  EQUIPMENT_STATES,
  GONE_EQUIPMENT_STATES,
  isEquipmentGone,
  warrantySoonRange,
  type EquipmentOptionalField,
  type EquipmentSortField,
  type EquipmentState
} from "@/lib/equipment";
import { getLocationSubtreeIds } from "@/lib/locationTree";
import { UNIT_AMOUNT_DECIMALS } from "@/lib/unitAmount";
import { readWebLink } from "@/lib/webLink";
import { assertDay, calendarDay, dayToDate } from "@/server/currency/exchangeRates";
import { formatUnitDecimal } from "@/server/currency/unitAmounts";
import { readWorkspace, workspaceDb } from "@/server/db/prisma";
import { readFileFacts, readFirstFiles, type FileFacts } from "@/server/equipment/equipmentFiles";
import { readOrderPurchases, type OrderPurchases } from "@/server/equipment/orderPurchases";
import { assertMovementLocations } from "@/server/inventory/entryMutations";
import { buildStorageLocationPaths, getStorageLocations } from "@/server/inventory/locationMutations";
import { parseDecimalInput } from "@/server/numbers";
import { ensureOrganizationWithRole, ORGANIZATION_ROLE_MANUFACTURER } from "@/server/organizations/organizations";
import { taxFactor } from "@/server/purchase-orders/itemPricing";
import { parseTaxRate } from "@/server/purchase-orders/purchaseOrderMutations";
import { decodeListCursor, encodeListCursor, getListPageSize, type ListPage } from "@/server/pagination";

/**
 * Workshop equipment (#893, ADR 0056): its records and the history of their state, location and quantity.
 * Permissions are the callers' (`executeOperation`).
 *
 * A change locks the record's row first and a location's second, so two changes of one record follow each
 * other. Its location is locked as a stock movement locks it (`assertMovementLocations`), so archiving or
 * deleting one (`locationMutations.ts`) and moving equipment into it never both succeed.
 */

const equipmentSelect = {
  id: true,
  name: true,
  manufacturerId: true,
  manufacturer: { select: { name: true } },
  model: true,
  category: true,
  serialNumber: true,
  quantity: true,
  state: true,
  lentTo: true,
  lentUntil: true,
  locationId: true,
  warrantyEndsOn: true,
  manualUrl: true,
  notes: true,
  supplierId: true,
  supplier: { select: { name: true } },
  purchasedOn: true,
  purchasePrice: true,
  purchaseNetPrice: true,
  purchaseGrossPrice: true,
  purchaseTaxRate: true,
  purchaseCurrency: true,
  purchaseOrderNumber: true,
  createdAt: true,
  updatedAt: true
} satisfies Prisma.EquipmentSelect;

/** The records it was sent for, and those that were sent for it (#895). */
const replacementSelect = { select: { id: true, name: true, serialNumber: true } };

type EquipmentRow = Prisma.EquipmentGetPayload<{ select: typeof equipmentSelect }>;
export type EquipmentRecord = ReturnType<typeof toRecord>;

const toDay = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;
const toDate = (day: string | null) => (day ? readDay(day) : null);

function readDay(day: string) {
  assertDay(day);
  return dayToDate(day);
}

/** What an optional text field keeps: trimmed, null when nothing is left; undefined when it was not sent. */
const readText = (typed: string | null | undefined) => (typed === undefined ? undefined : typed?.trim() || null);
/** One line, as names are kept: repeated spaces become one. */
const readLine = (typed: string | null | undefined) => readText(typed?.replace(/\s+/g, " ") ?? typed);

/**
 * The purchase: that of the order whose delivery made the record (#895), else what was typed. An amount typed
 * before net and gross were told apart is `unmarkedPrice`. So is one that is neither of the two beside it: the
 * release between #893 and #895 writes it alone.
 */
function purchaseOf(row: EquipmentRow, purchases: OrderPurchases) {
  const madeIt = purchases.get(row.id)?.madeIt;
  const { purchasePrice: typed, purchaseNetPrice: net, purchaseGrossPrice: gross } = row;
  const isMarked = typed !== null && net !== null && gross !== null && (typed.equals(net) || typed.equals(gross));
  return {
    supplierId: row.supplierId,
    supplierName: row.supplier?.name ?? null,
    purchasedOn: toDay(row.purchasedOn),
    netPrice: madeIt ? madeIt.netPrice : isMarked ? formatUnitDecimal(net) : null,
    grossPrice: madeIt ? madeIt.grossPrice : isMarked ? formatUnitDecimal(gross) : null,
    taxRate: isMarked ? (row.purchaseTaxRate?.toString() ?? null) : null,
    unmarkedPrice: isMarked ? null : (typed?.toString() ?? null),
    currency: madeIt ? madeIt.currency : row.purchaseCurrency,
    netPricePrimary: madeIt?.netPricePrimary ?? null,
    grossPricePrimary: madeIt?.grossPricePrimary ?? null,
    orderNumber: madeIt ? madeIt.orderNumber : row.purchaseOrderNumber,
    purchaseOrderId: madeIt?.purchaseOrderId ?? null
  };
}

/** What of a record is not in its own row (#895, #911). */
type Beside = { purchases: OrderPurchases; files: FileFacts };

async function readBeside(db: Prisma.TransactionClient, workspaceId: string, ids: string[]): Promise<Beside> {
  return {
    purchases: await readOrderPurchases(db, workspaceId, ids),
    files: await readFileFacts(db, workspaceId, ids)
  };
}

function toRecord(
  row: EquipmentRow,
  paths: Map<string, string>,
  { purchases, files }: Beside = { purchases: new Map(), files: new Map() }
) {
  const purchase = purchaseOf(row, purchases);

  return {
    id: row.id,
    name: row.name,
    manufacturerId: row.manufacturerId,
    manufacturerName: row.manufacturer?.name ?? null,
    model: row.model,
    category: row.category,
    serialNumber: row.serialNumber,
    quantity: row.quantity,
    state: row.state,
    lentTo: row.lentTo,
    lentUntil: toDay(row.lentUntil),
    locationId: row.locationId,
    locationPath: pathOf(paths, row.locationId),
    warrantyEndsOn: toDay(row.warrantyEndsOn),
    manualUrl: row.manualUrl,
    notes: row.notes,
    purchase: Object.values(purchase).some((value) => value !== null) ? purchase : null,
    fileCount: files.get(row.id)?.fileCount ?? 0,
    mainPictureId: files.get(row.id)?.mainPictureId ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  };
}

const pathOf = (paths: Map<string, string>, locationId: string | null) =>
  locationId ? (paths.get(locationId) ?? null) : null;

export type EquipmentFilters = {
  searchQuery?: string | null;
  states?: EquipmentState[];
  category?: string | null;
  locationId?: string | null;
  includeSublocations?: boolean;
  warrantyEndsBefore?: string | null;
  /** Today, where only what has a warranty ending soon is asked for (#894); what is gone is never among it. */
  warrantyEndsSoonAsOf?: string | null;
  /** Only what has nothing in these fields. */
  without?: EquipmentOptionalField[];
};

type OffsetCursor = { offset: number };
type NameCursor = { name: string; id: string };

export async function listEquipment(
  input: EquipmentFilters & {
    workspaceId: string;
    cursor?: string | null;
    pageSize?: number | null;
    sortBy?: EquipmentSortField | null;
    sortDir?: "asc" | "desc";
  }
): Promise<ListPage<EquipmentRecord>> {
  const { workspaceId, sortDir = "asc" } = input;
  const limit = getListPageSize(input.pageSize);
  const after = decodeListCursor<NameCursor>(input.cursor);
  const beyond = sortDir === "asc" ? "gt" : "lt";

  const { sortBy } = input;
  if (sortBy && sortBy !== "name") return listEquipmentSorted({ ...input, sortBy, sortDir, limit });

  return readWorkspace(workspaceId, async (db) => {
    const locations = await getStorageLocations(workspaceId, db);
    const where = { AND: [{ workspaceId }, ...filterClauses(input, locations)] };
    const totalCount = await db.equipment.count({ where: { workspaceId } });
    const filteredCount = await db.equipment.count({ where });
    const rows = await db.equipment.findMany({
      where: after
        ? { AND: [where, { OR: [{ name: { [beyond]: after.name } }, { name: after.name, id: { [beyond]: after.id } }] }] }
        : where,
      orderBy: [{ name: sortDir }, { id: sortDir }],
      take: limit + 1,
      select: equipmentSelect
    });

    const paths = buildStorageLocationPaths(locations);
    const shown = rows.slice(0, limit);
    const beside = await readBeside(db, workspaceId, shown.map(({ id }) => id));
    const items = shown.map((row) => toRecord(row, paths, beside));
    const last = items.at(-1);
    return {
      items,
      nextCursor: rows.length > limit && last ? encodeListCursor<NameCursor>({ name: last.name, id: last.id }) : null,
      totalCount,
      filteredCount
    };
  });
}

const SORT_VALUES: Record<EquipmentSortField, (record: EquipmentRecord) => SortValue> = {
  name: (record) => record.name,
  category: (record) => record.category,
  manufacturer: (record) => record.manufacturerName,
  model: (record) => record.model,
  serialNumber: (record) => record.serialNumber,
  quantity: (record) => record.quantity,
  state: (record) => EQUIPMENT_STATES.indexOf(record.state),
  lentTo: (record) => record.lentTo,
  lentUntil: (record) => record.lentUntil,
  location: (record) => record.locationPath,
  warrantyEndsOn: (record) => record.warrantyEndsOn,
  supplier: (record) => record.purchase?.supplierName,
  purchasedOn: (record) => record.purchase?.purchasedOn,
  orderNumber: (record) => record.purchase?.orderNumber,
  createdAt: (record) => record.createdAt
};

/**
 * The list in another order than by name (#894). All matching records are read and sorted here, because a
 * location's path is not in the database and most of these fields may be empty; a workshop has hundreds of
 * tools, not the tens of thousands a stock of parts may have.
 */
async function listEquipmentSorted(
  input: EquipmentFilters & {
    workspaceId: string;
    cursor?: string | null;
    sortBy: EquipmentSortField;
    sortDir: "asc" | "desc";
    limit: number;
  }
): Promise<ListPage<EquipmentRecord>> {
  const { workspaceId, sortBy, limit } = input;
  return readWorkspace(workspaceId, async (db) => {
    const locations = await getStorageLocations(workspaceId, db);
    const rows = await db.equipment.findMany({
      where: { AND: [{ workspaceId }, ...filterClauses(input, locations)] },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: equipmentSelect
    });
    const paths = buildStorageLocationPaths(locations);

    // The supplier, the day and the order's number are the record's own also where an order made it; what it
    // cost is worked out for the page that is shown.
    const sorted = sortInnerListRows(
      rows.map((row) => ({ row, record: toRecord(row, paths) })),
      [{ id: sortBy, sortBy: ({ record }: { record: EquipmentRecord }) => SORT_VALUES[sortBy](record) }],
      [{ id: sortBy, desc: input.sortDir === "desc" }]
    );
    const end = (decodeListCursor<OffsetCursor>(input.cursor)?.offset ?? 0) + limit;
    const shown = sorted.slice(end - limit, end);
    const beside = await readBeside(db, workspaceId, shown.map(({ row }) => row.id));

    return {
      items: shown.map(({ row }) => toRecord(row, paths, beside)),
      nextCursor: sorted.length > end ? encodeListCursor<OffsetCursor>({ offset: end }) : null,
      totalCount: await db.equipment.count({ where: { workspaceId } }),
      filteredCount: rows.length
    };
  });
}

/** A warranty that ends soon, of equipment that is still here: the one rule of the menu's number and the filter (#894). */
function warrantySoonClause(today: string): Prisma.EquipmentWhereInput {
  const { from, to } = warrantySoonRange(today);
  return { warrantyEndsOn: { gte: readDay(from), lte: readDay(to) }, state: { notIn: [...GONE_EQUIPMENT_STATES] } };
}

/** How many records have a warranty that ends soon. `today` is the person's own day. */
export async function countWarrantiesEndingSoon({ workspaceId, today }: { workspaceId: string; today: string }) {
  assertDay(today);
  return workspaceDb(workspaceId).equipment.count({ where: { workspaceId, ...warrantySoonClause(today) } });
}

/** All equipment kept in a location, by name (#894). */
export async function getEquipmentAtLocation(input: {
  workspaceId: string;
  locationId: string;
  includeSublocations?: boolean;
}): Promise<EquipmentRecord[]> {
  const { workspaceId } = input;
  return readWorkspace(workspaceId, async (db) => {
    const locations = await getStorageLocations(workspaceId, db);
    const rows = await db.equipment.findMany({
      where: { AND: [{ workspaceId }, ...filterClauses({ ...input, states: [...EQUIPMENT_STATES] }, locations)] },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: equipmentSelect
    });
    const paths = buildStorageLocationPaths(locations);
    const beside = await readBeside(db, workspaceId, rows.map(({ id }) => id));
    return rows.map((row) => toRecord(row, paths, beside));
  });
}

/** Names the form suggests: the categories in use, each once however its letters are written, and the manufacturers. */
export async function getEquipmentNames(workspaceId: string): Promise<{ categories: string[]; manufacturers: string[] }> {
  return readWorkspace(workspaceId, async (db) => {
    const used = await db.equipment.findMany({
      where: { workspaceId, category: { not: null } },
      distinct: ["category"],
      orderBy: { category: "asc" },
      select: { category: true }
    });
    const manufacturers = await db.organization.findMany({
      where: { workspaceId, isInternal: false, roles: { some: { role: ORGANIZATION_ROLE_MANUFACTURER } } },
      orderBy: { name: "asc" },
      select: { name: true }
    });
    const categories = new Map(used.map(({ category }) => [category!.toLowerCase(), category!]));

    return {
      categories: [...categories.values()].sort((a, b) => a.localeCompare(b, "en")),
      manufacturers: manufacturers.map(({ name }) => name)
    };
  });
}

function filterClauses(
  input: EquipmentFilters,
  locations: Array<{ id: string; parentId: string | null }>
): Prisma.EquipmentWhereInput[] {
  const clauses: Prisma.EquipmentWhereInput[] = [
    input.states ? { state: { in: input.states } } : { state: { notIn: [...GONE_EQUIPMENT_STATES] } }
  ];
  const text = input.searchQuery?.trim();
  if (text) {
    const contains = { contains: text, mode: "insensitive" as const };
    clauses.push({
      OR: [
        { name: contains },
        { manufacturer: { name: contains } },
        { model: contains },
        { serialNumber: contains },
        { category: contains },
        { notes: contains }
      ]
    });
  }
  const category = readLine(input.category);
  if (category) {
    // Compared as a pattern (ILIKE), in which these three would stand for other characters.
    clauses.push({ category: { equals: category.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" } });
  }
  if (input.locationId) {
    if (!locations.some(({ id }) => id === input.locationId)) throw new Error("location-not-found");
    clauses.push({
      locationId: {
        in: input.includeSublocations ? getLocationSubtreeIds(locations, input.locationId) : [input.locationId]
      }
    });
  }
  if (input.warrantyEndsBefore) {
    clauses.push({ warrantyEndsOn: { lt: readDay(input.warrantyEndsBefore) } });
  }
  if (input.warrantyEndsSoonAsOf) {
    assertDay(input.warrantyEndsSoonAsOf);
    clauses.push(warrantySoonClause(input.warrantyEndsSoonAsOf));
  }
  for (const field of input.without ?? []) clauses.push({ [field]: null });
  return clauses;
}

/**
 * What an order's windows offer to add pieces to: what works and has no serial number, since one with a number
 * is a single device. The order itself takes any record that works.
 */
export async function getEquipmentToAddTo(workspaceId: string) {
  return readWorkspace(workspaceId, async (db) => {
    const locations = await getStorageLocations(workspaceId, db);
    const rows = await db.equipment.findMany({
      where: { workspaceId, state: "WORKING", serialNumber: null },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true, name: true, quantity: true, locationId: true }
    });
    const paths = buildStorageLocationPaths(locations);
    return rows.map(({ locationId, ...row }) => ({ ...row, locationPath: pathOf(paths, locationId) }));
  });
}

/** One record as the operations return it. */
export async function getEquipment(input: { workspaceId: string; id: string }): Promise<EquipmentRecord> {
  return readWorkspace(input.workspaceId, async (db) => {
    const row = await db.equipment.findFirst({ where: input, select: equipmentSelect });
    if (!row) throw new Error("equipment-not-found");

    const paths = buildStorageLocationPaths(await getStorageLocations(input.workspaceId, db));
    return toRecord(row, paths, await readBeside(db, input.workspaceId, [row.id]));
  });
}

/** One record with its whole history, newest first: by the day it happened, then by when it was entered. */
export async function getEquipmentWithHistory(input: { workspaceId: string; id: string }) {
  return readWorkspace(input.workspaceId, async (db) => {
    const row = await db.equipment.findFirst({
      where: input,
      select: {
        ...equipmentSelect,
        replaces: replacementSelect,
        replacedBy: { ...replacementSelect, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
        history: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          include: { createdByUser: { select: { name: true } } }
        }
      }
    });
    if (!row) throw new Error("equipment-not-found");

    const { history, replaces, replacedBy, ...equipment } = row;
    const beside = await readBeside(db, input.workspaceId, [row.id]);
    const paths = buildStorageLocationPaths(await getStorageLocations(input.workspaceId, db));
    const entries = history.map((entry) => ({
      id: entry.id,
      happenedOn: toDay(entry.occurredOn),
      recordedAt: entry.createdAt.toISOString(),
      authorName: entry.createdByUser?.name ?? null,
      fromState: entry.fromState,
      toState: entry.toState,
      lentTo: entry.lentTo,
      lentUntil: toDay(entry.lentUntil),
      fromLocationId: entry.fromLocationId,
      fromLocationPath: pathOf(paths, entry.fromLocationId),
      toLocationId: entry.toLocationId,
      toLocationPath: pathOf(paths, entry.toLocationId),
      fromQuantity: entry.fromQuantity,
      toQuantity: entry.toQuantity,
      note: entry.note
    }));
    const dayOf = (entry: (typeof entries)[number]) => entry.happenedOn ?? entry.recordedAt.slice(0, 10);

    return {
      equipment: toRecord(equipment, paths, beside),
      /** What of it came on orders, oldest first. */
      orders: beside.purchases.get(row.id)?.all ?? [],
      replaces,
      replacedBy,
      files: await readFirstFiles(db, { workspaceId: input.workspaceId, equipmentId: row.id }),
      // Sorting is stable: entries of one day stay in the order they were entered.
      history: entries.sort((a, b) => dayOf(b).localeCompare(dayOf(a)))
    };
  });
}

type PurchaseInput = {
  supplierId?: string | null;
  purchasedOn?: string | null;
  /** One of the two; the other follows from the tax rate. */
  netPrice?: string | null;
  grossPrice?: string | null;
  /** Left out for a price that is new: the supplier's default, else the workspace's, else none. */
  taxRate?: string | null;
  currency?: string | null;
  orderNumber?: string | null;
};

/** What create and update share: a field that is undefined was not sent. */
export type EquipmentFields = {
  manufacturerName?: string | null;
  model?: string | null;
  category?: string | null;
  serialNumber?: string | null;
  quantity?: number;
  locationId?: string | null;
  warrantyEndsOn?: string | null;
  warrantyMonths?: number;
  manualUrl?: string | null;
  notes?: string | null;
  purchase?: PurchaseInput | null;
};

type StoredPurchase = Pick<
  EquipmentRow,
  | "supplierId"
  | "purchasedOn"
  | "purchasePrice"
  | "purchaseNetPrice"
  | "purchaseGrossPrice"
  | "purchaseTaxRate"
  | "purchaseCurrency"
  | "purchaseOrderNumber"
>;

const NO_PRICE = { purchasePrice: null, purchaseNetPrice: null, purchaseGrossPrice: null, purchaseTaxRate: null };
const NO_PURCHASE: StoredPurchase = {
  supplierId: null,
  purchasedOn: null,
  ...NO_PRICE,
  purchaseCurrency: null,
  purchaseOrderNumber: null
};

function readPurchase(
  sent: PurchaseInput | null | undefined,
  stored: StoredPurchase,
  defaultTaxRate: Prisma.Decimal | null
): StoredPurchase {
  if (sent === null) return NO_PURCHASE;

  const purchase = Object.fromEntries(
    Object.keys(NO_PURCHASE).map((key) => [key, stored[key as keyof StoredPurchase]])
  ) as StoredPurchase;
  if (!sent) return purchase;
  if (sent.supplierId !== undefined) purchase.supplierId = readText(sent.supplierId) ?? null;
  if (sent.purchasedOn !== undefined) purchase.purchasedOn = toDate(sent.purchasedOn);
  if (sent.orderNumber !== undefined) purchase.purchaseOrderNumber = readLine(sent.orderNumber) ?? null;
  if (sent.currency !== undefined) purchase.purchaseCurrency = sent.currency;
  Object.assign(purchase, readPrice(sent, stored, defaultTaxRate));
  if (purchase.purchasePrice && !purchase.purchaseCurrency) throw new Error("purchase-currency-required");
  if (purchase.purchaseCurrency && !purchase.purchasePrice) throw new Error("purchase-price-required");
  return purchase;
}

/**
 * The price's columns, where anything of it was sent: net or gross as typed, and the other one worked out with
 * the tax rate, as on an order (ADR 0015). A new tax rate alone keeps the one that was typed.
 */
function readPrice(
  sent: PurchaseInput,
  stored: StoredPurchase,
  defaultTaxRate: Prisma.Decimal | null
): Partial<StoredPurchase> {
  const { netPrice, grossPrice } = sent;
  if (netPrice === undefined && grossPrice === undefined && sent.taxRate === undefined) return {};
  const [net, gross] = [readText(netPrice), readText(grossPrice)];
  if (net && gross) throw new Error("invalid-net-and-gross-amounts");

  let typed: { basis: "net" | "gross"; amount: Prisma.Decimal };
  if (net || gross) {
    const amount = parseDecimalInput((net || gross)!, "invalid-purchase-price", UNIT_AMOUNT_DECIMALS);
    if (amount.isNegative()) throw new Error("invalid-purchase-price");
    typed = { basis: gross ? "gross" : "net", amount };
  } else if (netPrice !== undefined || grossPrice !== undefined) {
    return NO_PRICE;
  } else if (stored.purchasePrice && stored.purchaseNetPrice && stored.purchaseGrossPrice) {
    typed = {
      basis: stored.purchasePrice.equals(stored.purchaseNetPrice) ? "net" : "gross",
      amount: stored.purchasePrice
    };
  } else {
    throw new Error("purchase-price-required");
  }

  const taxRate =
    sent.taxRate === undefined ? (stored.purchaseTaxRate ?? defaultTaxRate) : sent.taxRate ? parseTaxRate(sent.taxRate) : null;
  const factor = taxFactor(taxRate ?? new Prisma.Decimal(0));
  const { basis, amount } = typed;
  return {
    purchasePrice: amount,
    purchaseNetPrice: basis === "net" ? amount : amount.div(factor).toDecimalPlaces(UNIT_AMOUNT_DECIMALS),
    purchaseGrossPrice: basis === "gross" ? amount : amount.mul(factor).toDecimalPlaces(UNIT_AMOUNT_DECIMALS),
    purchaseTaxRate: taxRate
  };
}

/** The tax rate of a price for which none is given: the supplier's default, else the workspace's (ADR 0015). */
async function getDefaultTaxRate(workspaceId: string, sent: EquipmentFields, stored: StoredPurchase) {
  if (!sent.purchase?.netPrice && !sent.purchase?.grossPrice) return null;
  const db = workspaceDb(workspaceId);
  const supplierId = sent.purchase.supplierId === undefined ? stored.supplierId : readText(sent.purchase.supplierId);
  const supplier = supplierId
    ? await db.organization.findFirst({ where: { id: supplierId, workspaceId }, select: { defaultTaxRate: true } })
    : null;
  if (supplier?.defaultTaxRate) return supplier.defaultTaxRate;
  const workspace = await db.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { defaultTaxRate: true }
  });
  return workspace.defaultTaxRate;
}

/** The fields without a history, as they are to be stored beside `stored`; the manufacturer is by its name. */
function readDetails(
  sent: EquipmentFields & { name?: string },
  stored: StoredPurchase,
  defaultTaxRate: Prisma.Decimal | null
) {
  const name = readLine(sent.name);
  if (name === null) throw new Error("equipment-name-required");
  const manualLink = readText(sent.manualUrl);
  const manualUrl = manualLink ? readWebLink(manualLink) : manualLink;
  if (manualLink && !manualUrl) throw new Error("invalid-manual-url");

  const purchase = readPurchase(sent.purchase, stored, defaultTaxRate);

  return {
    name,
    model: readLine(sent.model),
    category: readLine(sent.category),
    serialNumber: readLine(sent.serialNumber),
    notes: readText(sent.notes),
    manualUrl,
    warrantyEndsOn: readWarranty(sent, purchase.purchasedOn),
    ...purchase
  };
}

/** Only the end is kept: a date typed later for the purchase does not move it. */
function readWarranty(sent: EquipmentFields, purchasedOn: Date | null): Date | null | undefined {
  if (sent.warrantyMonths === undefined) {
    return sent.warrantyEndsOn === undefined ? undefined : toDate(sent.warrantyEndsOn);
  }
  if (sent.warrantyEndsOn) throw new Error("invalid-warranty");
  const from = toDay(purchasedOn);
  if (!from) throw new Error("purchase-date-required");
  return dayToDate(addMonthsToDay(from, sent.warrantyMonths));
}

/** The manufacturer's id for a name: undefined when it was not sent, null when it is cleared. */
async function findManufacturer(workspaceId: string, typed: string | null | undefined) {
  const name = readLine(typed);
  if (!name) return name;
  return (await ensureOrganizationWithRole({ workspaceId, name, role: ORGANIZATION_ROLE_MANUFACTURER })).id;
}

/**
 * The organizations a record is about to name, held so that none is deleted before the change commits
 * (`deleteOrganizationForWorkspace` locks the row and then counts the equipment).
 */
async function assertOrganizations(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  { manufacturerId, supplierId }: { manufacturerId?: string | null; supplierId?: string | null }
) {
  const ids = [...new Set([manufacturerId, supplierId].filter((id) => id != null))];
  if (ids.length === 0) return;

  const found = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Organization"
    WHERE "workspaceId" = ${workspaceId} AND NOT "isInternal" AND id IN (${Prisma.join(ids)})
    ORDER BY id
    FOR SHARE
  `;
  const has = (id: string | null | undefined) => id == null || found.some((organization) => organization.id === id);
  if (!has(supplierId)) throw new Error("supplier-not-found");
  if (!has(manufacturerId)) throw new Error("manufacturer-not-found");
}

export async function createEquipment(
  input: EquipmentFields & { workspaceId: string; userId: string; name: string }
): Promise<{ id: string }> {
  const { workspaceId } = input;
  const details = readDetails(input, NO_PURCHASE, await getDefaultTaxRate(workspaceId, input, NO_PURCHASE));
  const locationId = readText(input.locationId) ?? null;
  const quantity = input.quantity ?? 1;
  const manufacturerId = await findManufacturer(workspaceId, input.manufacturerName);

  return workspaceDb(workspaceId).$transaction(async (tx) => {
    await assertOrganizations(tx, workspaceId, { manufacturerId, supplierId: details.supplierId });
    await assertMovementLocations(tx, { workspaceId, locationIds: locationId ? [locationId] : [] });

    return tx.equipment.create({
      data: {
        ...details,
        name: details.name!,
        workspaceId,
        manufacturerId,
        quantity,
        locationId,
        history: {
          create: {
            workspaceId,
            toState: "WORKING",
            toLocationId: locationId,
            toQuantity: quantity,
            createdByUserId: input.userId
          }
        }
      },
      select: { id: true }
    });
  });
}

/** The record as it is now, held until the change of it commits. */
async function lockEquipment(tx: Prisma.TransactionClient, input: { workspaceId: string; id: string }) {
  const { id, workspaceId } = input;
  await tx.$queryRaw`
    SELECT id FROM "Equipment" WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE
  `;
  const current = await tx.equipment.findFirst({ where: { id, workspaceId }, select: equipmentSelect });
  if (!current) throw new Error("equipment-not-found");
  return current;
}

export async function updateEquipment(
  input: EquipmentFields & {
    workspaceId: string;
    userId: string;
    id: string;
    name?: string;
    changeNote?: string | null;
  }
): Promise<void> {
  const { workspaceId, id } = input;
  const note = readText(input.changeNote) ?? null;
  // Checked before the manufacturer may be created, so that a change that is refused leaves nothing behind.
  const { defaultTaxRate } = await assertUpdatable(input);
  const manufacturerId = await findManufacturer(workspaceId, input.manufacturerName);

  await workspaceDb(workspaceId).$transaction(async (tx) => {
    const current = await lockEquipment(tx, input);
    const details = readDetails(input, current, defaultTaxRate);
    if (input.purchase !== undefined) await assertOwnPurchase(tx, input);
    const locationId = readText(input.locationId) ?? (input.locationId === undefined ? current.locationId : null);
    const quantity = input.quantity ?? current.quantity;
    const moves = locationId !== current.locationId;
    const counts = quantity !== current.quantity;

    if (note && !moves && !counts) throw new Error("note-without-change");
    if (moves && locationId) {
      if (isEquipmentGone(current.state)) throw new Error("equipment-is-gone");
      await assertMovementLocations(tx, { workspaceId, locationIds: [locationId] });
    }
    await assertOrganizations(tx, workspaceId, {
      manufacturerId,
      supplierId: details.supplierId === current.supplierId ? null : details.supplierId
    });

    await tx.equipment.update({
      where: { id },
      data: {
        ...details,
        manufacturerId,
        quantity,
        locationId,
        ...(counts && { changeCount: { increment: 1 } })
      }
    });
    if (moves || counts) {
      await tx.equipmentHistoryEntry.create({
        data: {
          workspaceId,
          equipmentId: id,
          ...(moves && { fromLocationId: current.locationId, toLocationId: locationId }),
          ...(counts && { fromQuantity: current.quantity, toQuantity: quantity }),
          note,
          createdByUserId: input.userId
        }
      });
    }
  });
}

async function assertUpdatable(input: EquipmentFields & { workspaceId: string; id: string; name?: string }) {
  const { workspaceId, id } = input;
  const stored = await workspaceDb(workspaceId).equipment.findFirst({
    where: { id, workspaceId },
    select: equipmentSelect
  });
  if (!stored) throw new Error("equipment-not-found");
  const defaultTaxRate = await getDefaultTaxRate(workspaceId, input, stored);
  readDetails(input, stored, defaultTaxRate);
  if (input.purchase !== undefined) await assertOwnPurchase(workspaceDb(workspaceId), input);
  return { defaultTaxRate };
}

/** A record that an order made has the order's purchase, and none is typed for it (#895). */
async function assertOwnPurchase(
  db: Pick<Prisma.TransactionClient, "purchaseOrderEquipment">,
  { workspaceId, id }: { workspaceId: string; id: string }
) {
  const made = await db.purchaseOrderEquipment.findFirst({
    where: { workspaceId, equipmentId: id, equipmentBefore: { equals: Prisma.DbNull } },
    select: { id: true }
  });
  if (made) throw new Error("purchase-from-order");
}

const HALF_DAY_MS = 12 * 60 * 60 * 1000;
const FOURTEEN_HOURS_MS = 14 * 60 * 60 * 1000;

export async function changeEquipmentState(input: {
  workspaceId: string;
  userId: string;
  id: string;
  state: Exclude<EquipmentState, "RETURNED">;
  lentTo?: string | null;
  lentUntil?: string | null;
  happenedOn?: string | null;
  changeNote?: string | null;
}): Promise<void> {
  const { workspaceId, id, state } = input;
  const lentTo = readLine(input.lentTo) ?? null;
  const lentUntil = input.lentUntil ?? null;
  const happenedOn = input.happenedOn ?? null;
  const [lentUntilDate, occurredOn] = [toDate(lentUntil), toDate(happenedOn)];
  // The caller's own day is not known here: it is at most fourteen hours ahead of UTC and twelve behind.
  const now = Date.now();
  if (happenedOn && happenedOn > calendarDay(new Date(now + FOURTEEN_HOURS_MS))) {
    throw new Error("invalid-date-in-future");
  }
  if (state === "LENT") {
    if (!lentTo) throw new Error("lent-to-required");
    if (lentUntil && lentUntil < (happenedOn ?? calendarDay(new Date(now - HALF_DAY_MS)))) {
      throw new Error("invalid-lent-until");
    }
  } else if (lentTo || lentUntil) {
    throw new Error("invalid-lent-details");
  }

  await workspaceDb(workspaceId).$transaction(async (tx) => {
    const current = await lockEquipment(tx, input);
    if (current.state === "RETURNED") throw new Error("equipment-returned");
    const lendsAnew = state === "LENT" && (lentTo !== current.lentTo || lentUntil !== toDay(current.lentUntil));
    if (state === current.state && !lendsAnew) throw new Error("equipment-already-in-state");

    const leaves = isEquipmentGone(state) && current.locationId !== null;
    const lent = { lentTo, lentUntil: lentUntilDate };
    await tx.equipment.update({
      where: { id },
      data: { state, ...lent, ...(leaves && { locationId: null }), changeCount: { increment: 1 } }
    });
    await tx.equipmentHistoryEntry.create({
      data: {
        workspaceId,
        equipmentId: id,
        fromState: current.state,
        toState: state,
        ...lent,
        ...(leaves && { fromLocationId: current.locationId }),
        note: readText(input.changeNote) ?? null,
        occurredOn,
        createdByUserId: input.userId
      }
    });
  });
}

/** Deletes a record with its history and its files: the database takes both along. */
export async function deleteEquipment({ workspaceId, id }: { workspaceId: string; id: string }): Promise<void> {
  await workspaceDb(workspaceId).$transaction(async (tx) => {
    await lockEquipment(tx, { workspaceId, id });
    // Its order would say that pieces are in a record that is not there (#895).
    if (await tx.purchaseOrderEquipment.findFirst({ where: { workspaceId, equipmentId: id }, select: { id: true } })) {
      throw new Error("equipment-from-order");
    }
    await tx.equipment.delete({ where: { id } });
  });
}
