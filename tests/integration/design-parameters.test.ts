import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as shortageRoute } from "../../src/app/api/v1/design-revisions/[revisionId]/shortage/route";
import { PATCH as updatePartRoute } from "../../src/app/api/v1/parts/[id]/route";
import { createBuild } from "../../src/server/builds/builds";
import {
  createBomLineItem,
  getBomLineItems,
  previewLineItemMatches,
  updateBomLineItem
} from "../../src/server/designs/bomLineItems";
import { saveBom } from "../../src/server/designs/bomSave";
import type { DesignParameterInput } from "../../src/server/designs/designParameters";
import { addRevisionToDesign, createDesign, updateDesign } from "../../src/server/designs/designs";
import { analyzeShortage } from "../../src/server/designs/shortageAnalysis";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { SaveRefusedError } from "../../src/server/recordSave";
import { createShoppingList } from "../../src/server/shopping-lists/shoppingListMutations";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/** A design's parameters, the formulas of its BOM and a shortage analysis for given values (#826, ADR 0055). */

const LENGTH: DesignParameterInput = {
  name: "Length",
  symbol: "L",
  unit: "m",
  defaultValue: "1",
  minValue: "0.1",
  maxValue: "10"
};
const WIRES: DesignParameterInput = { name: "Wires", symbol: "N", defaultValue: "2", allowedValues: ["0", "2", "3"] };

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(`params-${label}`);
  const scope = { userId: owner.id, workspaceId: workspace.id };
  const workspaceId = workspace.id;
  const named = (name: string) => ({ workspaceId, name, normalizedName: name.toLowerCase() });
  const metre = await prisma.unit.create({ data: { ...named("Metre"), symbol: "m", allowsFraction: true } });
  const piece = await prisma.unit.create({ data: { ...named("Piece"), symbol: "pcs", allowsFraction: false } });
  const maker = await prisma.organization.create({ data: named("Acme") });
  const location = await prisma.storageLocation.create({ data: { ...named("Shelf"), isAssignable: true } });
  const part = async (catalogNumber: string, divisible: boolean, onHand = 0) => {
    const { id } = await prisma.part.create({
      data: { workspaceId, unitId: divisible ? metre.id : piece.id, manufacturerId: maker.id, catalogNumber, divisible }
    });
    if (onHand) {
      await createInventoryEntry({ workspaceId, partId: id, entryType: "RECEIPT", quantity: String(onHand), toLocationId: location.id });
    }
    return id;
  };
  const design = async (name: string, parameters?: DesignParameterInput[]) => {
    const created = await createDesign({
      ...scope,
      workspaceName: workspace.name,
      name,
      catalogNumber: `${name}-${uniqueSuffix()}`,
      unitId: piece.id,
      parameters
    });
    assert.ok(created.ok, JSON.stringify(created));
    const row = await prisma.design.findUniqueOrThrow({ where: { id: created.id }, include: { revisions: true } });
    return { designId: row.id, revisionId: row.revisions[0]!.id, outputPartId: row.outputPartId };
  };
  const line = async (revisionId: string, designators: string, pinnedPartId: string, quantityPerDesignator?: string) => {
    const created = await createBomLineItem({ ...scope, revisionId, input: { designators, pinnedPartId, quantityPerDesignator, matchers: [] } });
    assert.ok(created.ok, JSON.stringify(created));
    return created.data.id;
  };
  const analyze = (revisionId: string, targetQuantity: number, parameterValues?: Record<string, string>) =>
    analyzeShortage({ ...scope, revisionId, targetQuantity, parameterValues });
  const parametersOf = async (designId: string) =>
    (await prisma.designParameter.findMany({ where: { designId }, orderBy: { sortOrder: "asc" } })).map(
      ({ symbol, defaultValue }) => `${symbol}=${defaultValue.toFixed()}`
    );
  return { scope, workspace, workspaceId, ownerId: owner.id, locationId: location.id, part, design, line, analyze, parametersOf };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

/** A cord: its cable a little longer than the cord, one plug, and wires of which there may be none. */
async function cord(f: Fixture, onHand = 0) {
  const [cable, plug, wire] = [await f.part("CABLE", true, onHand), await f.part("PLUG", false), await f.part("WIRE", true)];
  const made = await f.design("Cord", [LENGTH, WIRES]);
  const cableLine = await f.line(made.revisionId, "W1", cable, "L + 0.02");
  await f.line(made.revisionId, "P1", plug);
  const wireLine = await f.line(made.revisionId, "W2, W3", wire, "N * L");
  return { ...made, cable, plug, wire, cableLine, wireLine };
}

type Analysis = Awaited<ReturnType<typeof analyzeShortage>>;
const needs = (analysis: Analysis) => analysis.lines.map(({ designators, requiredQty }) => [designators, requiredQty]);
const toBuy = (analysis: Analysis) => analysis.procurement.map(({ catalogNumber, shortageQty }) => [catalogNumber, shortageQty]);

/** The refusal's code, and whatever it names. */
async function refusal(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    return { code: (error as Error).message, ...(error as { details?: Record<string, string> }).details };
  }
  throw new assert.AssertionError({ message: "nothing was refused" });
}

describe("a shortage analysis for given values", () => {
  test("the cord needs 0.32 m for one at L=0.3 and 4.04 m for two at L=2, with a plug each", async () => {
    const f = await setup("cord");
    const { revisionId } = await cord(f);

    const short = await f.analyze(revisionId, 1, { L: "0.3" });
    assert.deepEqual(needs(short), [["W1", 0.32], ["P1", 1], ["W2, W3", 1.2]]);
    assert.deepEqual(toBuy(short).sort(), [["CABLE", 0.32], ["PLUG", 1], ["WIRE", 1.2]]);
    assert.deepEqual(needs(await f.analyze(revisionId, 2, { L: "2" })), [["W1", 4.04], ["P1", 2], ["W2, W3", 16]]);
  });

  test("a value left out is the default, and a line that comes to 0 is not there", async () => {
    const f = await setup("defaults");
    const { revisionId } = await cord(f, 1);
    const defaults = await f.analyze(revisionId, 1);
    assert.deepEqual(needs(defaults), [["W1", 1.02], ["P1", 1], ["W2, W3", 4]]);
    assert.deepEqual(toBuy(defaults).sort(), [["CABLE", 0.02], ["PLUG", 1], ["WIRE", 4]]);
    assert.deepEqual(needs(await f.analyze(revisionId, 1, { N: "0" })), [["W1", 1.02], ["P1", 1]]);
  });

  test("a value outside the range or the list, no number, and a parameter there is not are refused by name", async () => {
    const f = await setup("values");
    const { revisionId } = await cord(f);
    const refused = (values: Record<string, string>) => refusal(f.analyze(revisionId, 1, values));
    const code = "parameter-value-not-allowed";
    assert.deepEqual(await refused({ L: "0.05" }), { code, symbol: "L", value: "0.05", min: "0.1", max: "10" });
    assert.deepEqual(await refused({ L: "10.1" }), { code, symbol: "L", value: "10.1", min: "0.1", max: "10" });
    assert.deepEqual(await refused({ N: "1" }), { code, symbol: "N", value: "1", allowed: "0, 2, 3" });
    assert.deepEqual(await refused({ L: "2 m" }), { code: "invalid-parameter-value", symbol: "L" });
    assert.deepEqual(await refused({ l: "2" }), { code: "parameter-not-found", symbol: "l" });
  });

  test("a result below zero, a division by zero and a fraction of a whole part name their line", async () => {
    const f = await setup("results");
    const [cable, plug] = [await f.part("CABLE", true), await f.part("PLUG", false)];
    const { revisionId } = await f.design("Odd", [{ name: "Length", symbol: "L", defaultValue: "4" }]);
    const below = await f.line(revisionId, "W1", cable, "L - 1");
    const divided = await f.line(revisionId, "W2", cable, "1 / (L - 2)");
    const whole = await f.line(revisionId, "P1", plug, "L / 2");

    assert.deepEqual(needs(await f.analyze(revisionId, 1)), [["W1", 3], ["W2", 0.5], ["P1", 2]]);
    const refused = (L: string) => refusal(f.analyze(revisionId, 1, { L }));
    assert.deepEqual(await refused("0.5"), { code: "formula-result-negative", lineItemId: below, designators: "W1" });
    assert.deepEqual(await refused("2"), { code: "formula-division-by-zero", lineItemId: divided, designators: "W2" });
    assert.deepEqual(await refused("3"), { code: "fractional-quantity-not-allowed", lineItemId: whole, designators: "P1" });
  });

  test("a design used in another one is taken at its defaults", async () => {
    const f = await setup("nested");
    const { outputPartId } = await cord(f);
    const lamp = await f.design("Lamp");
    await f.line(lamp.revisionId, "C1", outputPartId);
    assert.deepEqual(toBuy(await f.analyze(lamp.revisionId, 2)).sort(), [["CABLE", 2.04], ["PLUG", 2], ["WIRE", 8]]);
  });

  test("without parameters and formulas the analysis is what it was", async () => {
    const f = await setup("plain");
    const [cable, plug] = [await f.part("CABLE", true, 1), await f.part("PLUG", false, 5)];
    const { designId, revisionId } = await f.design("Plain");
    await f.line(revisionId, "W1, W2", cable, "0.75");
    await f.line(revisionId, "P1", plug);
    const before = await f.analyze(revisionId, 2);
    assert.deepEqual(needs(before), [["W1, W2", 3], ["P1", 2]]);
    assert.deepEqual(toBuy(before), [["CABLE", 2]]);
    // A parameter that no formula uses changes nothing either.
    assert.ok((await updateDesign({ ...f.scope, designId, name: "Plain", description: null, parameters: [LENGTH] })).ok);
    assert.deepEqual(await f.analyze(revisionId, 2, { L: "5" }), before);
  });
});

describe("the parameters of a design", () => {
  const save = (f: Fixture, designId: string, parameters: DesignParameterInput[]) =>
    updateDesign({ ...f.scope, designId, name: "Cord", description: null, parameters });

  test("one that a formula uses keeps its place and its symbol; the rest can change", async () => {
    const f = await setup("in-use");
    const { designId, revisionId, cableLine } = await cord(f);
    const [length, wires] = await prisma.designParameter.findMany({ where: { designId }, orderBy: { sortOrder: "asc" } });
    const inUse = { code: "parameter-in-use", revision: "1" };

    assert.deepEqual(await refusal(save(f, designId, [WIRES])), { ...inUse, symbol: "L", designators: "W1" });
    assert.deepEqual(await refusal(save(f, designId, [])), { ...inUse, symbol: "L", designators: "W1" });
    assert.deepEqual(await refusal(save(f, designId, [{ ...LENGTH, id: length!.id, symbol: "Len" }, WIRES])), {
      ...inUse,
      symbol: "L",
      designators: "W1"
    });
    // Two that change places would each leave a formula with the other's value.
    assert.equal(
      (await refusal(save(f, designId, [{ ...LENGTH, id: length!.id, symbol: "N" }, { ...WIRES, id: wires!.id, symbol: "L" }]))).code,
      "parameter-in-use"
    );
    assert.deepEqual(await f.parametersOf(designId), ["L=1", "N=2"]);

    // Another order, name, default and limits, and a new one.
    const changed = [{ ...WIRES, name: "Cores" }, { ...LENGTH, defaultValue: "0.5", minValue: null }, { name: "Spare", symbol: "S", defaultValue: "0" }];
    assert.ok((await save(f, designId, changed)).ok);
    assert.deepEqual(await f.parametersOf(designId), ["N=2", "L=0.5", "S=0"]);
    const kept = await prisma.designParameter.findFirstOrThrow({ where: { designId, symbol: "L" } });
    assert.equal(kept.id, length!.id);
    assert.deepEqual(needs(await f.analyze(revisionId, 1)), [["W1", 0.52], ["P1", 1], ["W2, W3", 2]]);
    // What the line holds beside its formula follows the default.
    const stored = await prisma.bomLineItem.findUniqueOrThrow({ where: { id: cableLine } });
    assert.deepEqual([stored.quantityFormula, stored.quantityPerDesignator.toFixed()], ["L + 0.02", "0.52"]);

    // Once the formula is gone, so may the parameter; one that nothing uses may take another symbol.
    for (const { id, designators, pinnedPart } of await getBomLineItems({ ...f.scope, revisionId })) {
      const input = { designators, pinnedPartId: pinnedPart!.id, quantityPerDesignator: "1", matchers: [] };
      assert.ok((await updateBomLineItem({ ...f.scope, lineItemId: id, input })).ok);
    }
    assert.ok((await save(f, designId, [{ ...WIRES, id: wires!.id, symbol: "L" }])).ok);
    const left = await prisma.designParameter.findMany({ where: { designId } });
    assert.deepEqual(left.map(({ id, symbol }) => [id, symbol]), [[wires!.id, "L"]]);
  });

  test("a formula of an older revision counts too", async () => {
    const f = await setup("revisions");
    const { designId } = await cord(f);
    assert.ok((await addRevisionToDesign({ ...f.scope, designId, notes: null })).ok);
    assert.equal((await refusal(save(f, designId, []))).code, "parameter-in-use");
  });

  test("what cannot be a parameter is refused, and the design stays as it was", async () => {
    const f = await setup("refused");
    const { designId } = await cord(f);
    for (const [change, code] of [
      [{ symbol: "2L" }, "invalid-parameter-symbol"],
      [{ symbol: "ceil" }, "invalid-parameter-symbol"],
      [{ name: " " }, "parameter-name-required"],
      [{ symbol: "N" }, "duplicate-parameter-symbol"],
      [{ defaultValue: "" }, "invalid-parameter-value"],
      [{ defaultValue: "1e3" }, "invalid-parameter-value"],
      [{ defaultValue: "11" }, "parameter-value-not-allowed"],
      [{ minValue: "3", maxValue: "2" }, "invalid-parameter-limits"],
      [{ allowedValues: ["1", "2"] }, "invalid-parameter-limits"],
      [{ id: "nobody" }, "parameter-not-found"]
    ] as const) {
      const bad = { ...LENGTH, ...change } as DesignParameterInput;
      const run = updateDesign({ ...f.scope, designId, name: "Renamed", description: null, parameters: [bad, WIRES] });
      assert.equal((await refusal(run)).code, code, JSON.stringify(change));
    }
    assert.deepEqual(await f.parametersOf(designId), ["L=1", "N=2"]);
    assert.equal((await prisma.design.findUniqueOrThrow({ where: { id: designId } })).name, "Cord");

    // A design that is refused is not created at all, its part included.
    const before = await prisma.part.count({ where: { workspaceId: f.workspaceId } });
    assert.equal((await refusal(f.design("Bad", [LENGTH, LENGTH]))).code, "duplicate-parameter-symbol");
    assert.equal(await prisma.part.count({ where: { workspaceId: f.workspaceId } }), before);
  });

  test("a parameter that goes and a formula that starts using it do not pass each other", async () => {
    const f = await setup("race");
    const cable = await f.part("CABLE", true);
    for (let round = 0; round < 5; round++) {
      const { designId, revisionId } = await f.design(`Race${round}`, [LENGTH]);
      const input = { designators: "W1", pinnedPartId: cable, quantityPerDesignator: "L", matchers: [] };
      const [removed, added] = await Promise.allSettled([
        save(f, designId, []),
        createBomLineItem({ ...f.scope, revisionId, input })
      ]);
      const [parameters, formulas] = [
        await prisma.designParameter.count({ where: { designId } }),
        await prisma.bomLineItem.count({ where: { revisionId } })
      ];
      assert.equal([removed, added].filter(({ status }) => status === "fulfilled").length, 1);
      assert.deepEqual([parameters, formulas], removed.status === "fulfilled" ? [0, 0] : [1, 1]);
    }
  });
});

describe("a formula in a BOM line", () => {
  test("is kept as written, and one that cannot be saved changes nothing", async () => {
    const f = await setup("line");
    const { revisionId, cable, cableLine } = await cord(f);
    const quantities = async () =>
      (await getBomLineItems({ ...f.scope, revisionId })).map(({ quantityPerDesignator }) => quantityPerDesignator);
    const before = ["L + 0.02", "1", "N * L"];
    assert.deepEqual(await quantities(), before);

    const refusedAt = async (quantityPerDesignator: string) => {
      const input = { designators: "W9", pinnedPartId: cable, quantityPerDesignator, matchers: [] };
      const results = [];
      for (const run of [
        () => createBomLineItem({ ...f.scope, revisionId, input }),
        () => updateBomLineItem({ ...f.scope, lineItemId: cableLine, input }),
        () => previewLineItemMatches({ ...f.scope, input: { ...input, revisionId } })
      ]) {
        results.push(await run().then((result) => (result.ok ? "saved" : result.error), (error: Error) => error.message));
      }
      return results;
    };
    assert.deepEqual(await refusedAt("L + M"), Array(3).fill("formula-symbol-unknown"));
    assert.deepEqual(await refusedAt("L +"), Array(3).fill("invalid-quantity-per-designator"));
    assert.deepEqual(await refusedAt("max(L, 1)"), Array(3).fill("invalid-quantity-per-designator"));
    assert.deepEqual(await quantities(), before);
  });

  test("goes through the save of a whole BOM, which names a bad one and keeps the others", async () => {
    const f = await setup("save");
    const { revisionId, cable, cableLine } = await cord(f);
    const pinned = { categoryId: null, pinnedPartId: cable, matchers: [] };
    const seen = { designators: "W1", quantityPerDesignator: "L + 0.02", notes: null, spec: pinned };
    const save = (set: { quantityPerDesignator?: string; notes?: string }, shown = seen) =>
      saveBom({ ...f.scope, revision: { id: revisionId }, lines: { changed: [{ id: cableLine, seen: shown, set }] } });
    const stored = async () => {
      const { quantityFormula, notes } = await prisma.bomLineItem.findUniqueOrThrow({ where: { id: cableLine } });
      return [quantityFormula, notes];
    };
    const codes = async (run: Promise<unknown>) => {
      const error = await run.then(() => null, (reason: unknown) => reason);
      assert.ok(error instanceof SaveRefusedError, String(error));
      return error.refusals.map(({ code }) => code);
    };

    await save({ notes: "red" });
    assert.deepEqual(await stored(), ["L + 0.02", "red"]);
    const now = { ...seen, notes: "red" } as unknown as typeof seen;
    assert.deepEqual(await codes(save({ quantityPerDesignator: "L + X" }, now)), ["formula-symbol-unknown"]);
    // Shown as another formula than it is now: somebody else's change stays.
    const stale = { ...now, quantityPerDesignator: "L" };
    assert.equal((await codes(save({ quantityPerDesignator: "L * 2" }, stale))).length, 1);
    assert.deepEqual(await stored(), ["L + 0.02", "red"]);
    await save({ quantityPerDesignator: " L * 2 " }, now);
    assert.deepEqual(await stored(), ["L * 2", "red"]);
    // Back to a number.
    await save({ quantityPerDesignator: "0.5" }, { ...now, quantityPerDesignator: "L * 2" });
    assert.deepEqual(await stored(), [null, "red"]);
  });

  test("a part that a formula takes a fraction of stays divisible", async () => {
    const f = await setup("divisible");
    const { cable } = await cord(f);
    const { value: token } = await createTestToken(f.ownerId, f.workspaceId, { access: "read-write" });
    const response = await updatePartRoute(
      new Request(`http://localhost/api/v1/parts/${cable}`, {
        method: "PATCH",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify({ divisible: false })
      }),
      { params: Promise.resolve({ id: cable }) }
    );
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, "part-pinned-by-fractional-bom-line");
    assert.ok((await prisma.part.findUniqueOrThrow({ where: { id: cable } })).divisible);
  });

  test("a revision with one cannot be built yet, and nothing is left behind", async () => {
    const f = await setup("build");
    const { revisionId } = await cord(f);
    const input = { ...f.scope, designRevisionId: revisionId, targetQuantity: 1, outputLocationId: f.locationId };
    const built = await createBuild(input).then((result) => (result.ok ? "built" : result.error), (error: Error) => error.message);
    assert.equal(built, "formula-build-not-supported");
    assert.equal(await prisma.build.count({ where: { workspaceId: f.workspaceId } }), 0);
  });
});

describe("through the API", () => {
  async function connect(token: string) {
    const client = new Client({ name: "design-parameters", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
        requestInit: { headers: bearer(token) },
        fetch: async (input, init) => mcpPost(new Request(input, init))
      })
    );
    const call = async <T>(name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      return result.isError ? { refused: JSON.stringify(result) } : (result.structuredContent as T);
    };
    return { client, call };
  }

  test("parameters, a formula, an analysis with values and its shopping list; REST takes the values in the address", async () => {
    const f = await setup("api");
    const { value: token } = await createTestToken(f.ownerId, f.workspaceId, { access: "read-write" });
    const { client, call } = await connect(token);
    const cable = await f.part("CABLE", true);
    type Design = { id: string; revisions: { id: string }[]; parameters: Array<{ id: string; symbol: string }> };

    const created = (await call<Design>("create_design", { name: "Cord", parameters: [LENGTH] })) as Design;
    const { id: parameterId, ...parameter } = created.parameters[0]!;
    assert.deepEqual(parameter, { ...LENGTH, allowedValues: [] });
    const updated = (await call<Design>("update_design", {
      designId: created.id,
      parameters: [{ ...LENGTH, id: parameterId, symbol: "Len" }]
    })) as Design;
    assert.deepEqual(updated.parameters.map(({ id, symbol }) => [id, symbol]), [[parameterId, "Len"]]);
    // Parameters that are not sent stay.
    assert.deepEqual(((await call<Design>("update_design", { designId: created.id, name: "Lead" })) as Design).parameters, updated.parameters);

    const revisionId = created.revisions[0]!.id;
    const line = await call<{ quantityPerDesignator: string }>("create_bom_line_item", {
      revisionId,
      designators: "W1",
      pinnedPartId: cable,
      quantityPerDesignator: "Len + 0.02"
    });
    assert.equal((line as { quantityPerDesignator: string }).quantityPerDesignator, "Len + 0.02");

    const query = new URLSearchParams({ targetQuantity: "2", parameterValues: "Len=2" });
    const response = await shortageRoute(
      new Request(`http://localhost/api/v1/design-revisions/${revisionId}/shortage?${query}`, { headers: bearer(token) }),
      { params: Promise.resolve({ revisionId }) }
    );
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(needs((await response.json()) as Analysis), [["W1", 4.04]]);

    const list = await createShoppingList({ workspaceId: f.workspaceId, name: "To buy" });
    const add = (parameterValues?: string[]) =>
      call<{ added: unknown[] }>("add_shortage_to_shopping_list", { revisionId, targetQuantity: 1, listId: list.id, parameterValues });
    assert.deepEqual(((await add(["Len=0.3"])) as { added: unknown[] }).added, [{ partId: cable, quantity: "0.32" }]);
    for (const [values, code, names] of [
      [["Len=99"], "parameter-value-not-allowed", "Len"],
      [["Len"], "invalid-parameter-value", "Len"],
      [["Len=1", "Len=2"], "invalid-parameter-value", "Len=2"],
      [["L=1"], "parameter-not-found", "L"]
    ] as const) {
      const { refused } = (await add([...values])) as { refused: string };
      assert.ok(refused.includes(code) && refused.includes(names), refused);
    }
    const items = await prisma.shoppingListItem.findMany({ where: { shoppingListId: list.id } });
    assert.deepEqual(items.map(({ quantity }) => quantity.toFixed()), ["0.32"]);
    await client.close();
  });
});
