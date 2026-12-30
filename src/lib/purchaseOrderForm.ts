// Isomorphic: what the large purchase order dialog (#805) holds, what it counts as changed, what it sends to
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
import { readPlainDecimal, subtractPlainDecimals, toScaledInteger } from "@/lib/plainDecimal";
import { changedFields, rebaseLines, type EditedLine, type EditProblem } from "@/lib/recordEdit";
import { formatUnitAmount } from "@/lib/unitAmount";
import type {
  PurchaseOrderAdditionalCost,
  PurchaseOrderDetail,
  PurchaseOrderItem
} from "@/server/purchase-orders/purchaseOrderMutations";
import type { OrderSaveRefusal, SavePurchaseOrderInput } from "@/server/purchase-orders/purchaseOrderSave";

const ORDER_FIELDS = [
  "supplierId",
  "orderNumber",
  "supplierOrderNumber",
  "platform",
  "taxRate",
  "orderedAt",
  "notes"
] as const;
const ITEM_FIELDS = ["description", "supplierSku", "quantity", "unitPrice", "taxRate", "lineTotal", "notes"] as const;
const COST_FIELDS = ["label", "taxRate", "currency", "rateDate", "amount"] as const;
/** Prices are typed for a quantity, so the three are one value; so are a cost's amount and its currency. */
const PRICE_FIELDS = ["quantity", "unitPrice", "lineTotal"] as const;
const AMOUNT_FIELDS = ["amount", "currency"] as const;

export type OrderField = (typeof ORDER_FIELDS)[number];
export type ItemField = (typeof ITEM_FIELDS)[number];
export type CostField = (typeof COST_FIELDS)[number];

type OrderTexts = Record<OrderField, string>;
type ItemTexts = Record<ItemField, string>;
type CostTexts = Record<CostField, string>;

type OrderPart = { id: string; catalogNumber: string; manufacturerName: string | null; description: string | null };

export type ItemLine = EditedLine<PurchaseOrderItem> & {
  /** Null for an item that is no part. */
  part: OrderPart | null;
  text: ItemTexts;
};
export type CostLine = EditedLine<PurchaseOrderAdditionalCost> & { text: CostTexts };

export type OrderForm = {
  /** The order as it was read; what was typed is told apart from it. */
  stored: PurchaseOrderDetail;
  primaryCurrency: string;
  text: OrderTexts;
  supplierName: string;
  items: ItemLine[];
  costs: CostLine[];
  /** How many new lines were made, for their keys. */
  newLines: number;
};

type SaveInput = {
  order: { id: string; change?: { seen: SeenOrderSent; set: OrderSet } };
  items: NonNullable<SavePurchaseOrderInput["items"]>;
  costs: NonNullable<SavePurchaseOrderInput["costs"]>;
};
type OrderChange = NonNullable<Extract<SavePurchaseOrderInput["order"], { id: string }>["change"]>;
type SeenOrderSent = OrderChange["seen"];
/** As the action takes it: the order date is an ISO instant. */
type OrderSet = Omit<OrderChange["set"], "orderedAt"> & { orderedAt?: string | null };

export const isGrossOrder = (form: OrderForm) => form.stored.priceEntryMode === "gross";

export const orderCurrency = (form: OrderForm) => form.stored.currency ?? form.primaryCurrency;

/** Items, costs, and everything but notes, supplier order number and platform: fixed once anything arrived. */
export function isOrderOpen(order: Pick<PurchaseOrderDetail, "status" | "lockedAfterReceipt">): boolean {
  return (order.status === "DRAFT" || order.status === "ORDERED") && !order.lockedAfterReceipt;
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
    notes: order.notes ?? ""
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

const openedItem = (form: OrderForm, item: PurchaseOrderItem) => itemTexts(item, isGrossOrder(form));

export function openOrderForm(order: PurchaseOrderDetail, primaryCurrency: string): OrderForm {
  const form: OrderForm = {
    stored: order,
    primaryCurrency,
    text: orderTexts(order),
    supplierName: order.supplierName,
    items: [],
    costs: [],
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
      text: openedItem(form, item)
    })),
    costs: order.additionalCosts.map((cost) => ({
      key: cost.id,
      stored: cost,
      isRemoved: false,
      text: costTexts(form, cost)
    }))
  };
}

// --- Typing ---

export function setOrderField(form: OrderForm, field: OrderField, value: string): OrderForm {
  return { ...form, text: { ...form.text, [field]: value } };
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
export function addItem(form: OrderForm, part: OrderPart | null, quantity = "1"): { form: OrderForm; key: string } {
  const key = `new-${form.newLines + 1}`;
  const line: ItemLine = { key, stored: null, isRemoved: false, part, text: { ...NO_ITEM_TEXTS, quantity } };
  return { form: { ...form, items: [...form.items, line], newLines: form.newLines + 1 }, key };
}

/** Several parts at once: one that is on the order already gets more of it, as before #805. */
export function addParts(form: OrderForm, added: Array<{ part: OrderPart; quantity: string }>): OrderForm {
  return added.reduce((current, { part, quantity }) => {
    const line = current.items.find((item) => item.part?.id === part.id && !item.isRemoved);
    const more = readPlainDecimal(quantity);
    const before = line && readPlainDecimal(line.text.quantity);
    if (!line || !more || !before) return addItem(current, part, quantity).form;
    return setItemField(current, line.key, "quantity", subtractPlainDecimals(before, `-${more}`));
  }, form);
}

export function addCost(form: OrderForm): { form: OrderForm; key: string } {
  const key = `new-${form.newLines + 1}`;
  const text: CostTexts = { label: "", taxRate: "", currency: orderCurrency(form), rateDate: "", amount: "" };
  const line: CostLine = { key, stored: null, isRemoved: false, text };
  return { form: { ...form, costs: [...form.costs, line], newLines: form.newLines + 1 }, key };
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

const storedRate = (form: OrderForm, ownTaxRate: string | null) => ownTaxRate ?? form.stored.taxRate ?? "0";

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
    .filter((line) => !line.isRemoved && (line.stored?.currency ?? form.stored.currency) === form.stored.currency)
    .map((line) => itemFigures(form, line));
  const costs = form.costs.filter((line) => !line.isRemoved).map((line) => costFigures(form, line));
  const priced = [...items, ...costs].flatMap((figures) => (figures && figures !== "later" ? [figures] : []));
  const sum = (field: "net" | "gross") =>
    priced.length > 0 ? fromCents(priced.reduce((total, figures) => total + figures[field], 0n)) : null;
  return { net: sum("net"), gross: sum("gross"), costsLeftOut: costs.filter((figures) => figures === "later").length };
}

// --- What a save sends ---

type LinePlaces = Record<"added" | "changed" | "removed", string[]>;
/** The keys of the lines in the lists that are sent, where a refusal points. */
type SentPlaces = { item: LinePlaces; cost: LinePlaces };

export type ReadOrderForm = {
  /** How many changes are not saved: a field of the order is one, and so is each item or cost. */
  count: number;
  input: SaveInput;
  places: SentPlaces;
  /** What the save would refuse anyway. The input is sent only without any. */
  problems: EditProblem[];
};

const orNull = (text: string) => text.trim() || null;

export function readOrderForm(form: OrderForm): ReadOrderForm {
  const problems: EditProblem[] = [];
  const places: SentPlaces = {
    item: { added: [], changed: [], removed: [] },
    cost: { added: [], changed: [], removed: [] }
  };
  const input: SaveInput = {
    order: { id: form.stored.id },
    items: { added: [], changed: [], removed: [] },
    costs: { added: [], changed: [], removed: [] }
  };

  const orderChanged = changedFields(ORDER_FIELDS, form.text, orderTexts(form.stored));
  if (orderChanged.length > 0) {
    const { set, refused } = readOrderFields(form, orderChanged);
    problems.push(...refused);
    input.order.change = { seen: seenOrder(form.stored), set };
  }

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
      input.items.added!.push({ ...texts, ...prices, quantity: line.text.quantity.trim(), partId: line.part?.id ?? null });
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

  const lines = [...Object.values(places.item), ...Object.values(places.cost)];
  return { count: lines.reduce((sum, keys) => sum + keys.length, orderChanged.length), input, places, problems };
}

function readOrderFields(form: OrderForm, changed: OrderField[]): { set: OrderSet; refused: EditProblem[] } {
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
      set[field] = orNull(text[field]);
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
    if (changed.includes(field)) texts[field] = orNull(text[field]);
  }
  if (!line.part && changed.includes("description")) {
    texts.description = orNull(text.description);
    if (!texts.description) refuse("description", "missing-required-fields");
  }
  if (changed.includes("quantity")) {
    texts.quantity = text.quantity.trim();
    if (!(Number(readPlainDecimal(text.quantity) ?? 0) > 0)) refuse("quantity", "invalid-quantity");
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
    set.taxRate = orNull(text.taxRate);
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

function seenOrder(order: PurchaseOrderDetail): SeenOrderSent {
  const { supplierId, orderNumber, supplierOrderNumber, platform, taxRate, orderedAt, notes } = order;
  return { supplierId, orderNumber, supplierOrderNumber, platform, taxRate, orderedAt, notes };
}

function seenItem(item: PurchaseOrderItem) {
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

// --- A refused save ---

/** The refusals of a save at the lines and fields they are about. */
export function placeRefusals(refusals: OrderSaveRefusal[], places: SentPlaces): EditProblem[] {
  return refusals.map(({ on, list, index, fields, code }) => ({
    line: on === "order" || !list || index === undefined ? null : (places[on][list][index] ?? null),
    // A line's part is no field: the reason stands for the whole line.
    fields: list === "removed" ? [] : fields.filter((field) => field !== "partId"),
    code
  }));
}

/**
 * What was typed, on the order as it is now: after a refusal because somebody else changed it. A field that
 * was typed in stays as typed; every other one takes the order's value of now.
 */
export function rebaseOrderForm(form: OrderForm, order: PurchaseOrderDetail): OrderForm {
  const now = openOrderForm(order, form.primaryCurrency);
  const orderChanged = changedFields(ORDER_FIELDS, form.text, orderTexts(form.stored));
  const itemChanged = (line: ItemLine) =>
    line.stored ? changedFields(ITEM_FIELDS, line.text, openedItem(form, line.stored)) : ITEM_FIELDS;
  const costChanged = (line: CostLine) =>
    line.stored ? changedFields(COST_FIELDS, line.text, costTexts(form, line.stored)) : COST_FIELDS;

  return {
    ...now,
    text: { ...now.text, ...pick(form.text, orderChanged) },
    supplierName: orderChanged.includes("supplierId") ? form.supplierName : now.supplierName,
    items: rebaseLines(form.items, now.items, {
      isEdited: (line) => itemChanged(line).length > 0,
      merge: (typed, line) => {
        const changed = itemChanged(typed);
        const kept = changed.some(isPriceField) ? [...changed, ...PRICE_FIELDS] : changed;
        return { ...line, text: { ...line.text, ...pick(typed.text, kept) } };
      }
    }),
    costs: rebaseLines(form.costs, now.costs, {
      isEdited: (line) => costChanged(line).length > 0,
      merge: (typed, line) => {
        const changed = costChanged(typed);
        const kept = AMOUNT_FIELDS.some((field) => changed.includes(field)) ? [...changed, ...AMOUNT_FIELDS] : changed;
        return { ...line, text: { ...line.text, ...pick(typed.text, kept) } };
      }
    }),
    newLines: form.newLines
  };
}

/** Whether a refused field still differs from what is stored, and what that is. */
export function storedText(form: OrderForm, line: string | null, field: string): { isChanged: boolean; stored: string } {
  const read = (typed: Record<string, string>, stored: Record<string, string>) => ({
    isChanged: (typed[field] ?? "").trim() !== (stored[field] ?? "").trim(),
    stored: stored[field] ?? ""
  });
  if (line === null) return read(form.text, orderTexts(form.stored));
  const item = form.items.find(({ key }) => key === line);
  if (item) return item.stored ? read(item.text, openedItem(form, item.stored)) : { isChanged: true, stored: "" };
  const cost = form.costs.find(({ key }) => key === line);
  return cost?.stored ? read(cost.text, costTexts(form, cost.stored)) : { isChanged: true, stored: "" };
}

function pick<Field extends string>(texts: Record<Field, string>, fields: readonly Field[]): Partial<Record<Field, string>> {
  return Object.fromEntries(fields.map((field) => [field, texts[field]])) as Partial<Record<Field, string>>;
}
