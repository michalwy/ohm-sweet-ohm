// Must come first: it installs the query-counting client the app's Prisma module then uses.
import { countQueries, queryCountingPrisma } from "./queryCounter";
// Before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, test } from "node:test";

import { placeRefusals } from "../../src/lib/recordEdit";
import {
  addListItem,
  newShoppingListForm,
  openShoppingListForm,
  readInlineListEdit,
  readShoppingListForm,
  rebaseShoppingListForm,
  setListField,
  setListItemField
} from "../../src/lib/shoppingListForm";
import { getPurchaseOrderDetail, removeOrderItem } from "../../src/server/purchase-orders/purchaseOrderMutations";
import { SaveRefusedError } from "../../src/server/recordSave";
import { saveShoppingListForWorkspace } from "../../src/server/shopping-lists/shoppingListActions";
import {
  convertShoppingListToOrder,
  deleteShoppingList,
  getShoppingListDetail,
  removeShoppingListItem,
  updateShoppingList,
  updateShoppingListItem
} from "../../src/server/shopping-lists/shoppingListMutations";
import { saveShoppingList, type ListSaveRefusal, type SaveShoppingListInput } from "../../src/server/shopping-lists/shoppingListSave";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";
import { signInAsOwner } from "./signedInOwner";

/**
 * The save of a whole shopping list (#808): every change in one step or nothing at all, with every refused
 * place named and nothing of somebody else's taken back. What the parts have planned follows the items that
 * are not on an order. The rate service never answers here.
 */

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = (async () => {
    throw new Error("provider unavailable");
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});
after(() => queryCountingPrisma.$disconnect());

async function setup(partCount = 4) {
  const { workspace, owner } = await createApiTestWorkspace("sl-save");
  const workspaceId = workspace.id;
  const suffix = uniqueSuffix();
  const named = (name: string) => ({ workspaceId, name: `${name} ${suffix}`, normalizedName: `${name}-${suffix}` });
  const unit = await prisma.unit.create({ data: { ...named("m"), symbol: "m", allowsFraction: true } });
  const maker = await prisma.organization.create({ data: named("maker") });
  const supplier = await prisma.organization.create({ data: named("supplier") });
  await prisma.part.createMany({
    data: Array.from({ length: partCount }, (_, index) => ({
      workspaceId,
      unitId: unit.id,
      manufacturerId: maker.id,
      catalogNumber: `LIST-${String(index).padStart(4, "0")}-${suffix}`,
      // The last one alone takes fractions.
      divisible: index === partCount - 1
    }))
  });
  const parts = await prisma.part.findMany({ where: { workspaceId }, orderBy: { catalogNumber: "asc" }, select: { id: true } });
  return { workspace, workspaceId, userId: owner.id, supplierId: supplier.id, parts: parts.map((part) => part.id) };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

const save = (f: Fixture, input: Omit<SaveShoppingListInput, "workspaceId" | "userId">) =>
  saveShoppingList({ workspaceId: f.workspaceId, userId: f.userId, ...input });

/** A list with one item of each quantity, of the first parts. */
async function createList(f: Fixture, quantities: string[]) {
  const { listId } = await save(f, {
    list: { create: { name: "Restock", description: "Before winter" } },
    items: { added: quantities.map((quantity, index) => ({ partId: f.parts[index]!, quantity, description: `note ${index}` })) }
  });
  return listId;
}

async function read(f: Fixture, listId: string) {
  const list = await getShoppingListDetail(f.workspaceId, listId);
  assert.ok(list);
  return list;
}

async function shown(f: Fixture, listId: string) {
  const list = await read(f, listId);
  return [
    [list.name, list.description],
    ...list.items.map((item) => [f.parts.indexOf(item.partId), item.quantity, item.description])
  ];
}

async function planned(f: Fixture) {
  const parts = await prisma.part.findMany({
    where: { workspaceId: f.workspaceId },
    orderBy: { catalogNumber: "asc" },
    select: { plannedQty: true }
  });
  return parts.map((part) => part.plannedQty.toFixed());
}

async function convert(f: Fixture, listId: string, itemId: string) {
  const order = await convertShoppingListToOrder({
    workspaceId: f.workspaceId,
    listId,
    selectedItemIds: [itemId],
    supplierId: f.supplierId
  });
  return order.id;
}

async function refusals(run: Promise<unknown>): Promise<ListSaveRefusal[]> {
  try {
    await run;
  } catch (error) {
    assert.ok(error instanceof SaveRefusedError, String(error));
    return error.refusals;
  }
  throw new assert.AssertionError({ message: "the save was not refused" });
}

describe("saving a whole shopping list", () => {
  test("creates the list with its items, in the order they were given", async () => {
    const f = await setup();
    const listId = await createList(f, ["2", "3", "5", "0.5"]);
    assert.deepEqual(await shown(f, listId), [
      ["Restock", "Before winter"],
      [0, "2", "note 0"],
      [1, "3", "note 1"],
      [2, "5", "note 2"],
      [3, "0.5", "note 3"]
    ]);
    assert.deepEqual(await planned(f), ["2", "3", "5", "0.5"]);
    const { createdByUserId } = await prisma.shoppingList.findUniqueOrThrow({ where: { id: listId } });
    assert.equal(createdByUserId, f.userId);
  });

  test("name, notes, changed, removed and added items go in one step, and Planned follows", async () => {
    const f = await setup();
    const listId = await createList(f, ["2", "3", "5"]);
    const seen = await read(f, listId);
    const [first, second, third] = seen.items;
    await save(f, {
      list: { id: listId, change: { seen, set: { name: " Spring ", description: " " } } },
      items: {
        changed: [
          { id: first!.id, seen: first!, set: { quantity: "7" } },
          { id: third!.id, seen: third!, set: { description: null } }
        ],
        removed: [{ id: second!.id, seen: second! }],
        added: [
          { partId: f.parts[3]!, quantity: "1.25" },
          { partId: f.parts[0]!, quantity: "10", description: "for the other bench" }
        ]
      }
    });
    assert.deepEqual(await shown(f, listId), [
      ["Spring", null],
      [0, "7", "note 0"],
      [2, "5", null],
      [3, "1.25", null],
      [0, "10", "for the other bench"]
    ]);
    assert.deepEqual(await planned(f), ["17", "0", "5", "1.25"]);
  });

  test("one bad item among many refuses them all, and every bad place is named", async () => {
    const f = await setup();
    const listId = await createList(f, ["2", "3", "5"]);
    const seen = await read(f, listId);
    const before = await shown(f, listId);
    const [first, second, third] = seen.items;
    const elsewhere = await setup(1);

    assert.deepEqual(
      await refusals(
        save(f, {
          list: { id: listId, change: { seen, set: { description: "typed" } } },
          items: {
            changed: [
              { id: first!.id, seen: first!, set: { quantity: "8" } },
              { id: second!.id, seen: second!, set: { quantity: "1.5" } }
            ],
            added: [{ partId: f.parts[3]!, quantity: "1" }]
          }
        })
      ),
      [{ on: "item", list: "changed", index: 1, fields: ["quantity"], code: "fractional-quantity-not-allowed" }]
    );
    assert.deepEqual(
      await refusals(
        save(f, {
          list: { id: listId, change: { seen, set: { name: "  " } } },
          items: {
            removed: [{ id: first!.id, seen: first! }],
            changed: [
              { id: first!.id, seen: first!, set: { quantity: "8" } },
              { id: "no-item", seen: second!, set: { quantity: "8" } },
              { id: third!.id, seen: third!, set: { quantity: "0" } }
            ],
            added: [
              { partId: f.parts[3]!, quantity: "NaN" },
              { partId: elsewhere.parts[0]!, quantity: "" },
              { partId: f.parts[0]!, quantity: "0.5" }
            ]
          }
        })
      ),
      [
        { on: "list", fields: ["name"], code: "name-required" },
        { on: "item", list: "changed", index: 0, fields: [], code: "shopping-list-item-not-found" },
        { on: "item", list: "changed", index: 1, fields: [], code: "shopping-list-item-not-found" },
        { on: "item", list: "changed", index: 2, fields: ["quantity"], code: "invalid-quantity" },
        { on: "item", list: "added", index: 0, fields: ["quantity"], code: "invalid-quantity" },
        { on: "item", list: "added", index: 1, fields: ["partId"], code: "part-not-found" },
        { on: "item", list: "added", index: 1, fields: ["quantity"], code: "missing-required-fields" },
        { on: "item", list: "added", index: 2, fields: ["quantity"], code: "fractional-quantity-not-allowed" }
      ]
    );
    assert.deepEqual(await shown(f, listId), before);
    assert.deepEqual(await planned(f), ["2", "3", "5", "0"]);

    // A list that cannot be created leaves none behind.
    const lists = await prisma.shoppingList.count({ where: { workspaceId: f.workspaceId } });
    await refusals(save(f, { list: { create: { name: "New" } }, items: { added: [{ partId: f.parts[0]!, quantity: "0.5" }] } }));
    assert.equal(await prisma.shoppingList.count({ where: { workspaceId: f.workspaceId } }), lists);
  });

  test("nothing of somebody else's is taken back, and what was not named is left alone", async () => {
    const f = await setup();
    const { workspaceId } = f;
    const listId = await createList(f, ["2", "3", "5"]);
    const seen = await read(f, listId);
    const [first, second, third] = seen.items;
    await updateShoppingList({ workspaceId, listId, name: "Theirs", description: "Before winter" });
    await updateShoppingListItem({ workspaceId, listId, itemId: first!.id, quantity: "20", description: "note 0" });
    await updateShoppingListItem({ workspaceId, listId, itemId: second!.id, quantity: "3", description: "theirs" });
    await removeShoppingListItem({ workspaceId, listId, itemId: third!.id });

    assert.deepEqual(
      await refusals(
        save(f, {
          list: { id: listId, change: { seen, set: { name: "Mine" } } },
          items: {
            changed: [
              { id: first!.id, seen: first!, set: { quantity: "4" } },
              { id: third!.id, seen: third!, set: { quantity: "4" } }
            ],
            removed: [{ id: second!.id, seen: second! }]
          }
        })
      ),
      [
        { on: "list", fields: ["name"], code: "changed-meanwhile" },
        { on: "item", list: "removed", index: 0, fields: ["description"], code: "changed-meanwhile" },
        { on: "item", list: "changed", index: 1, fields: [], code: "shopping-list-item-not-found" },
        { on: "item", list: "changed", index: 0, fields: ["quantity"], code: "changed-meanwhile" }
      ]
    );
    // Other fields than theirs: both stay.
    await save(f, {
      list: { id: listId, change: { seen, set: { description: "Mine" } } },
      items: { changed: [{ id: first!.id, seen: first!, set: { description: "mine" } }] }
    });
    assert.deepEqual(await shown(f, listId), [
      ["Theirs", "Mine"],
      [0, "20", "mine"],
      [1, "3", "theirs"]
    ]);
    assert.deepEqual(await planned(f), ["20", "3", "0", "0"]);

    await deleteShoppingList({ workspaceId, listId });
    assert.deepEqual(await refusals(save(f, { list: { id: listId } })), [
      { on: "list", fields: [], code: "shopping-list-not-found" }
    ]);
  });

  test("an item put on an order while the dialog was open is not changed unseen; seen, it leaves Planned alone", async () => {
    const f = await setup();
    const { workspaceId } = f;
    const listId = await createList(f, ["2", "3"]);
    let form = openShoppingListForm(await read(f, listId));
    const [first, second] = form.items.map(({ key }) => key);
    form = setListItemField(setListField(form, "name", "Mine"), first!, "quantity", "6");
    const orderId = await convert(f, listId, first!);

    const sent = readShoppingListForm(form);
    const refused = await refusals(save(f, sent.input));
    assert.deepEqual(placeRefusals(refused, sent.places), [
      { line: first, fields: ["orderedInPurchaseOrderId"], code: "changed-meanwhile" }
    ]);
    assert.deepEqual((await shown(f, listId))[0], ["Restock", "Before winter"]);

    // On the list as it is now: the order keeps its quantity, and what is planned is the order's.
    await save(f, readShoppingListForm(rebaseShoppingListForm(form, await read(f, listId))).input);
    assert.deepEqual(await shown(f, listId), [["Mine", "Before winter"], [0, "6", "note 0"], [1, "3", "note 1"]]);
    const order = await getPurchaseOrderDetail(workspaceId, orderId);
    assert.equal(order!.items[0]!.quantity, "2");
    assert.deepEqual(await planned(f), ["2", "3", "0", "0"]);

    // The same the other way, and for removing.
    const ordered = await read(f, listId);
    await removeOrderItem({ workspaceId, orderId, itemId: order!.items[0]!.id });
    await convert(f, listId, second!);
    assert.deepEqual(
      await refusals(save(f, { list: { id: listId }, items: { removed: ordered.items.map((item) => ({ id: item.id, seen: item })) } })),
      [0, 1].map((index) => ({ on: "item", list: "removed", index, fields: ["orderedInPurchaseOrderId"], code: "changed-meanwhile" }))
    );
    const now = await read(f, listId);
    await save(f, { list: { id: listId }, items: { removed: now.items.map((item) => ({ id: item.id, seen: item })) } });
    assert.deepEqual(await planned(f), ["0", "3", "0", "0"]);
  });

  test("two saves at once: the second one sees what the first one left", async () => {
    const f = await setup();
    const listId = await createList(f, ["2", "3"]);
    const seen = await read(f, listId);
    const results = await Promise.allSettled(
      ["4", "9"].map((quantity) =>
        save(f, { list: { id: listId }, items: { changed: seen.items.map((item) => ({ id: item.id, seen: item, set: { quantity } })) } })
      )
    );
    assert.deepEqual(results.map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
    const quantity = (await read(f, listId)).items[0]!.quantity;
    assert.deepEqual(await planned(f), [quantity, quantity, "0", "0"]);
  });

  test("a fraction from before stays while the description is edited", async () => {
    const f = await setup();
    const listId = await createList(f, ["2"]);
    const { id } = (await read(f, listId)).items[0]!;
    await prisma.shoppingListItem.update({ where: { id }, data: { quantity: "2.5" } });
    const [item] = (await read(f, listId)).items;
    await save(f, { list: { id: listId }, items: { changed: [{ id, seen: item!, set: { description: "new", quantity: "2.50" } }] } });
    assert.deepEqual((await shown(f, listId))[1], [0, "2.5", "new"]);
  });

  test("the number of statements does not grow with the items", async () => {
    const count = async (size: number) => {
      const f = await setup(2 * size + 1);
      const listId = await createList(f, Array.from({ length: size }, (_, index) => String(index + 1)));
      const seen = await read(f, listId);
      const third = Math.floor(size / 3);
      return countQueries(() =>
        save(f, {
          list: { id: listId, change: { seen, set: { name: "typed" } } },
          items: {
            removed: seen.items.slice(0, third).map((item) => ({ id: item.id, seen: item })),
            changed: seen.items.slice(third).map((item) => ({ id: item.id, seen: item, set: { quantity: "200" } })),
            added: f.parts.slice(size).map((partId) => ({ partId, quantity: "1" }))
          }
        })
      );
    };
    const [few, many] = [await count(6), await count(100)];
    console.log(`save: ${few.queries} statements for 6 items, ${many.queries} for 100`);
    assert.equal(many.queries, few.queries);
    assert.equal(many.roundTrips, few.roundTrips);
  });

  test("the app's action saves what the dialog and the preview send, and passes every refused place on", async () => {
    const f = await setup();
    const cookie = await signInAsOwner(f.workspaceId);
    const act = (input: Omit<Parameters<typeof saveShoppingListForWorkspace>[0], "workspaceSlug">) =>
      runInRequest(cookie, () => saveShoppingListForWorkspace({ workspaceSlug: f.workspace.slug, ...input }));
    const part = { id: f.parts[0]!, catalogNumber: "", manufacturerName: null, description: null };

    const typed = addListItem(setListField(newShoppingListForm(), "name", "From the dialog"), part, "3").form;
    const created = await act(readShoppingListForm(typed).input);
    assert.ok(created.ok, JSON.stringify(created));
    const { listId } = created.data;

    const list = await read(f, listId);
    const inline = readInlineListEdit(list, { item: list.items[0]!.id, field: "quantity" }, "4");
    assert.ok(inline.kind === "save");
    assert.ok((await act(inline.input)).ok);
    assert.deepEqual(await shown(f, listId), [["From the dialog", null], [0, "4", null]]);

    // The preview showed 3: somebody else's 4 is not written over.
    const refused = await act(inline.input);
    assert.ok(!refused.ok);
    assert.equal(refused.error, "changed-meanwhile");
    assert.deepEqual(refused.refusals, [{ on: "item", list: "changed", index: 0, fields: ["quantity"], code: "changed-meanwhile" }]);
  });
});
