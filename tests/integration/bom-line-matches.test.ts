import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createBomLineItem, getBomLineItems, type BomLineItemInput } from "../../src/server/designs/bomLineItems";
import { getLineMatches } from "../../src/server/designs/lineMatches";
import { createAttribute } from "../../src/server/parts/attributeMutations";
import { createPartCategory } from "../../src/server/parts/categories";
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
    getLineMatches({ ...scope, lineItemId, limit: 10, canReadStock: true, ...change });

  return { ...f, category, parts, revisionId, line, is, matches };
}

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
    const matches = await w.matches(await w.line("W1", { categoryId: w.category.id }), { canReadStock: false });
    assert.deepEqual(names(matches), ["A-BLACK", "B-BLACK", "C-WHITE", "D-WHITE"]);
    assert.ok(matches.parts.every((part) => part.available === null));
  });

  test("a line of another workspace is not found", async () => {
    const [w, other] = [await workshop("own"), await workshop("other")];
    const theirs = await other.line("W1", other.is("black"));
    await assert.rejects(w.matches(theirs), /line-item-not-found/);
    await assert.rejects(w.matches(theirs, { workspaceId: other.workspaceId }), /permission-denied/);
  });
});
