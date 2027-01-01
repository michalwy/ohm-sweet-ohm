import {
  addMonthsToDay,
  isEquipmentGone,
  MAX_WARRANTY_MONTHS,
  type EquipmentState,
  type SETTABLE_EQUIPMENT_STATES
} from "@/lib/equipment";

/**
 * What the two windows of the Equipment page hold, and what they send (#894). Pure, so unit tests reach it. What
 * is wrong with a value is for the server to say; here is only what it cannot know: which field a code is about,
 * and the months of a warranty, which the form turns into its last day.
 */

type Purchase = {
  supplierId: string | null;
  supplierName: string | null;
  purchasedOn: string | null;
  netPrice: string | null;
  grossPrice: string | null;
  taxRate: string | null;
  /** Typed before net and gross were told apart. */
  unmarkedPrice: string | null;
  currency: string | null;
  orderNumber: string | null;
};

type PriceMode = "net" | "gross";
/** How a price is typed when nobody says otherwise (ADR 0015): a supplier's defaults, else the workspace's. */
export type PriceDefaults = { currency: string; priceMode: PriceMode; taxRate: string | null };

/** The record as the form needs it. */
export type EditedEquipment = {
  name: string;
  manufacturerName: string | null;
  model: string | null;
  category: string | null;
  serialNumber: string | null;
  quantity: number;
  state: EquipmentState;
  lentTo: string | null;
  lentUntil: string | null;
  locationId: string | null;
  warrantyEndsOn: string | null;
  manualUrl: string | null;
  notes: string | null;
  purchase: Purchase | null;
};

export type EquipmentForm = {
  name: string;
  manufacturerName: string;
  model: string;
  category: string;
  serialNumber: string;
  quantity: string;
  locationId: string;
  supplierId: string;
  purchasedOn: string;
  price: string;
  /** Empty for a price of which nobody said whether it is net or gross (#895). */
  priceMode: PriceMode | "";
  taxRate: string;
  currency: string;
  orderNumber: string;
  /** Typed in place of the last day, which then follows it and the day of the purchase. Never sent. */
  warrantyMonths: string;
  warrantyEndsOn: string;
  manualUrl: string;
  notes: string;
  changeNote: string;
};

export function openEquipmentForm(record: EditedEquipment | null, defaults: PriceDefaults): EquipmentForm {
  const purchase = record?.purchase;
  const { priceMode } = defaults;
  const marked = (priceMode === "gross" ? purchase?.grossPrice : purchase?.netPrice) ?? null;
  return {
    name: record?.name ?? "",
    manufacturerName: record?.manufacturerName ?? "",
    model: record?.model ?? "",
    category: record?.category ?? "",
    serialNumber: record?.serialNumber ?? "",
    quantity: String(record?.quantity ?? 1),
    locationId: record?.locationId ?? "",
    supplierId: purchase?.supplierId ?? "",
    purchasedOn: purchase?.purchasedOn ?? "",
    price: marked ?? purchase?.unmarkedPrice ?? "",
    priceMode: purchase?.unmarkedPrice ? "" : priceMode,
    taxRate: (marked === null ? defaults.taxRate : purchase?.taxRate) ?? "",
    currency: purchase?.currency ?? defaults.currency,
    orderNumber: purchase?.orderNumber ?? "",
    warrantyMonths: "",
    warrantyEndsOn: record?.warrantyEndsOn ?? "",
    manualUrl: record?.manualUrl ?? "",
    notes: record?.notes ?? "",
    changeNote: ""
  };
}

/** Whole months, as many as the operations take; null for anything else. */
function readMonths(typed: string): number | null {
  const months = /^\d{1,3}$/.test(typed.trim()) ? Number(typed) : 0;
  return months >= 1 && months <= MAX_WARRANTY_MONTHS ? months : null;
}

/** Months typed for the warranty move its last day, and so does the day of the purchase while they stand there. */
export function changeEquipmentForm(form: EquipmentForm, changed: Partial<EquipmentForm>): EquipmentForm {
  const next = { ...form, ...changed };
  if (changed.warrantyEndsOn !== undefined) return { ...next, warrantyMonths: "" };

  const months = readMonths(next.warrantyMonths);
  return months && next.purchasedOn && (changed.warrantyMonths !== undefined || changed.purchasedOn !== undefined)
    ? { ...next, warrantyEndsOn: addMonthsToDay(next.purchasedOn, months) }
    : next;
}

/** A supplier's defaults, for a price that is not typed yet. */
export function fillPriceDefaults(form: EquipmentForm, supplier: Partial<PriceDefaults>): EquipmentForm {
  if (form.price.trim()) return form;
  const given = Object.entries(supplier).filter(([, value]) => value !== null && value !== undefined);
  return { ...form, ...Object.fromEntries(given) };
}

const text = (typed: string) => typed.trim() || null;

function readFields(form: EquipmentForm) {
  const price = text(form.price);
  return {
    name: form.name.trim(),
    manufacturerName: text(form.manufacturerName),
    model: text(form.model),
    category: text(form.category),
    serialNumber: text(form.serialNumber),
    quantity: Number(form.quantity.trim()),
    locationId: text(form.locationId),
    warrantyEndsOn: text(form.warrantyEndsOn),
    manualUrl: text(form.manualUrl),
    notes: text(form.notes),
    purchase: {
      supplierId: text(form.supplierId),
      purchasedOn: text(form.purchasedOn),
      // One of the two, the other follows; neither while nobody says which it is.
      ...((!price || form.priceMode === "net") && { netPrice: price }),
      ...(price && form.priceMode === "gross" && { grossPrice: price }),
      taxRate: price && form.priceMode ? text(form.taxRate) : null,
      currency: price && form.currency,
      orderNumber: text(form.orderNumber)
    }
  };
}

type Fields = ReturnType<typeof readFields>;

function differences<Values extends object>(before: Values, after: Values): Partial<Values> {
  return Object.fromEntries(
    Object.entries(after).filter(([key, value]) => value !== before[key as keyof Values])
  ) as Partial<Values>;
}

/** What a new record is made of. Without the right to see purchases the form has none of their fields. */
export function readNewEquipment(form: EquipmentForm, canReadPurchases: boolean) {
  const { purchase, ...fields } = readFields(form);
  return { ...fields, ...(canReadPurchases && Object.values(purchase).some(Boolean) && { purchase }) };
}

/** Only what was changed, so that a save does not undo what somebody else changed meanwhile. */
export function readEquipmentChanges(before: EquipmentForm, form: EquipmentForm, canReadPurchases: boolean) {
  const { purchase: oldPurchase, ...old } = readFields(before);
  const { purchase, ...fields } = readFields(form);
  const changes = differences<Omit<Fields, "purchase">>(old, fields);
  const purchaseChanges: Partial<Fields["purchase"]> = canReadPurchases ? differences(oldPurchase, purchase) : {};
  // The price that stands in the form is the one that stays when only the tax rate is changed.
  if (purchaseChanges.taxRate !== undefined) {
    const { netPrice, grossPrice } = purchase;
    Object.assign(purchaseChanges, grossPrice === undefined ? { netPrice } : { grossPrice });
  }
  // The note is about these two, and refused without them.
  const note = "quantity" in changes || "locationId" in changes ? text(form.changeNote) : null;

  return {
    ...changes,
    ...(Object.keys(purchaseChanges).length > 0 && { purchase: purchaseChanges }),
    ...(note && { changeNote: note })
  };
}

/** Whether the history gets an entry from the save, which may then have a note. */
export function movesOrCounts(before: EquipmentForm, form: EquipmentForm) {
  return before.locationId !== form.locationId || before.quantity.trim() !== form.quantity.trim();
}

export type EquipmentProblem = "name" | "quantity" | "priceMode" | "warrantyMonths" | "warrantyMonthsDay";

/** What would not even be a call to the server, or not say there what was typed. */
export function findEquipmentProblems(form: EquipmentForm, before?: EquipmentForm): EquipmentProblem[] {
  const problems: EquipmentProblem[] = [];
  if (!form.name.trim()) problems.push("name");
  if (!/^[1-9]\d{0,8}$/.test(form.quantity.trim())) problems.push("quantity");
  // An old price may stay as it is; a typed one is net or gross.
  const isPriceTyped = form.price !== before?.price || form.currency !== before.currency;
  if (form.price.trim() && !form.priceMode && isPriceTyped) problems.push("priceMode");
  if (form.warrantyMonths.trim()) {
    if (!readMonths(form.warrantyMonths)) problems.push("warrantyMonths");
    else if (!form.purchasedOn) problems.push("warrantyMonthsDay");
  }
  return problems;
}

// --- Change of state ---

export type SettableState = (typeof SETTABLE_EQUIPMENT_STATES)[number];

export type EquipmentStateForm = {
  /** Empty until one is chosen. */
  state: SettableState | "";
  happenedOn: string;
  lentTo: string;
  lentUntil: string;
  note: string;
};

/** A loan that goes on is filled in, so that changing its day does not mean typing the person again. */
export function openEquipmentStateForm(
  record: EditedEquipment,
  state: SettableState | "",
  today: string
): EquipmentStateForm {
  const { lentTo, lentUntil } = record;
  return { state, happenedOn: today, lentTo: lentTo ?? "", lentUntil: lentUntil ?? "", note: "" };
}

export function readEquipmentState(form: EquipmentStateForm & { state: SettableState }) {
  return {
    state: form.state,
    happenedOn: text(form.happenedOn),
    ...(form.state === "LENT" && { lentTo: text(form.lentTo), lentUntil: text(form.lentUntil) }),
    changeNote: text(form.note)
  };
}

/** Whether the record leaves its place with this state. */
export const leavesItsPlace = (record: EditedEquipment, state: SettableState | "") =>
  state !== "" && record.locationId !== null && isEquipmentGone(state);
