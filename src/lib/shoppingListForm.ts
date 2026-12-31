// Isomorphic: what the large shopping list dialog and the list's preview (#808) hold of a list, what counts
// as changed, and what they send to the save of a whole list. No React and no server code here.

import { addTypedQuantities, readPlainDecimal, subtractPlainDecimals } from "@/lib/plainDecimal";
import {
  changedFields,
  compareText,
  noLinePlaces,
  pickTexts,
  rebaseLines,
  textOrNull,
  type EditedLine,
  type EditProblem,
  type InlineChange,
  type LinePart,
  type LinePlaces,
  type StoredText
} from "@/lib/recordEdit";
import type { ShoppingListDetail, ShoppingListItem } from "@/server/shopping-lists/shoppingListMutations";
import type { SaveShoppingListInput } from "@/server/shopping-lists/shoppingListSave";

const LIST_FIELDS = ["name", "description"] as const;
const ITEM_FIELDS = ["quantity", "description"] as const;
/** Refused when an item was put on an order, or taken off it, while somebody edited it. It is no field. */
export const ORDERED = "orderedInPurchaseOrderId";

export type ListField = (typeof LIST_FIELDS)[number];
export type ListItemField = (typeof ITEM_FIELDS)[number];

type ListTexts = Record<ListField, string>;
type ItemTexts = Record<ListItemField, string>;

export type ListItemLine = EditedLine<ShoppingListItem> & { part: LinePart; text: ItemTexts };

export type ShoppingListForm = {
  /** The list as it was read; null for a new one. */
  stored: ShoppingListDetail | null;
  text: ListTexts;
  /** What the fields say without anything typed. */
  opened: ListTexts;
  items: ListItemLine[];
  /** How many new lines were made, for their keys. */
  newLines: number;
};

type SaveItems = NonNullable<SaveShoppingListInput["items"]>;
export type SaveListInput = { list: SaveShoppingListInput["list"]; items: Required<SaveItems> };

const listTexts = (list: ShoppingListDetail): ListTexts => ({ name: list.name, description: list.description ?? "" });
const itemTexts = (item: ShoppingListItem): ItemTexts => ({
  quantity: item.quantity,
  description: item.description ?? ""
});

export function openShoppingListForm(list: ShoppingListDetail): ShoppingListForm {
  return {
    stored: list,
    text: listTexts(list),
    opened: listTexts(list),
    items: list.items.map((item) => ({
      key: item.id,
      stored: item,
      isRemoved: false,
      part: {
        id: item.partId,
        catalogNumber: item.partCatalogNumber,
        manufacturerName: item.manufacturerName,
        description: item.partDescription
      },
      text: itemTexts(item)
    })),
    newLines: 0
  };
}

export function newShoppingListForm(): ShoppingListForm {
  const opened = { name: "", description: "" };
  return { stored: null, text: opened, opened, items: [], newLines: 0 };
}

// --- Typing ---

export function setListField(form: ShoppingListForm, field: ListField, value: string): ShoppingListForm {
  return { ...form, text: { ...form.text, [field]: value } };
}

export function setListItemField(
  form: ShoppingListForm,
  key: string,
  field: ListItemField,
  value: string
): ShoppingListForm {
  return {
    ...form,
    items: form.items.map((line) => (line.key === key ? { ...line, text: { ...line.text, [field]: value } } : line))
  };
}

export function addListItem(
  form: ShoppingListForm,
  part: LinePart,
  quantity = "1"
): { form: ShoppingListForm; key: string } {
  const key = `new-${form.newLines + 1}`;
  const line: ListItemLine = { key, stored: null, isRemoved: false, part, text: { quantity, description: "" } };
  return { form: { ...form, items: [...form.items, line], newLines: form.newLines + 1 }, key };
}

const isOpenLine = (line: ListItemLine) => !line.isRemoved && !line.stored?.orderedInPurchaseOrderId;

/**
 * Several parts at once: one that is on the list already, on a line that is not on an order yet, gets more of
 * it; any other gets a line of its own.
 */
export function addListParts(
  form: ShoppingListForm,
  added: Array<{ part: LinePart; quantity: string }>
): ShoppingListForm {
  return added.reduce((current, { part, quantity }) => {
    const line = current.items.find((item) => item.part.id === part.id && isOpenLine(item));
    const sum = line && addTypedQuantities(line.text.quantity, quantity);
    return line && sum
      ? setListItemField(current, line.key, "quantity", sum)
      : addListItem(current, part, quantity).form;
  }, form);
}

/** What the picker says of a part that is on the list: the quantity of the line it would be added to, if any. */
export function partsOnList(form: ShoppingListForm): Map<string, string> {
  const lines = form.items.filter((line) => !line.isRemoved);
  // An open line last, so that it is the one that counts.
  const [ordered, open] = [lines.filter((line) => !isOpenLine(line)), lines.filter(isOpenLine)];
  return new Map([...ordered, ...open].map((line) => [line.part.id, line.text.quantity]));
}

const isSameQuantity = (typed: string, stored: string) => {
  const quantity = readPlainDecimal(typed);
  return quantity !== null && subtractPlainDecimals(quantity, stored) === "0";
};

/** The estimate of a line is worked out by the server for the saved quantity, so it follows with the save. */
export function isEstimateCurrent(line: ListItemLine): boolean {
  return line.stored !== null && isSameQuantity(line.text.quantity, line.stored.quantity);
}

/** Whether the list's estimated total still says what the lines do. A line on an order is not in it. */
export function isTotalCurrent(form: ShoppingListForm): boolean {
  return form.items.every(
    (line) => Boolean(line.stored?.orderedInPurchaseOrderId) || (!line.isRemoved && isEstimateCurrent(line))
  );
}

// --- What a save sends ---

export type ReadShoppingListForm = {
  /** How many changes are not saved: a field of the list is one, and so is each item. */
  count: number;
  input: SaveListInput;
  /** The keys of the lines in the lists that are sent, where a refusal points. */
  places: { item: LinePlaces };
  /** What the save would refuse anyway. The input is sent only without any. */
  problems: EditProblem[];
};

const changedItemFields = (line: ListItemLine): readonly ListItemField[] =>
  line.stored ? changedFields(ITEM_FIELDS, line.text, itemTexts(line.stored)) : ITEM_FIELDS;

const isPositive = (typed: string) => Number(readPlainDecimal(typed) ?? 0) > 0;

export function readShoppingListForm(form: ShoppingListForm): ReadShoppingListForm {
  const { stored: list, text, opened } = form;
  const problems: EditProblem[] = [];
  const places = noLinePlaces();
  const items: SaveListInput["items"] = { added: [], changed: [], removed: [] };
  const listChanged = changedFields(LIST_FIELDS, text, opened);
  if (!text.name.trim()) problems.push({ line: null, fields: ["name"], code: "name-required" });

  for (const line of form.items) {
    const { stored, key, part } = line;
    if (stored && line.isRemoved) {
      items.removed.push({ id: stored.id, seen: seenItem(stored) });
      places.removed.push(key);
      continue;
    }
    const changed = changedItemFields(line);
    if (changed.length === 0) continue;
    if (changed.includes("quantity") && !isPositive(line.text.quantity)) {
      problems.push({ line: key, fields: ["quantity"], code: "invalid-quantity" });
    }
    const quantity = line.text.quantity.trim();
    const description = textOrNull(line.text.description);
    if (stored) {
      const set = {
        ...(changed.includes("quantity") && { quantity }),
        ...(changed.includes("description") && { description })
      };
      items.changed.push({ id: stored.id, seen: seenItem(stored), set });
      places.changed.push(key);
    } else {
      items.added.push({ partId: part.id, quantity, description });
      places.added.push(key);
    }
  }

  const typed = { name: text.name.trim(), description: textOrNull(text.description) };
  return {
    count: Object.values(places).reduce((sum, keys) => sum + keys.length, listChanged.length),
    input: {
      list: list
        ? { id: list.id, ...(listChanged.length > 0 && { change: { seen: seenList(list), set: pickSet(typed, listChanged) } }) }
        : { create: typed },
      items
    },
    places: { item: places },
    problems
  };
}

type ListSet = { name?: string; description?: string | null };
const pickSet = (typed: Required<ListSet>, fields: ListField[]): ListSet =>
  Object.fromEntries(fields.map((field) => [field, typed[field]]));

const seenList = ({ name, description }: ShoppingListDetail) => ({ name, description });
const seenItem = ({ quantity, description, orderedInPurchaseOrderId }: ShoppingListItem) => ({
  quantity,
  description,
  orderedInPurchaseOrderId
});

// --- A refused save ---

/** What was typed, on the list as it is now: after a refusal because somebody else changed it. */
export function rebaseShoppingListForm(form: ShoppingListForm, list: ShoppingListDetail): ShoppingListForm {
  const now = openShoppingListForm(list);
  return {
    ...now,
    text: { ...now.text, ...pickTexts(form.text, changedFields(LIST_FIELDS, form.text, form.opened)) },
    items: rebaseLines(form.items, now.items, {
      isEdited: (line) => changedItemFields(line).length > 0,
      merge: (typed, line) => ({ ...line, text: { ...line.text, ...pickTexts(typed.text, changedItemFields(typed)) } })
    }),
    newLines: form.newLines
  };
}

/** What is stored now where a field was refused. Of an order: its number, while the item is still changed. */
export function storedText(form: ShoppingListForm, line: string | null, field: string): StoredText {
  if (line === null) return compareText(form.text, form.opened, field);
  const item = form.items.find(({ key }) => key === line);
  if (!item?.stored) return { isChanged: true, stored: "" };
  if (field !== ORDERED) return compareText(item.text, itemTexts(item.stored), field);
  const { orderedInPurchaseOrderId, orderedInPurchaseOrderNumber, orderedInPurchaseOrderSupplierName } = item.stored;
  return {
    isChanged: item.isRemoved || changedItemFields(item).length > 0,
    stored: orderedInPurchaseOrderId
      ? (orderedInPurchaseOrderNumber ?? orderedInPurchaseOrderSupplierName ?? orderedInPurchaseOrderId)
      : ""
  };
}

// --- One value of the preview ---

/** One value: of an item, by its id, or of the list itself. */
export type InlineListPlace = { item: string; field: ListItemField } | { item: null; field: "description" };

/** What a typed text does to the list as it is now. */
export function readInlineListEdit(
  list: ShoppingListDetail,
  { item: itemId, field }: InlineListPlace,
  typed: string
): InlineChange<Pick<SaveListInput, "list"> & { items?: SaveItems }> {
  const text = textOrNull(typed);
  if (itemId === null) {
    if (text === list.description) return { kind: "unchanged" };
    return { kind: "save", input: { list: { id: list.id, change: { seen: seenList(list), set: { description: text } } } } };
  }
  const item = list.items.find(({ id }) => id === itemId);
  if (!item) return { kind: "refused", problem: { line: itemId, fields: [field], code: "shopping-list-item-not-found" } };
  if (field === "quantity" && !isPositive(typed)) {
    return { kind: "refused", problem: { line: itemId, fields: [field], code: "invalid-quantity" } };
  }
  if (field === "quantity" ? isSameQuantity(typed, item.quantity) : text === item.description) return { kind: "unchanged" };
  const set = field === "quantity" ? { quantity: typed.trim() } : { description: text };
  return {
    kind: "save",
    input: { list: { id: list.id }, items: { changed: [{ id: item.id, seen: seenItem(item), set }] } }
  };
}
