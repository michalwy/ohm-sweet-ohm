// Must come first: it installs the query-counting client the app's Prisma module then uses.
import { countQueries } from "./queryCounter";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createBomLineItem, getBomLineItems, type BomLineItemInput } from "../../src/server/designs/bomLineItems";
import { PERMISSIONS, type PermissionKey } from "../../src/server/access-control/permissions";
import { getLineMatches } from "../../src/server/designs/lineMatches";
import { createAttribute } from "../../src/server/parts/attributeMutations";
import { createPartCategory } from "../../src/server/parts/categories";
import { getPartsListPage } from "../../src/server/parts/getParts";
import { setup } from "./designParameterFixtures";
import { prisma } from "./ownerPrisma";

/** The parts that match a saved BOM line, as the BOM tab lists them (#873). */

async function workshop(label: string) {
  const f = await setup(`matches-${label}`);
  const { workspaceId, scope } = f;
  const category = await createPartCategory({ workspaceId, parentId: null, name: "Cables", isAssignable: true });
  const colour = await createAttribute({
    workspaceId,
    name: "Colour",
    type: "CHOICE",
    choiceOptions: ["black", "white", "red"].map((label, sortOrder) => ({ label, sortOrder }))
  });

  const cable = async (catalogNumber: string, colourName: string, divisible: boolean, onHand: number) => {
    const id = await f.part(catalogNumber, divisible, onHand);
    const choiceOptionId = colour.choiceOptions.find((option) => option.label === colourName)!.id;
    await prisma.part.update({ where: { id }, data: { primaryCategoryId: category.id } });
    await prisma.partAttributeValue.create({
      data: { workspaceId, partId: id, attributeId: colour.id, choiceOptionId, displayValue: colourName }
    });
    return id;
  };
  const parts = {
    "A-BLACK": await cable("A-BLACK", "black", false, 0),
    "B-BLACK": await cable("B-BLACK", "black", true, 12),
    "C-WHITE": await cable("C-WHITE", "white", false, 0),
    "D-WHITE": await cable("D-WHITE", "white", false, 5)
  };
  const { revisionId } = await f.design("Cord", [
    { name: "Colour", symbol: "C", attributeId: colour.id, defaultValue: "white" },
    { name: "Length", symbol: "L", unit: "m", defaultValue: "0.5", minValue: "0.1", maxValue: "10" }
  ]);

  const line = async (designators: string, input: Partial<BomLineItemInput>) => {
    const created = await createBomLineItem({ ...scope, revisionId, input: { designators, matchers: [], ...input } });
    assert.ok(created.ok, JSON.stringify(created));
    return created.data.id;
  };
  const is = (rawValue: string, parameter?: string) => ({
    categoryId: category.id,
    matchers: [{ attributeId: colour.id, operator: "EQ" as const, rawValue, parameter }]
  });
  const matches = (lineItemId: string, change: Partial<Parameters<typeof getLineMatches>[0]> = {}) =>
    getLineMatches({ ...scope, lineItemId, limit: 10, permissions: new Set(["admin"] as const), ...change });

  return { ...f, category, colour, parts, revisionId, line, is, matches };
}

const without = (...denied: PermissionKey[]) => ({
  permissions: new Set(PERMISSIONS.filter((permission) => permission !== "admin" && !denied.includes(permission)))
});
const names = ({ parts }: Awaited<ReturnType<typeof getLineMatches>>) => parts.map((part) => part.catalogNumber);

describe("getLineMatches", () => {
  test("lists the parts that the count of each line counts, those in stock first", async () => {
    const w = await workshop("lines");
    const expected: Record<string, string[]> = {
      W1: ["B-BLACK", "A-BLACK"],
      W2: ["B-BLACK", "D-WHITE", "A-BLACK", "C-WHITE"],
      W3: ["C-WHITE"],
      W4: [],
      W5: ["D-WHITE", "C-WHITE"],
      W6: ["B-BLACK"],
      W7: ["B-BLACK"],
      W8: []
    };
    await w.line("W1", w.is("black"));
    await w.line("W2", { categoryId: w.category.id });
    // Pinned: that part, also when it is not in stock.
    await w.line("W3", { pinnedPartId: w.parts["C-WHITE"] });
    await w.line("W4", w.is("red"));
    // By a parameter, at its default.
    await w.line("W5", w.is("", "C"));
    // A fraction, typed or worked out at the default, takes divisible parts only.
    await w.line("W6", { ...w.is("black"), quantityPerDesignator: "0.5" });
    await w.line("W7", { ...w.is("black"), quantityPerDesignator: "L" });
    const archived = await w.part("OLD", false, 3);
    await w.line("W8", { pinnedPartId: archived });
    await prisma.part.update({ where: { id: archived }, data: { isArchived: true } });

    const lines = await getBomLineItems({ ...w.scope, revisionId: w.revisionId });
    assert.equal(lines.length, 8);
    for (const line of lines) {
      const matches = await w.matches(line.id);
      assert.deepEqual(names(matches), expected[line.designators], line.designators);
      assert.equal(matches.count, line.matchCount, line.designators);
    }
  });

  test("what is available is what is in stock and not reserved, in the part's unit", async () => {
    const w = await workshop("stock");
    const lineId = await w.line("W1", w.is("black"));
    const shown = async () =>
      (await w.matches(lineId)).parts.map(({ catalogNumber, manufacturerName, available }) => [
        catalogNumber,
        manufacturerName,
        available?.quantity,
        available?.unitSymbol
      ]);
    assert.deepEqual(await shown(), [["B-BLACK", "Acme", "12", "m"], ["A-BLACK", "Acme", "0", "pcs"]]);

    // All of it reserved: no longer among those in stock.
    await prisma.part.update({ where: { id: w.parts["B-BLACK"] }, data: { reservedQty: 12 } });
    assert.deepEqual(await shown(), [["A-BLACK", "Acme", "0", "pcs"], ["B-BLACK", "Acme", "0", "m"]]);
  });

  test("the first of them with how many there are, and the rest when more are asked for", async () => {
    const w = await workshop("limit");
    const lineId = await w.line("W1", { categoryId: w.category.id });
    const first = await w.matches(lineId, { limit: 2 });
    assert.deepEqual([first.count, names(first)], [4, ["B-BLACK", "D-WHITE"]]);
    assert.equal((await w.matches(lineId, { limit: 102 })).parts.length, 4);
    for (const limit of [0, -1, 1.5, Number.NaN]) await assert.rejects(w.matches(lineId, { limit }), /invalid-limit/);
  });

  test("without the right to read the stock neither a quantity nor the order tells of it", async () => {
    const w = await workshop("no-stock");
    const matches = await w.matches(await w.line("W1", { categoryId: w.category.id }), without("inventory:read"));
    assert.deepEqual(names(matches), ["A-BLACK", "B-BLACK", "C-WHITE", "D-WHITE"]);
    assert.ok(matches.parts.every((part) => part.available === null));
    assert.ok(matches.parts.every((part) => part.details !== null));
    // Nor does asking for the order of a figure.
    const sorted = await w.matches(await w.line("W2", { categoryId: w.category.id }), {
      ...without("inventory:read"),
      sort: { columnId: "currentStock", desc: true }
    });
    assert.deepEqual(names(sorted), ["A-BLACK", "B-BLACK", "C-WHITE", "D-WHITE"]);
  });

  test("without the right to read the parts there is only what the list had before it (#886)", async () => {
    const w = await workshop("no-parts");
    const lineId = await w.line("W1", { categoryId: w.category.id });
    const { parts } = await w.matches(lineId, { ...without("parts:read"), sort: { columnId: "catalogNumber", desc: true } });
    assert.deepEqual(parts.map((part) => part.catalogNumber), ["B-BLACK", "D-WHITE", "A-BLACK", "C-WHITE"]);
    assert.ok(parts.every((part) => Object.keys(part.stock).length === 0 && part.details === null && part.available !== null));
  });

  test("each figure needs the right that the parts list asks for it (#886)", async () => {
    const w = await workshop("rights");
    await prisma.part.update({ where: { id: w.parts["A-BLACK"] }, data: { onOrderQty: 3 } });
    const lineId = await w.line("W1", { categoryId: w.category.id });
    const figures = async (...denied: PermissionKey[]) => {
      const { parts } = await w.matches(lineId, without(...denied));
      return Object.keys(parts[0]!.stock).sort();
    };
    const all = await figures();
    const missing = async (permission: PermissionKey) => {
      const left = await figures(permission);
      return all.filter((figure) => !left.includes(figure));
    };

    assert.equal(all.length, 9);
    assert.deepEqual(await missing("shopping-lists:read"), ["plannedQuantity"]);
    assert.deepEqual(await missing("purchase-orders:read"), ["balanceQuantity", "onOrderQuantity"]);
    assert.deepEqual(await missing("builds:read"), ["balanceQuantity", "inProductionQuantity"]);
    assert.deepEqual(await missing("inventory:read"), [
      "allocatedQuantity",
      "avgGrossCost",
      "avgNetCost",
      "balanceQuantity",
      "currentStock",
      "reservedQuantity"
    ]);
    // The order does not tell of it either.
    const sorted = { sort: { columnId: "onOrderQuantity", desc: true }, limit: 1 };
    assert.deepEqual(names(await w.matches(lineId, sorted)), ["A-BLACK"]);
    assert.deepEqual(names(await w.matches(lineId, { ...sorted, ...without("purchase-orders:read") })), ["B-BLACK"]);
  });

  test("the figures and the columns of a part are those of the parts list (#886)", async () => {
    const w = await workshop("figures");
    const id = w.parts["B-BLACK"];
    await prisma.part.update({
      where: { id },
      data: {
        reservedQty: 2,
        allocatedQty: 1,
        plannedQty: 7,
        onOrderQty: 30,
        inProductionQty: 4,
        avgNetCostPrimary: "0.0042",
        avgGrossCostPrimary: "0.0052",
        defaultLocationId: w.locationId,
        lifecycleStatus: "NRND"
      }
    });
    await prisma.partCategory.update({ where: { id: w.category.id }, data: { valueAttributeId: w.colour.id } });
    await prisma.categoryAttribute.create({
      data: { workspaceId: w.workspaceId, categoryId: w.category.id, attributeId: w.colour.id, sortOrder: 0 }
    });

    const { parts } = await w.matches(await w.line("W1", { categoryId: w.category.id }));
    const list = await getPartsListPage({ user: { id: w.scope.userId }, workspace: { id: w.workspaceId }, permissions: new Set(["admin"] as const) }, {});
    for (const part of parts) {
      const listed = list.items.find((item) => item.id === part.id);
      const shown = { ...part.stock, ...part.details };
      assert.ok(listed && Object.keys(shown).length === 17, part.catalogNumber);
      for (const [key, value] of Object.entries(shown)) {
        assert.deepEqual(value, listed[key as keyof typeof listed], `${part.catalogNumber} ${key}`);
      }
      assert.equal(part.available?.quantity, listed.availableQuantity);
    }

    const shown = parts.find((part) => part.id === id);
    assert.deepEqual(
      [shown?.stock?.onOrderQuantity, shown?.stock?.plannedQuantity, shown?.stock?.avgNetCost, shown?.available?.quantity],
      ["30", "7", "0.0042", "10"]
    );
    assert.deepEqual(
      [shown?.details?.valueDisplayValue, shown?.details?.primaryCategoryPath, shown?.details?.defaultLocationName, shown?.details?.lifecycleStatus],
      ["black", "Cables", "Shelf", "NRND"]
    );
  });

  test("a chosen column puts all of them in order, also those that are not listed (#886)", async () => {
    const w = await workshop("sorted");
    await prisma.part.update({ where: { id: w.parts["C-WHITE"] }, data: { onOrderQty: 9 } });
    await prisma.part.update({ where: { id: w.parts["A-BLACK"] }, data: { onOrderQty: 3 } });
    const lineId = await w.line("W1", { categoryId: w.category.id });
    const sorted = async (columnId: string, desc: boolean, limit: number) => {
      const matches = await w.matches(lineId, { limit, sort: { columnId, desc } });
      assert.equal(matches.count, 4);
      return names(matches);
    };

    assert.deepEqual(await sorted("onOrderQuantity", true, 2), ["C-WHITE", "A-BLACK"]);
    assert.deepEqual(await sorted("catalogNumber", true, 3), ["D-WHITE", "C-WHITE", "B-BLACK"]);
    assert.deepEqual(new Set(await sorted(`attribute:${w.colour.id}`, true, 2)), new Set(["C-WHITE", "D-WHITE"]));
    // A column that is not there, or no longer, leaves the list's own order.
    for (const columnId of ["attribute:gone", "unheardOf"]) {
      assert.deepEqual(await sorted(columnId, true, 2), ["B-BLACK", "D-WHITE"], columnId);
    }
    // More than a page of the parts list.
    for (let index = 0; index < 105; index += 1) {
      await prisma.part.update({ where: { id: await w.part(`Z-${index}`, false) }, data: { primaryCategoryId: w.category.id } });
    }
    assert.equal((await w.matches(lineId, { limit: 200, sort: { columnId: "catalogNumber", desc: false } })).parts.length, 109);
    assert.equal((await w.matches(lineId, { limit: 200 })).parts.length, 109);
  });

  test("as many queries for many parts as for few (#886)", async () => {
    const w = await workshop("queries");
    const lineId = await w.line("W1", { categoryId: w.category.id });
    const count = async () => [
      (await countQueries(() => w.matches(lineId, { limit: 50 }))).queries,
      (await countQueries(() => w.matches(lineId, { limit: 50, sort: { columnId: "onOrderQuantity", desc: true } }))).queries
    ];
    const few = await count();
    for (let index = 0; index < 20; index += 1) {
      await prisma.part.update({ where: { id: await w.part(`Z-${index}`, false, 1) }, data: { primaryCategoryId: w.category.id } });
    }
    assert.equal((await w.matches(lineId, { limit: 50 })).parts.length, 24);
    assert.deepEqual(await count(), few);
  });

  test("a line of another workspace is not found", async () => {
    const [w, other] = [await workshop("own"), await workshop("other")];
    const theirs = await other.line("W1", other.is("black"));
    await assert.rejects(w.matches(theirs), /line-item-not-found/);
    await assert.rejects(w.matches(theirs, { workspaceId: other.workspaceId }), /permission-denied/);
  });
});
