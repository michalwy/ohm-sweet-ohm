// Isomorphic: what the large purchase order dialog (#805, a new order #806) holds, what it counts as changed, what it sends to
// the save of a whole order (#804), and the totals of what is typed. No React and no server code here.

import {
  effectiveTaxRate,
  itemPriceFields,
  itemPricesToSave,
  lineTotalFor,
  readTypedAmount,
  unitPriceFor
} from "@/lib/purchaseOrderAmounts";
import { fromOrderDateFieldValue, toOrderDateFieldValue } from "@/lib/orderDateField";
import { parcelLink, PARCEL_CARRIERS, readParcel, takesParcels, type ParcelField } from "@/lib/parcels";
import { addTypedQuantities, readPlainDecimal, toScaledInteger } from "@/lib/plainDecimal";
import {
  changedFields,
  compareText,
  noLinePlaces,
  pickTexts,
  rebaseLines,
  textOrNull,
  type EditedLine,
  type EditProblem,
  type LinePart,
  type LinePlaces,
  type StoredText
} from "@/lib/recordEdit";
import { formatUnitAmount } from "@/lib/unitAmount";
import type {
  PurchaseOrderAdditionalCost,
  PurchaseOrderDetail,
  PurchaseOrderItem
} from "@/server/purchase-orders/purchaseOrderMutations";
import type { PurchaseOrderParcel } from "@/server/purchase-orders/purchaseOrderParcels";
import type { SavePurchaseOrderInput } from "@/server/purchase-orders/purchaseOrderSave";

const ORDER_FIELDS = [
  "supplierId",
  "orderNumber",
  "supplierOrderNumber",
  "platform",
  "taxRate",
  "orderedAt",
  "notes"
] as const;
/** Chosen once, for a new order. */
const NEW_ORDER_FIELDS = [...ORDER_FIELDS, "currency", "priceEntryMode"] as const;
const ITEM_FIELDS = ["description", "supplierSku", "quantity", "unitPrice", "taxRate", "lineTotal", "notes"] as const;
const COST_FIELDS = ["label", "taxRate", "currency", "rateDate", "amount"] as const;
const PARCEL_FIELDS = ["carrier", "trackingNumber", "trackingUrl"] as const satisfies readonly ParcelField[];
/** Prices are typed for a quantity, so the three are one value; so are a cost's amount and its currency. */
const PRICE_FIELDS = ["quantity", "unitPrice", "lineTotal"] as const;
const AMOUNT_FIELDS = ["amount", "currency"] as const;

export type OrderField = (typeof NEW_ORDER_FIELDS)[number];
export type ItemField = (typeof ITEM_FIELDS)[number];
export type CostField = (typeof COST_FIELDS)[number];

type OrderTexts = Record<OrderField, string>;
type ItemTexts = Record<ItemField, string>;
type CostTexts = Record<CostField, string>;
/** The link is empty for a carrier whose link follows from the number. */
export type ParcelTexts = Record<ParcelField, string>;

export type ItemLine = EditedLine<PurchaseOrderItem> & {
  /** Null for an item that is no part. */
  part: LinePart | null;
  /** Of an equipment item (#895), the record that more is bought of; null for new equipment. */
  equipment: { record: { id: string; name: string } | null } | null;
  text: ItemTexts;
};
export type CostLine = EditedLine<PurchaseOrderAdditionalCost> & { text: CostTexts };
export type ParcelLine = EditedLine<PurchaseOrderParcel> & { text: ParcelTexts };

export type OrderForm = {
  /** The order as it was read; null for a new one. */
  stored: PurchaseOrderDetail | null;
  primaryCurrency: string;
  text: OrderTexts;
  /** What the fields say without anything typed: the stored order, or the defaults of a new one. */
  opened: OrderTexts;
  /** The fields that say what somebody typed; no default replaces them (#782). */
  typed: OrderField[];
  supplierName: string;
  items: ItemLine[];
  costs: CostLine[];
  parcels: ParcelLine[];
  /** How many new lines were made, for their keys. */
  newLines: number;
};

type NewOrder = Extract<SavePurchaseOrderInput["order"], { create: unknown }>;
export type SaveInput = {
  order: { id: string; change?: { seen: SeenOrderSent; set: OrderSet } } | NewOrder;
  items: NonNullable<SavePurchaseOrderInput["items"]>;
  costs: NonNullable<SavePurchaseOrderInput["costs"]>;
  parcels: NonNullable<SavePurchaseOrderInput["parcels"]>;
};
type OrderChange = NonNullable<Extract<SavePurchaseOrderInput["order"], { id: string }>["change"]>;
type SeenOrderSent = OrderChange["seen"];
/** As the action takes it: the order date is an ISO instant. */
type OrderSet = Omit<OrderChange["set"], "orderedAt"> & { orderedAt?: string | null };

export const isGrossOrder = (form: OrderForm) => form.text.priceEntryMode === "gross";

export const orderCurrency = (form: OrderForm) => form.text.currency || form.primaryCurrency;

/**
 * Items, costs, and everything but notes, supplier order number, platform and parcels: fixed once anything arrived.
 * A new order (null) is open.
 */
export function isOrderOpen(order: Pick<PurchaseOrderDetail, "status" | "lockedAfterReceipt"> | null): boolean {
  if (!order) return true;
  return (order.status === "DRAFT" || order.status === "ORDERED") && !order.lockedAfterReceipt;
}

/** Whether the order has a table of parcels: one that takes them, or had some before it was a draft again. */
export function showsParcels({ stored, parcels }: OrderForm): boolean {
  return stored !== null && (takesParcels(stored.status) || parcels.length > 0);
}

/** A cost that is converted at a rate of its own, whose day can be chosen (#714, #788). */
export function hasOwnRate(form: OrderForm, currency: string): boolean {
  return currency !== form.primaryCurrency && currency !== orderCurrency(form);
}

// --- What the dialog opens with ---

function orderTexts(order: PurchaseOrderDetail): OrderTexts {
  return {
    supplierId: order.supplierId,
    orderNumber: order.orderNumber ?? "",
    supplierOrderNumber: order.supplierOrderNumber ?? "",
    platform: order.platform ?? "",
    taxRate: order.taxRate ?? "",
    orderedAt: toOrderDateFieldValue(order.orderedAt),
    notes: order.notes ?? "",
    currency: order.currency ?? "",
    priceEntryMode: order.priceEntryMode
  };
}

function itemTexts(item: PurchaseOrderItem, grossMode: boolean): ItemTexts {
  return {
    description: item.description ?? "",
    supplierSku: item.supplierSku ?? "",
    notes: item.notes ?? "",
    ...itemPriceFields(item, { grossMode })
  };
}

function costTexts(form: OrderForm, cost: PurchaseOrderAdditionalCost): CostTexts {
  const { amount, grossAmount } = cost.entered ?? cost;
  return {
    label: cost.label,
    taxRate: cost.taxRate ?? "",
    currency: cost.entered?.currency ?? orderCurrency(form),
    rateDate: "",
    amount: isGrossOrder(form) ? (grossAmount ?? amount) : amount
  };
}

export function parcelTexts({ carrier, trackingNumber, trackingUrl }: PurchaseOrderParcel): ParcelTexts {
  return { carrier, trackingNumber: trackingNumber ?? "", trackingUrl: carrier === "OTHER" ? (trackingUrl ?? "") : "" };
}

/** Where a parcel as it is typed can be looked at; null while that cannot be said. */
export function typedParcelLink({ carrier, trackingNumber, trackingUrl }: ParcelTexts): string | null {
  const read = readParcel({ carrier, trackingNumber, trackingUrl });
  return read.ok ? parcelLink(read.parcel) : null;
}

const openedItem = (form: OrderForm, item: PurchaseOrderItem) => itemTexts(item, isGrossOrder(form));

export function openOrderForm(order: PurchaseOrderDetail, primaryCurrency: string): OrderForm {
  const form: OrderForm = {
    stored: order,
    primaryCurrency,
    text: orderTexts(order),
    opened: orderTexts(order),
    typed: [],
    supplierName: order.supplierName,
    items: [],
    costs: [],
    parcels: [],
    newLines: 0
  };
  return {
    ...form,
    items: order.items.map((item) => ({
      key: item.id,
      stored: item,
      isRemoved: false,
      part:
        item.partId === null
          ? null
          : {
              id: item.partId,
              catalogNumber: item.partCatalogNumber ?? "",
              manufacturerName: item.manufacturerName,
              description: item.partDescription
            },
      equipment: item.isEquipment
        ? { record: item.equipmentId && item.equipmentName ? { id: item.equipmentId, name: item.equipmentName } : null }
        : null,
      text: openedItem(form, item)
    })),
    costs: order.additionalCosts.map((cost) => ({
      key: cost.id,
      stored: cost,
      isRemoved: false,
      text: costTexts(form, cost)
    })),
    parcels: order.parcels.map((parcel) => ({ key: parcel.id, stored: parcel, isRemoved: false, text: parcelTexts(parcel) }))
  };
}

/** What the workspace starts a new order with. */
export type NewOrderDefaults = { primaryCurrency: string; priceEntryMode: "net" | "gross"; taxRate: string | null };

export function newOrderForm({ primaryCurrency, priceEntryMode, taxRate }: NewOrderDefaults): OrderForm {
  const opened: OrderTexts = {
    supplierId: "",
    orderNumber: "",
    supplierOrderNumber: "",
    platform: "",
    taxRate: taxRate ?? "",
    orderedAt: "",
    notes: "",
    currency: primaryCurrency,
    priceEntryMode
  };
  return {
    stored: null,
    primaryCurrency,
    text: opened,
    opened,
    typed: [],
    supplierName: "",
    items: [],
    costs: [],
    parcels: [],
    newLines: 0
  };
}

/** Defaults of a new order that became known: they fill every field nobody typed in. */
export function fillDefaults(form: OrderForm, defaults: Partial<OrderTexts>): OrderForm {
  const untyped = (Object.keys(defaults) as OrderField[]).filter((field) => !form.typed.includes(field));
  return withOrderTexts({ ...form, opened: { ...form.opened, ...defaults } }, pickTexts(defaults, untyped));
}

/** What a supplier's orders start with; null where the supplier does not say. */
export type SupplierDefaults = {
  currency: string | null;
  defaultPriceEntryMode: string | null;
  defaultTaxRate: string | null;
  defaultPlatform: string | null;
};

/**
 * The defaults of a chosen supplier, and the workspace's where the supplier has none. A supplier added
 * from the field just now (`isAdded`) changes only what it has a default for (#775).
 */
export function fillSupplierDefaults(
  form: OrderForm,
  supplier: SupplierDefaults,
  workspace: NewOrderDefaults,
  isAdded: boolean
): OrderForm {
  const mode = supplier.defaultPriceEntryMode;
  const own: Partial<OrderTexts> = {
    ...(supplier.currency && { currency: supplier.currency }),
    ...((mode === "net" || mode === "gross") && { priceEntryMode: mode }),
    ...(supplier.defaultTaxRate && { taxRate: supplier.defaultTaxRate }),
    ...(supplier.defaultPlatform && { platform: supplier.defaultPlatform })
  };
  const { currency, priceEntryMode, taxRate, platform } = newOrderForm(workspace).opened;
  // A platform goes with its seller, so an added supplier leaves none of the one before.
  return fillDefaults(form, isAdded ? { platform, ...own } : { currency, priceEntryMode, taxRate, platform, ...own });
}

// --- Typing ---

/** A field that is emptied counts as not typed in, so the next default fills it. */
export function setOrderField(form: OrderForm, field: OrderField, value: string): OrderForm {
  const others = form.typed.filter((typed) => typed !== field);
  return withOrderTexts({ ...form, typed: value.trim() ? [...others, field] : others }, { [field]: value });
}

function withOrderTexts(form: OrderForm, texts: Partial<OrderTexts>): OrderForm {
  const next = { ...form, text: { ...form.text, ...texts } };
  const [before, now] = [orderCurrency(form), orderCurrency(next)];
  if (before === now) return next;
  // A cost that is in the order's currency stays in it.
  return {
    ...next,
    costs: form.costs.map((line) => {
      const currency = line.text.currency === before ? now : line.text.currency;
      return { ...line, text: { ...line.text, currency, rateDate: hasOwnRate(next, currency) ? line.text.rateDate : "" } };
    })
  };
}

/** Null while the typed text is no supplier. */
export function setOrderSupplier(form: OrderForm, supplier: { id: string; name: string } | null): OrderForm {
  return { ...setOrderField(form, "supplierId", supplier?.id ?? ""), supplierName: supplier?.name ?? "" };
}

const isPriceField = (field: ItemField): field is (typeof PRICE_FIELDS)[number] =>
  (PRICE_FIELDS as readonly string[]).includes(field);

/** The unit price and line total follow each other, as the quantity is typed too. */
export function setItemField(form: OrderForm, key: string, field: ItemField, value: string): OrderForm {
  return {
    ...form,
    items: form.items.map((line) => {
      if (line.key !== key) return line;
      if (!isPriceField(field)) return { ...line, text: { ...line.text, [field]: value } };
      const shown = shownItemTexts(form, line);
      const text = { ...shown, [field]: value };
      if (field === "lineTotal") text.unitPrice = unitPriceFor(text.quantity, value);
      else text.lineTotal = lineTotalFor(text.quantity, text.unitPrice);
      // Back at what is stored: its own total, which is not always the unit price times the quantity.
      const opened = line.stored && openedItem(form, line.stored);
      if (opened && field !== "lineTotal" && text.quantity === opened.quantity && text.unitPrice === opened.unitPrice) {
        text.lineTotal = opened.lineTotal;
      }
      return { ...line, text };
    })
  };
}

export function setCostField(form: OrderForm, key: string, field: CostField, value: string): OrderForm {
  return {
    ...form,
    costs: form.costs.map((line) => {
      if (line.key !== key) return line;
      const text = { ...line.text, [field]: value };
      if (!hasOwnRate(form, text.currency)) text.rateDate = "";
      return { ...line, text };
    })
  };
}

/** Only the carrier OTHER has a link of its own to type. */
export function setParcelField(form: OrderForm, key: string, field: ParcelField, value: string): OrderForm {
  return {
    ...form,
    parcels: form.parcels.map((line) => {
      if (line.key !== key) return line;
      const text = { ...line.text, [field]: value };
      return { ...line, text: text.carrier === "OTHER" ? text : { ...text, trackingUrl: "" } };
    })
  };
}

const NO_ITEM_TEXTS: ItemTexts = {
  description: "",
  supplierSku: "",
  quantity: "1",
  unitPrice: "",
  taxRate: "",
  lineTotal: "",
  notes: ""
};

/** A new item at the end: a part, or an item that is none. Its own tax rate stays empty: the order's counts. */
export function addItem(form: OrderForm, part: LinePart | null, quantity = "1"): { form: OrderForm; key: string } {
  const key = `new-${form.newLines + 1}`;
  const line: ItemLine = { key, stored: null, isRemoved: false, part, equipment: null, text: { ...NO_ITEM_TEXTS, quantity } };
  return { form: { ...form, items: [...form.items, line], newLines: form.newLines + 1 }, key };
}

/** A new item that is workshop equipment (#895): a new one, until a record is chosen. */
export function addEquipment(form: OrderForm): { form: OrderForm; key: string } {
  const added = addItem(form, null);
  return { ...added, form: setLineEquipment(added.form, added.key, null) };
}

/** Of which record a new equipment line buys more. Its name follows, unless another one was typed. */
export function setLineEquipment(form: OrderForm, key: string, record: { id: string; name: string } | null): OrderForm {
  return {
    ...form,
    items: form.items.map((line) => {
      if (line.key !== key) return line;
      const { description } = line.text;
      const isTyped = description.trim() !== "" && description !== line.equipment?.record?.name;
      return {
        ...line,
        equipment: { record },
        text: { ...line.text, description: isTyped ? description : (record?.name ?? "") }
      };
    })
  };
}

/** Several parts at once: one that is on the order already gets more of it, as before #805. */
export function addParts(form: OrderForm, added: Array<{ part: LinePart; quantity: string }>): OrderForm {
  return added.reduce((current, { part, quantity }) => {
    const line = current.items.find((item) => item.part?.id === part.id && !item.isRemoved);
    const sum = line && addTypedQuantities(line.text.quantity, quantity);
    return line && sum ? setItemField(current, line.key, "quantity", sum) : addItem(current, part, quantity).form;
  }, form);
}

export function addCost(form: OrderForm): { form: OrderForm; key: string } {
  const key = `new-${form.newLines + 1}`;
  const text: CostTexts = { label: "", taxRate: "", currency: orderCurrency(form), rateDate: "", amount: "" };
  const line: CostLine = { key, stored: null, isRemoved: false, text };
  return { form: { ...form, costs: [...form.costs, line], newLines: form.newLines + 1 }, key };
}

/** A parcel more, with the carrier of the one before it: a seller mostly sends with one. */
export function addParcel(form: OrderForm): { form: OrderForm; key: string } {
  const key = `new-${form.newLines + 1}`;
  const carrier = form.parcels.at(-1)?.text.carrier ?? PARCEL_CARRIERS[0];
  const line: ParcelLine = { key, stored: null, isRemoved: false, text: { carrier, trackingNumber: "", trackingUrl: "" } };
  return { form: { ...form, parcels: [...form.parcels, line], newLines: form.newLines + 1 }, key };
}

// --- Exact amounts, in cents ---

/** `amount` in whole cents, half a cent up as the server rounds. */
function toCents(amount: string): bigint {
  const { digits, scale } = toScaledInteger(amount);
  return divideRounded(digits * 100n, 10n ** BigInt(scale));
}

/** Of amounts that are not negative. */
const divideRounded = (numerator: bigint, denominator: bigint) => (2n * numerator + denominator) / (2n * denominator);

function fromCents(cents: bigint): string {
  const digits = cents.toString().padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** The rate (%) that counts for a line, or null while one that is typed cannot be read. */
function rateFor(form: OrderForm, ownTaxRate: string): string | null {
  const text = ownTaxRate.trim() || form.text.taxRate.trim() || "0";
  return effectiveTaxRate(text, null) === null ? null : text;
}

/** A net or gross amount as both of them. */
function withTax(cents: bigint, basis: "net" | "gross", taxRate: string): { net: bigint; gross: bigint } {
  const { digits, scale } = toScaledInteger(taxRate);
  const whole = 100n * 10n ** BigInt(scale);
  return basis === "net"
    ? { net: cents, gross: divideRounded(cents * (whole + digits), whole) }
    : { net: divideRounded(cents * whole, whole + digits), gross: cents };
}

const isSameRate = (a: string | null, b: string | null) => a !== null && b !== null && Number(a) === Number(b);

const storedRate = (form: OrderForm, ownTaxRate: string | null) => ownTaxRate ?? form.stored?.taxRate ?? "0";

function arePricesTouched(form: OrderForm, line: ItemLine): boolean {
  return !line.stored || changedFields(PRICE_FIELDS, line.text, openedItem(form, line.stored)).length > 0;
}

type LineFigures = { net: bigint; gross: bigint } | null;

/** What a line costs as it is typed, or null without a price that can be read. */
function itemFigures(form: OrderForm, line: ItemLine): LineFigures {
  const taxRate = rateFor(form, line.text.taxRate);
  if (taxRate === null) return null;
  if (line.stored && !arePricesTouched(form, line)) {
    // The price stays, net or gross as it was given, and the other one follows a new tax rate (#746).
    const { lineNetValue, lineGrossValue, isPricedGross } = line.stored;
    if (lineNetValue === null) return null;
    if (lineGrossValue !== null && isSameRate(taxRate, storedRate(form, line.stored.taxRate))) {
      return { net: toCents(lineNetValue), gross: toCents(lineGrossValue) };
    }
    return isPricedGross && lineGrossValue !== null
      ? withTax(toCents(lineGrossValue), "gross", taxRate)
      : withTax(toCents(lineNetValue), "net", taxRate);
  }
  const total = readTypedAmount(line.text.lineTotal);
  return total === null ? null : withTax(toCents(total), isGrossOrder(form) ? "gross" : "net", taxRate);
}

/**
 * The texts of an item's fields. On a gross order, a price that was given net moves with the tax rate
 * until it is typed in, so its gross figures are worked out again.
 */
export function shownItemTexts(form: OrderForm, line: ItemLine): ItemTexts {
  const { stored, text } = line;
  if (!stored || !isGrossOrder(form) || stored.isPricedGross || stored.unitPrice === null) return text;
  const taxRate = rateFor(form, text.taxRate);
  if (taxRate === null || isSameRate(taxRate, storedRate(form, stored.taxRate)) || arePricesTouched(form, line)) return text;
  const figures = itemFigures(form, line);
  return {
    ...text,
    unitPrice: formatUnitAmount(Number(stored.unitPrice) * (1 + Number(taxRate) / 100)),
    lineTotal: figures ? fromCents(figures.gross) : text.lineTotal
  };
}

/** What a cost adds to the order; "later" when only the save knows it, at the rate of another currency. */
function costFigures(form: OrderForm, line: CostLine): LineFigures | "later" {
  const taxRate = rateFor(form, line.text.taxRate);
  const amount = readTypedAmount(line.text.amount);
  if (taxRate === null || amount === null) return null;
  const { stored } = line;
  if (stored) {
    const isTouched = changedFields(["amount", "currency", "rateDate"], line.text, costTexts(form, stored)).length > 0;
    if (!isTouched) {
      const gross = stored.grossAmount ?? stored.amount;
      if (isSameRate(taxRate, storedRate(form, stored.taxRate))) return { net: toCents(stored.amount), gross: toCents(gross) };
      return isGrossOrder(form)
        ? withTax(toCents(gross), "gross", taxRate)
        : withTax(toCents(stored.amount), "net", taxRate);
    }
  }
  if (line.text.currency !== orderCurrency(form)) return "later";
  return withTax(toCents(amount), isGrossOrder(form) ? "gross" : "net", taxRate);
}

export type OrderFormTotals = {
  /** Null while nothing on the order has a price. */
  net: string | null;
  gross: string | null;
  /** Costs in another currency that the totals leave out until they are saved and converted. */
  costsLeftOut: number;
};

/** The order's totals as it is typed, in the order's currency. */
export function orderFormTotals(form: OrderForm): OrderFormTotals {
  const items = form.items
    // An item priced in another currency than its order's, from before #502, is in no total.
    .filter((line) => !line.isRemoved && (line.stored?.currency || form.text.currency) === form.text.currency)
    .map((line) => itemFigures(form, line));
  const costs = form.costs.filter((line) => !line.isRemoved).map((line) => costFigures(form, line));
  const priced = [...items, ...costs].flatMap((figures) => (figures && figures !== "later" ? [figures] : []));
  const sum = (field: "net" | "gross") =>
    priced.length > 0 ? fromCents(priced.reduce((total, figures) => total + figures[field], 0n)) : null;
  return { net: sum("net"), gross: sum("gross"), costsLeftOut: costs.filter((figures) => figures === "later").length };
}

// --- What a save sends ---

/** The keys of the lines in the lists that are sent, where a refusal points. */
type SentPlaces = { item: LinePlaces; cost: LinePlaces; parcel: LinePlaces };

export type ReadOrderForm = {
  /** How many changes are not saved: a field of the order is one, and so is each item, cost or parcel. */
  count: number;
  input: SaveInput;
  places: SentPlaces;
  /** What the save would refuse anyway. The input is sent only without any. */
  problems: EditProblem[];
};

export function readOrderForm(form: OrderForm): ReadOrderForm {
  const problems: EditProblem[] = [];
  const places: SentPlaces = { item: noLinePlaces(), cost: noLinePlaces(), parcel: noLinePlaces() };
  const orderChanged = changedFields(NEW_ORDER_FIELDS, form.text, form.opened);
  const { order, refused } = form.stored ? readOrderChange(form, form.stored) : readNewOrder(form);
  problems.push(...refused);
  const input: SaveInput = {
    order,
    items: { added: [], changed: [], removed: [] },
    costs: { added: [], changed: [], removed: [] },
    parcels: { added: [], changed: [], removed: [] }
  };

  for (const line of form.items) {
    const { stored, key } = line;
    if (stored && line.isRemoved) {
      input.items.removed!.push({ id: stored.id, seen: seenItem(stored) });
      places.item.removed.push(key);
      continue;
    }
    const changed = stored ? changedFields(ITEM_FIELDS, line.text, openedItem(form, stored)) : ITEM_FIELDS;
    if (changed.length === 0) continue;
    const { texts, prices, refused } = readItemFields(form, line, changed);
    problems.push(...refused);
    if (stored) {
      input.items.changed!.push({ id: stored.id, seen: seenItem(stored), set: { ...texts, ...prices } });
      places.item.changed.push(key);
    } else {
      input.items.added!.push({ ...texts, ...prices, quantity: line.text.quantity.trim(), partId: line.part?.id ?? null, ...newEquipment(line) });
      places.item.added.push(key);
    }
  }

  for (const line of form.costs) {
    const { stored, key } = line;
    if (stored && line.isRemoved) {
      input.costs.removed!.push({ id: stored.id, seen: seenCost(stored) });
      places.cost.removed.push(key);
      continue;
    }
    const changed = stored ? changedFields(COST_FIELDS, line.text, costTexts(form, stored)) : COST_FIELDS;
    if (changed.length === 0) continue;
    const { set, refused } = readCostFields(form, line, changed);
    problems.push(...refused);
    if (stored) {
      input.costs.changed!.push({ id: stored.id, seen: seenCost(stored), set });
      places.cost.changed.push(key);
    } else {
      input.costs.added!.push({ ...set, label: line.text.label.trim() });
      places.cost.added.push(key);
    }
  }

  for (const line of form.parcels) {
    const { stored, key, text } = line;
    if (stored && line.isRemoved) {
      input.parcels.removed!.push({ id: stored.id, seen: seenParcel(stored) });
      places.parcel.removed.push(key);
      continue;
    }
    if (!isParcelEdited(line)) continue;
    const read = readParcel(text);
    if (!read.ok) problems.push({ line: key, fields: [read.field], code: read.code });
    if (stored) {
      input.parcels.changed!.push({ id: stored.id, seen: seenParcel(stored), set: text });
      places.parcel.changed.push(key);
    } else {
      input.parcels.added!.push(text);
      places.parcel.added.push(key);
    }
  }

  const lines = Object.values(places).flatMap((lists) => Object.values(lists));
  return { count: lines.reduce((sum, keys) => sum + keys.length, orderChanged.length), input, places, problems };
}

const newEquipment = ({ equipment }: ItemLine) =>
  equipment ? { isEquipment: true, equipmentId: equipment.record?.id ?? null } : {};

type ReadOrder = { order: SaveInput["order"]; refused: EditProblem[] };

function readNewOrder({ text, opened }: OrderForm): ReadOrder {
  const refused: EditProblem[] = [];
  if (!text.supplierId) refused.push({ line: null, fields: ["supplierId"], code: "supplier-required" });
  if (effectiveTaxRate(text.taxRate, null) === null) refused.push({ line: null, fields: ["taxRate"], code: "invalid-tax-rate" });
  const create: NewOrder["create"] = {
    supplierId: text.supplierId,
    // The next free number as it was shown is given again by the save: another order may have it by then.
    orderNumber: text.orderNumber.trim() === opened.orderNumber ? null : textOrNull(text.orderNumber),
    supplierOrderNumber: textOrNull(text.supplierOrderNumber),
    platform: textOrNull(text.platform),
    currency: textOrNull(text.currency),
    taxRate: textOrNull(text.taxRate),
    priceEntryMode: text.priceEntryMode === "gross" ? "gross" : "net",
    notes: textOrNull(text.notes)
  };
  return { order: { create }, refused };
}

function readOrderChange(form: OrderForm, stored: PurchaseOrderDetail): ReadOrder {
  const changed = changedFields(ORDER_FIELDS, form.text, form.opened);
  if (changed.length === 0) return { order: { id: stored.id }, refused: [] };
  const { set, refused } = readOrderFields(form, changed);
  return { order: { id: stored.id, change: { seen: seenOrder(stored), set } }, refused };
}

function readOrderFields(form: OrderForm, changed: Array<(typeof ORDER_FIELDS)[number]>): { set: OrderSet; refused: EditProblem[] } {
  const { text } = form;
  const set: OrderSet = {};
  const refused: EditProblem[] = [];
  const refuse = (field: OrderField, code: string) => refused.push({ line: null, fields: [field], code });
  for (const field of changed) {
    if (field === "supplierId") {
      if (text.supplierId) set.supplierId = text.supplierId;
      else refuse(field, "supplier-required");
    } else if (field === "orderedAt") {
      set.orderedAt = fromOrderDateFieldValue(text.orderedAt);
      if (!set.orderedAt) refuse(field, "order-date-required");
    } else {
      set[field] = textOrNull(text[field]);
      if (field === "taxRate" && effectiveTaxRate(text.taxRate, null) === null) refuse(field, "invalid-tax-rate");
    }
  }
  return { set, refused };
}

type ItemSet = NonNullable<NonNullable<SavePurchaseOrderInput["items"]>["changed"]>[number]["set"];

function readItemFields(form: OrderForm, line: ItemLine, changed: readonly ItemField[]) {
  const { text } = line;
  const refused: EditProblem[] = [];
  const refuse = (field: ItemField, code: string) => refused.push({ line: line.key, fields: [field], code });
  const texts: Pick<ItemSet, "description" | "supplierSku" | "taxRate" | "notes" | "quantity"> = {};
  for (const field of ["supplierSku", "taxRate", "notes"] as const) {
    if (changed.includes(field)) texts[field] = textOrNull(text[field]);
  }
  if (!line.part && changed.includes("description")) {
    texts.description = textOrNull(text.description);
    if (!texts.description) refuse("description", "missing-required-fields");
  }
  if (changed.includes("quantity")) {
    texts.quantity = text.quantity.trim();
    const quantity = Number(readPlainDecimal(text.quantity) ?? 0);
    if (!(quantity > 0)) refuse("quantity", "invalid-quantity");
    else if (line.equipment && !Number.isInteger(quantity)) refuse("quantity", "fractional-equipment-quantity");
  }
  if (changed.includes("taxRate") && effectiveTaxRate(text.taxRate, null) === null) refuse("taxRate", "invalid-tax-rate");

  // A price that was not typed in is not sent: the item keeps it, whatever else is saved (#590).
  if (!changed.some(isPriceField)) return { texts, prices: {}, refused };
  // The rate is judged above and at the order's own field.
  const read = itemPricesToSave({ ...text, taxRate: "0" }, { grossMode: isGrossOrder(form), orderTaxRate: null });
  if (!read.ok) refuse(read.field, "invalid-item-price");
  return { texts, prices: read.ok ? read.prices : {}, refused };
}

type CostSet = NonNullable<NonNullable<SavePurchaseOrderInput["costs"]>["changed"]>[number]["set"];

function readCostFields(form: OrderForm, line: CostLine, changed: readonly CostField[]) {
  const { text } = line;
  const refused: EditProblem[] = [];
  const refuse = (field: CostField, code: string) => refused.push({ line: line.key, fields: [field], code });
  const set: CostSet = {};
  if (changed.includes("label")) {
    set.label = text.label.trim();
    if (!set.label) refuse("label", "missing-required-fields");
  }
  if (changed.includes("taxRate")) {
    set.taxRate = textOrNull(text.taxRate);
    if (effectiveTaxRate(text.taxRate, null) === null) refuse("taxRate", "invalid-tax-rate");
  }
  if (changed.includes("amount") || changed.includes("currency")) {
    const amount = readTypedAmount(text.amount);
    if (amount === null || Number(amount) === 0) refuse("amount", "invalid-additional-cost-amount");
    else if (isGrossOrder(form)) set.grossAmount = amount;
    else set.amount = amount;
  }
  if (changed.includes("currency")) set.currency = text.currency;
  if (text.rateDate) set.rateDate = text.rateDate;
  return { set, refused };
}

export function seenOrder(order: PurchaseOrderDetail): SeenOrderSent {
  const { supplierId, orderNumber, supplierOrderNumber, platform, taxRate, orderedAt, notes } = order;
  return { supplierId, orderNumber, supplierOrderNumber, platform, taxRate, orderedAt, notes };
}

export function seenItem(item: PurchaseOrderItem) {
  const { description, quantity, supplierSku, unitPrice, unitGrossPrice, isPricedGross } = item;
  const { lineNetValue, lineGrossValue, taxRate, notes } = item;
  return {
    description,
    quantity,
    supplierSku,
    unitPrice,
    unitGrossPrice,
    isPricedGross,
    lineNetValue,
    lineGrossValue,
    taxRate,
    notes
  };
}

function seenCost({ label, amount, grossAmount, taxRate, entered }: PurchaseOrderAdditionalCost) {
  return { label, amount, grossAmount, taxRate, entered };
}

export function seenParcel({ carrier, trackingNumber, trackingUrl }: PurchaseOrderParcel) {
  return { carrier, trackingNumber, trackingUrl };
}

// --- A refused save ---

/**
 * What was typed, on the order as it is now: after a refusal because somebody else changed it. A field that
 * was typed in stays as typed; every other one takes the order's value of now.
 */
export function rebaseOrderForm(form: OrderForm, order: PurchaseOrderDetail): OrderForm {
  const now = openOrderForm(order, form.primaryCurrency);
  const orderChanged = changedFields(ORDER_FIELDS, form.text, form.opened);
  const itemChanged = (line: ItemLine) =>
    line.stored ? changedFields(ITEM_FIELDS, line.text, openedItem(form, line.stored)) : ITEM_FIELDS;
  const costChanged = (line: CostLine) =>
    line.stored ? changedFields(COST_FIELDS, line.text, costTexts(form, line.stored)) : COST_FIELDS;

  return {
    ...now,
    text: { ...now.text, ...pickTexts(form.text, orderChanged) },
    supplierName: orderChanged.includes("supplierId") ? form.supplierName : now.supplierName,
    items: rebaseLines(form.items, now.items, {
      isEdited: (line) => itemChanged(line).length > 0,
      merge: (typed, line) => {
        const changed = itemChanged(typed);
        const kept = changed.some(isPriceField) ? [...changed, ...PRICE_FIELDS] : changed;
        return { ...line, text: { ...line.text, ...pickTexts(typed.text, kept) } };
      }
    }),
    costs: rebaseLines(form.costs, now.costs, {
      isEdited: (line) => costChanged(line).length > 0,
      merge: (typed, line) => {
        const changed = costChanged(typed);
        const kept = AMOUNT_FIELDS.some((field) => changed.includes(field)) ? [...changed, ...AMOUNT_FIELDS] : changed;
        return { ...line, text: { ...line.text, ...pickTexts(typed.text, kept) } };
      }
    }),
    parcels: rebaseLines(form.parcels, now.parcels, {
      isEdited: isParcelEdited,
      // A number is one of its carrier, so what was typed stays whole.
      merge: (typed, line) => (isParcelEdited(typed) ? { ...line, text: typed.text } : line)
    }),
    newLines: form.newLines
  };
}

const isParcelEdited = ({ stored, text }: ParcelLine) =>
  !stored || changedFields(PARCEL_FIELDS, text, parcelTexts(stored)).length > 0;

/** What is stored now where a field was refused. */
export function storedText(form: OrderForm, line: string | null, field: string): StoredText {
  if (line === null) return compareText(form.text, form.opened, field);
  const isNew = { isChanged: true, stored: "" };
  const item = form.items.find(({ key }) => key === line);
  if (item) return item.stored ? compareText(item.text, openedItem(form, item.stored), field) : isNew;
  const cost = form.costs.find(({ key }) => key === line);
  if (cost) return cost.stored ? compareText(cost.text, costTexts(form, cost.stored), field) : isNew;
  const parcel = form.parcels.find(({ key }) => key === line);
  return parcel?.stored ? compareText(parcel.text, parcelTexts(parcel.stored), field) : isNew;
}
