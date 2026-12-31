import assert from "node:assert/strict";
import { describe, test } from "node:test";

import "./withoutServerActions";

import { describeListProblem, type ShoppingListProblemCopy } from "@/app/shopping-list-problems";
import { keepLine, placeRefusals, problemsLeft, removeLine, type EditProblem } from "@/lib/recordEdit";
import {
  addListItem,
  addListParts,
  isEstimateCurrent,
  isTotalCurrent,
  newShoppingListForm,
  openShoppingListForm,
  partsOnList,
  readInlineListEdit,
  readShoppingListForm,
  rebaseShoppingListForm,
  setListField,
  setListItemField,
  storedText,
  type ShoppingListForm
} from "@/lib/shoppingListForm";
import type { ShoppingListDetail, ShoppingListItem } from "@/server/shopping-lists/shoppingListMutations";

/** What the large dialog and the preview of a shopping list make of what is typed (#808). */

const item = (id: string, change: Partial<ShoppingListItem> = {}) =>
  ({
    id,
    partId: `part-${id}`,
    partCatalogNumber: `CAT-${id}`,
    partDescription: null,
    manufacturerName: "Maker",
    quantity: "2",
    description: null,
    orderedInPurchaseOrderId: null,
    orderedInPurchaseOrderNumber: null,
    orderedInPurchaseOrderSupplierName: null,
    ...change
  }) as ShoppingListItem;
const onOrder = { orderedInPurchaseOrderId: "po-1", orderedInPurchaseOrderNumber: "PO-7" };
const list = {
  id: "list-1",
  name: "Restock",
  description: null,
  items: [item("a"), item("b", { quantity: "10", description: "spares" }), item("c", onOrder)]
} as unknown as ShoppingListDetail;
const seen = { quantity: "2", description: null, orderedInPurchaseOrderId: null };
const part = (id: string) => ({ id: `part-${id}`, catalogNumber: `CAT-${id}`, manufacturerName: "Maker", description: null });
const open = () => openShoppingListForm(list);
const texts = (form: ShoppingListForm) => form.items.map(({ key, text }) => [key, text.quantity, text.description]);

describe("what a save sends", () => {
  test("nothing while nothing is changed, spaces and a value typed back included", () => {
    let form = setListField(open(), "name", " Restock ");
    form = setListItemField(setListItemField(form, "a", "quantity", "3"), "a", "quantity", "2");
    form = { ...form, items: keepLine(removeLine(form.items, "b"), "b") };
    const { count, input } = readShoppingListForm(form);
    assert.equal(count, 0);
    assert.deepEqual(input, { list: { id: "list-1" }, items: { added: [], changed: [], removed: [] } });
  });

  test("only what was typed, beside what was seen", () => {
    let form = setListField(open(), "description", "Before winter");
    form = setListItemField(form, "a", "description", "urgent");
    form = { ...form, items: removeLine(form.items, "b") };
    form = setListItemField(addListItem(form, part("d")).form, "new-1", "quantity", " 4 ");
    const { count, input, places, problems } = readShoppingListForm(form);
    assert.equal(count, 4);
    assert.deepEqual(problems, []);
    assert.deepEqual(input, {
      list: { id: "list-1", change: { seen: { name: "Restock", description: null }, set: { description: "Before winter" } } },
      items: {
        added: [{ partId: "part-d", quantity: "4", description: null }],
        changed: [{ id: "a", seen, set: { description: "urgent" } }],
        removed: [{ id: "b", seen: { quantity: "10", description: "spares", orderedInPurchaseOrderId: null } }]
      }
    });
    assert.deepEqual(places.item, { added: ["new-1"], changed: ["a"], removed: ["b"] });
  });

  test("a new list is created with its items, and needs a name and quantities", () => {
    const empty = addListItem(newShoppingListForm(), part("a"), "0").form;
    assert.deepEqual(readShoppingListForm(empty).problems, [
      { line: null, fields: ["name"], code: "name-required" },
      { line: "new-1", fields: ["quantity"], code: "invalid-quantity" }
    ]);
    const form = setListItemField(setListField(empty, "name", "New"), "new-1", "quantity", "1.5");
    assert.deepEqual(readShoppingListForm(form).input, {
      list: { create: { name: "New", description: null } },
      items: { added: [{ partId: "part-a", quantity: "1.5", description: null }], changed: [], removed: [] }
    });
  });
});

describe("several parts at once", () => {
  test("add to an open line of the part; one that is on an order or taken out gets a new line", () => {
    const form = { ...open(), items: removeLine(open().items, "b") };
    const added = ["a", "b", "c", "d"].map((id) => ({ part: part(id), quantity: "0.5" }));
    assert.deepEqual(texts(addListParts(form, added)), [
      ["a", "2.5", ""],
      ["b", "10", "spares"],
      ["c", "2", ""],
      ["new-1", "0.5", ""],
      ["new-2", "0.5", ""],
      ["new-3", "0.5", ""]
    ]);
  });

  test("the picker names the quantity of the line it would add to", () => {
    const form = addListItem(open(), part("c"), "5").form;
    assert.deepEqual([...partsOnList(form)], [["part-c", "5"], ["part-a", "2"], ["part-b", "10"]]);
  });
});

test("an estimate stands for the saved quantity only", () => {
  const typed = (key: string, quantity: string) => setListItemField(open(), key, "quantity", quantity);
  const isLineCurrent = (form: ShoppingListForm, key: string) => isEstimateCurrent(form.items.find((line) => line.key === key)!);
  assert.equal(isLineCurrent(typed("a", "2.0"), "a"), true);
  assert.equal(isLineCurrent(typed("a", "3"), "a"), false);
  assert.equal(isTotalCurrent(setListItemField(open(), "a", "description", "x")), true);
  assert.equal(isTotalCurrent(typed("a", "3")), false);
  assert.equal(isTotalCurrent({ ...open(), items: removeLine(open().items, "a") }), false);
  assert.equal(isTotalCurrent(addListItem(open(), part("d")).form), false);
  // On an order, it is in no total.
  assert.equal(isTotalCurrent(typed("c", "3")), true);
});

describe("after somebody else changed the list", () => {
  const now = {
    ...list,
    name: "Restock 2027",
    items: [item("a", { quantity: "7", ...onOrder }), item("c", onOrder), item("e")]
  } as ShoppingListDetail;
  let form = setListField(open(), "description", "mine");
  form = setListItemField(setListItemField(form, "a", "quantity", "5"), "b", "description", "mine too");
  const rebased = rebaseShoppingListForm(form, now);
  const copy = new Proxy({} as ShoppingListProblemCopy, {
    get: (_, key) => (key === "orderedMeanwhile" ? "on {order}" : key)
  });
  const say = (problem: EditProblem, current = rebased) =>
    describeListProblem(problem, {
      copy,
      form: current,
      getErrorMessage: (code) => `page: ${code}`
    });

  test("what was typed stays, on the values of now; an edited item that is gone would be added again", () => {
    assert.deepEqual(rebased.text, { name: "Restock 2027", description: "mine" });
    assert.deepEqual(texts(rebased), [["a", "5", ""], ["c", "2", ""], ["e", "2", ""], ["b", "10", "mine too"]]);
    assert.deepEqual(rebased.items.at(-1)?.stored, null);
  });

  test("every refusal finds its line and says what is there now", () => {
    const problems = placeRefusals(
      [
        { on: "item", list: "changed", index: 0, fields: ["quantity", "orderedInPurchaseOrderId"], code: "changed-meanwhile" },
        { on: "item", list: "changed", index: 1, fields: [], code: "shopping-list-item-not-found" },
        { on: "list", fields: ["description"], code: "changed-meanwhile" }
      ],
      readShoppingListForm(form).places
    );
    const left = (current: ShoppingListForm) =>
      problemsLeft(problems, { lines: current.items, storedText: (line, field) => storedText(current, line, field) });
    assert.deepEqual(
      left(rebased).map((problem) => [problem.line, say(problem)]),
      [
        ["a", "Somebody changed this while you were editing. It is now 7; saving puts yours in its place."],
        ["a", "on PO-7"],
        ["b", "Somebody removed this while you were editing. Saving adds it again."],
        [null, "Somebody changed this while you were editing. It is now empty; saving puts yours in its place."]
      ]
    );
    // Typed the same as is there now: nothing is left to save on the item, nor to say.
    const same = rebaseShoppingListForm(setListItemField(form, "a", "quantity", "7"), now);
    assert.deepEqual(left(same).map(({ line }) => line), ["b", null]);
  });

  test("the other words", () => {
    const at = (code: string, fields: string[] = []) => say({ line: "c", fields, code });
    assert.equal(at("name-required", ["name"]), "nameRequired");
    assert.equal(at("invalid-quantity", ["quantity"]), "quantityRequired");
    assert.equal(at("fractional-quantity-not-allowed", ["quantity"]), "page: fractional-quantity-not-allowed");
    assert.equal(at("part-not-found"), "partGone");
    assert.equal(at("shopping-list-not-found"), "listGone");
    assert.equal(say({ line: "e", fields: ["orderedInPurchaseOrderId"], code: "changed-meanwhile" }), "offOrderMeanwhile");
  });
});

describe("one value of the preview", () => {
  const edit = (id: string | null, field: "quantity" | "description", text: string) =>
    readInlineListEdit(list, { item: id, field } as Parameters<typeof readInlineListEdit>[1], text);

  test("sends that value alone, beside what was seen", () => {
    assert.deepEqual(edit("a", "quantity", " 3 "), {
      kind: "save",
      input: { list: { id: "list-1" }, items: { changed: [{ id: "a", seen, set: { quantity: "3" } }] } }
    });
    assert.deepEqual(edit("a", "description", "x"), {
      kind: "save",
      input: { list: { id: "list-1" }, items: { changed: [{ id: "a", seen, set: { description: "x" } }] } }
    });
    assert.deepEqual(edit(null, "description", "x"), {
      kind: "save",
      input: { list: { id: "list-1", change: { seen: { name: "Restock", description: null }, set: { description: "x" } } } }
    });
  });

  test("nothing for the same value, and says what cannot be", () => {
    for (const same of [edit("a", "quantity", "2.00"), edit("b", "description", " spares "), edit(null, "description", " ")]) {
      assert.deepEqual(same, { kind: "unchanged" });
    }
    const refused = (id: string, field: string, code: string) => ({ kind: "refused", problem: { line: id, fields: [field], code } });
    assert.deepEqual(edit("a", "quantity", "0"), refused("a", "quantity", "invalid-quantity"));
    assert.deepEqual(edit("a", "quantity", ""), refused("a", "quantity", "invalid-quantity"));
    assert.deepEqual(edit("z", "quantity", "1"), refused("z", "quantity", "shopping-list-item-not-found"));
  });
});
