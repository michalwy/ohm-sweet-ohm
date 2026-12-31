import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { z } from "zod";

import { Prisma } from "../../src/generated/prisma/client";
import { createDesignVariantImplementation, getDesignImplementation } from "../../src/server/designs/designApi";
import { getBuildAssemblyListImplementation } from "../../src/server/builds/buildApi";
import { resolveMemberActor } from "../../src/server/access-control/actor";
import { executeOperation, type OperationImplementation } from "../../src/server/api/execute";
import {
  assembleBuildUnit,
  cancelBuild,
  closeBuild,
  createBuild,
  deleteBuild,
  getBuildCreateOptions,
  getBuildDetail,
  getBuildPickList,
  getBuildsForWorkspace,
  getPartBuildAllocations,
  getPartProductionBuilds,
  receiveBuildUnits,
  startBuild
} from "../../src/server/builds/builds";
import type { DesignParameterInput } from "../../src/server/designs/designParameters";
import { deleteDesign, getDesignDetail, updateDesign } from "../../src/server/designs/designs";
import { analyzeShortage } from "../../src/server/designs/shortageAnalysis";
import { createDesignVariant } from "../../src/server/designs/designVariants";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { getStockIntegrityReport } from "../../src/server/inventory/stockIntegrity";
import { getPartImplementation, listPartsImplementation } from "../../src/server/parts/partsApi";
import { deletePartForActor } from "../../src/server/parts/partMutations";
import { LENGTH, WIRES, cord, needs, refusal, setup, toBuy } from "./designParameterFixtures";
import { prisma } from "./ownerPrisma";

/** A build for given parameter values, and the output part each set of values has (#827, ADR 0055). */

type Run = <TInput extends z.ZodType, TOutput extends z.ZodType>(
  operation: OperationImplementation<TInput, TOutput>,
  input: unknown
) => Promise<z.output<TOutput>>;

const values = (text: string) => Object.fromEntries(text.split(" ").map((pair) => pair.split("=") as [string, string]));

/** A cord of one cable, `L` metres of it at 10 a metre, and what a build of it goes through. */
async function workshop(label: string, { metres = 100, parameters = [LENGTH] }: { metres?: number; parameters?: DesignParameterInput[] } = {}) {
  const f = await setup(`variants-${label}`);
  const cable = await f.part("CABLE", true);
  if (metres) {
    await createInventoryEntry({
      workspaceId: f.workspaceId,
      partId: cable,
      entryType: "RECEIPT",
      quantity: String(metres),
      unitCostPrimary: new Prisma.Decimal(10),
      toLocationId: f.locationId
    });
  }
  const design = await f.design("CORD", parameters);
  await f.line(design.revisionId, "W1", cable, parameters.length ? "L" : "1");
  const own = await prisma.part.findUniqueOrThrow({ where: { id: design.outputPartId } });

  const create = async (targetQuantity: number, text?: string, revisionId = design.revisionId) => {
    const created = await createBuild({
      ...f.scope,
      designRevisionId: revisionId,
      targetQuantity,
      parameterValues: text ? values(text) : undefined,
      outputLocationId: f.locationId
    });
    assert.ok(created.ok, JSON.stringify(created));
    return created.data.id;
  };
  const ok = async (run: Promise<{ ok: boolean }>) => {
    const result = await run;
    assert.ok(result.ok, JSON.stringify(result));
  };
  const start = (buildId: string) => ok(startBuild({ ...f.scope, buildId }));
  const assemble = async (buildId: string, ...units: number[]) => {
    for (const unitIndex of units) await ok(assembleBuildUnit({ ...f.scope, buildId, unitIndex }));
  };
  /** Created, started and assembled, which receives the units. */
  const make = async (targetQuantity: number, text?: string) => {
    const buildId = await create(targetQuantity, text);
    await start(buildId);
    await assemble(buildId, ...Array.from({ length: targetQuantity }, (_, index) => index + 1));
    return buildId;
  };
  /** The design's parts by what is behind the design's own catalog number: stock, planned, in production, average. */
  const parts = async () =>
    Object.fromEntries(
      (
        await prisma.part.findMany({
          where: { workspaceId: f.workspaceId, catalogNumber: { startsWith: own.catalogNumber } },
          orderBy: { createdAt: "asc" }
        })
      ).map((part) => [
        part.catalogNumber.slice(own.catalogNumber.length).trim(),
        [part.currentStock, part.plannedQty, part.inProductionQty].map(Number).join("/") +
          (part.avgNetCostPrimary ? ` à ${Number(part.avgNetCostPrimary)}` : "")
      ])
    );
  const consistent = async () => {
    const report = await getStockIntegrityReport({ workspaceId: f.workspaceId });
    assert.ok(report.consistent, JSON.stringify(report));
  };
  const save = (parameters: DesignParameterInput[]) =>
    updateDesign({ ...f.scope, designId: design.designId, name: "CORD", description: null, parameters });
  const detail = async () => (await getDesignDetail({ ...f.scope, designId: design.designId }))!;
  const variant = (text: string, designId = design.designId) =>
    createDesignVariant({ ...f.scope, designId, parameterValues: values(text) });
  const actor = (await resolveMemberActor({ userId: f.ownerId, workspace: { id: f.workspaceId } }))!;
  const run: Run = async (operation, input) => {
    const result = await executeOperation(actor, operation, input);
    assert.ok(result.ok, JSON.stringify(result));
    return result.data;
  };
  return { ...f, ...design, actor, run, cable, own, create, start, assemble, make, parts, consistent, save, detail, variant, ok };
}

type Workshop = Awaited<ReturnType<typeof workshop>>;

const variantsOf = async (w: Workshop) =>
  (await w.detail()).variants.map(({ parameterValues, outputPart }) => [parameterValues.join(" "), outputPart.currentStock]);

describe("a build for given values", () => {
  test("5 cords at L=0.3 and 2 at L=2 are two parts, each at the cost of its own pieces", async () => {
    const w = await workshop("two");
    const short = await w.make(5, "L=0.3");
    const long = await w.make(2, "L=2");
    // The design's own part is the variant of the default values, and nothing was made of it.
    assert.deepEqual(await w.parts(), { "": "0/0/0", "L=0.3": "5/0/0 à 3", "L=2": "2/0/0 à 20" });
    // 100 - 5 * 0.3 - 2 * 2
    assert.equal(Number((await prisma.part.findUniqueOrThrow({ where: { id: w.cable } })).currentStock), 94.5);

    // A second build adds to the part there is, however the value is typed.
    await w.make(1, "L=2.0");
    assert.deepEqual(await w.parts(), { "": "0/0/0", "L=0.3": "5/0/0 à 3", "L=2": "3/0/0 à 20" });
    // The default values are the design's own part, said or not.
    await w.make(1);
    await w.make(1, "L=1");
    assert.equal((await w.parts())[""], "2/0/0 à 10");
    assert.deepEqual(await variantsOf(w), [["L=1", "2"], ["L=0.3", "5"], ["L=2", "3"]]);
    await w.consistent();

    // The values are shown wherever the build is.
    const page = await getBuildsForWorkspace({ ...w.scope });
    const shown = page.items.find(({ id }) => id === long)!;
    assert.deepEqual([shown.parameterValues, shown.outputPartCatalogNumber], [["L=2"], `${w.own.catalogNumber} L=2`]);
    const detail = (await getBuildDetail({ ...w.scope, buildId: short }))!;
    assert.deepEqual([detail.parameterValues, detail.outputPart.catalogNumber], [["L=0.3"], `${w.own.catalogNumber} L=0.3`]);
  });

  test("the variant's part takes after the design's own", async () => {
    const w = await workshop("part");
    const category = await prisma.partCategory.create({ data: { workspaceId: w.workspaceId, name: "Cords" } });
    await prisma.part.update({
      where: { id: w.outputPartId },
      data: { description: "A cord", defaultLocationId: w.locationId, primaryCategoryId: category.id, minimumStock: 3 }
    });
    const { outputPart } = await w.variant("L=2");
    const pick = ({ unitId, manufacturerId, description, primaryCategoryId, defaultLocationId, divisible }: typeof w.own) => ({
      unitId, manufacturerId, description, primaryCategoryId, defaultLocationId, divisible
    });
    const [own, part] = [
      await prisma.part.findUniqueOrThrow({ where: { id: w.outputPartId } }),
      await prisma.part.findUniqueOrThrow({ where: { id: outputPart.id } })
    ];
    assert.deepEqual(pick(part), pick(own));
    assert.equal(part.description, "A cord");
    // Its minimum is its own to set.
    assert.equal(part.minimumStock, null);
    // Marked as assembled in the list and in the details, as the design's own part is; the cable is not.
    const list = await w.run(listPartsImplementation, {});
    const marked = list.items.filter(({ isAssembled }) => isAssembled).map(({ id }) => id);
    assert.deepEqual(marked.sort(), [w.outputPartId, outputPart.id].sort());
    assert.equal((await w.run(getPartImplementation, { id: outputPart.id })).isAssembled, true);
  });

  test("line quantities are frozen for the values, and a line that comes to 0 is not in the build", async () => {
    const f = await setup("variants-frozen");
    const { designId, revisionId } = await cord(f, 10);
    const created = await createBuild({
      ...f.scope,
      designRevisionId: revisionId,
      targetQuantity: 2,
      parameterValues: { L: "0.3", N: "0" },
      outputLocationId: f.locationId
    });
    assert.ok(created.ok);
    const buildId = created.data.id;
    const lines = async () =>
      (await getBuildDetail({ ...f.scope, buildId }))!.lines.map((line) => [line.designators, Number(line.quantityPerDesignator)]);
    assert.deepEqual(await lines(), [["W1", 0.32], ["P1", 1]]);
    // Another default, or another range, does not touch it.
    const parameters = [{ ...LENGTH, defaultValue: "5", minValue: "4" }, WIRES];
    assert.ok((await updateDesign({ ...f.scope, designId, name: "Cord", description: null, parameters })).ok);
    assert.deepEqual(await lines(), [["W1", 0.32], ["P1", 1]]);
    assert.deepEqual((await getBuildDetail({ ...f.scope, buildId }))!.parameterValues, ["L=0.3", "N=0"]);
    // An analysis for the build is for its values, and it holds the 0.64 m it needs.
    const analysis = await analyzeShortage({ ...f.scope, revisionId, targetQuantity: 2, buildId });
    assert.deepEqual([needs(analysis), toBuy(analysis)], [[["W1", 0.64], ["P1", 2]], [["PLUG", 2]]]);
  });

  test("a line that comes to 0 does not count towards the largest build (#836)", async () => {
    const f = await setup("variants-large");
    const { revisionId } = await cord(f);
    // Four designators a unit with the wires, two without; a build has at most 50,000.
    const build = (wires: string) =>
      createBuild({
        ...f.scope,
        designRevisionId: revisionId,
        targetQuantity: 12_501,
        parameterValues: { N: wires },
        outputLocationId: f.locationId
      });
    assert.deepEqual(await build("2"), { ok: false, error: "build-too-large" });
    assert.ok((await build("0")).ok);
  });

  test("a value that is not allowed and a formula without a result are refused, and nothing is left behind", async () => {
    const w = await workshop("refused");
    await w.line(w.revisionId, "W2", w.cable, "L - 0.5");
    const build = (text: string) =>
      refusal(createBuild({ ...w.scope, designRevisionId: w.revisionId, targetQuantity: 1, parameterValues: values(text), outputLocationId: w.locationId }));
    assert.deepEqual(await build("L=11"), { code: "parameter-value-not-allowed", symbol: "L", value: "11", min: "0.1", max: "10" });
    assert.deepEqual(await build("M=1"), { code: "parameter-not-found", symbol: "M" });
    assert.equal((await build("L=0.3")).code, "formula-result-negative");
    assert.equal(await prisma.build.count({ where: { workspaceId: w.workspaceId } }), 0);
    assert.deepEqual(await w.parts(), { "": "0/0/0" });
  });

  test("two builds of a new value created at once share one variant", async () => {
    const w = await workshop("race");
    for (const length of ["2", "3", "4"]) {
      // Builds are created one after the other anyway; a variant made by hand is not.
      const byHand = Array.from({ length: 4 }, () => w.variant(`L=${length}`));
      await Promise.all([w.create(1, `L=${length}`), w.create(2, `L=${length}.0`), ...byHand]);
      assert.equal((await w.parts())[`L=${length}`], "0/3/0");
    }
    assert.equal(await prisma.designVariant.count({ where: { designId: w.designId } }), 4);
    await w.consistent();
  });

  test("planned, in production and the report are right for a variant at every step", async () => {
    const w = await workshop("steps");
    const seen = async (expected: string, own = "0/0/0") => {
      const { "": ownPart, "L=2": variant } = await w.parts();
      assert.deepEqual([variant?.split(" ")[0], ownPart?.split(" ")[0]], [expected, own]);
      await w.consistent();
    };
    const first = await w.create(3, "L=2");
    await seen("0/3/0");
    await w.start(first);
    await seen("0/0/3");
    const { outputPart } = (await getBuildDetail({ ...w.scope, buildId: first }))!;
    const producing = (partId: string) => getPartProductionBuilds({ ...w.scope, partId });
    assert.deepEqual((await producing(outputPart.id)).map(({ buildId, parameterValues }) => [buildId, parameterValues]), [[first, ["L=2"]]]);
    assert.deepEqual(await producing(w.outputPartId), []);
    assert.deepEqual((await getPartBuildAllocations({ ...w.scope, partId: w.cable })).map(({ parameterValues }) => parameterValues), [["L=2"]]);
    // Received in parts, then closed.
    await w.assemble(first, 1);
    await w.ok(receiveBuildUnits({ ...w.scope, buildId: first, unitIndexes: [1] }));
    await seen("1/0/2");
    await w.assemble(first, 2);
    await w.ok(closeBuild({ ...w.scope, buildId: first }));
    await seen("2/0/0");
    // Cancelled with one finished, which is received.
    const second = await w.create(2, "L=2");
    await w.start(second);
    await w.assemble(second, 1);
    await w.ok(cancelBuild({ ...w.scope, buildId: second }));
    await seen("3/0/0");
    // Deleted while it is planned; the variant stays.
    const third = await w.create(4, "L=2");
    await seen("3/4/0");
    await w.ok(deleteBuild({ ...w.scope, buildId: third }));
    await seen("3/0/0");
    assert.equal((await w.parts())["L=2"], "3/0/0 à 20");
  });

  test("a build without a variant makes the design's own part, as every build did", async () => {
    const w = await workshop("unlinked");
    const buildId = await w.create(2);
    // As the release before this one writes it.
    await prisma.build.update({ where: { id: buildId }, data: { variantId: null } });
    await w.consistent();
    assert.equal((await getBuildDetail({ ...w.scope, buildId }))!.outputPart.id, w.outputPartId);
    await w.start(buildId);
    await w.assemble(buildId, 1);
    await w.ok(receiveBuildUnits({ ...w.scope, buildId, unitIndexes: [1] }));
    assert.deepEqual(await w.parts(), { "": "1/0/1 à 10" });
    await w.ok(closeBuild({ ...w.scope, buildId }));
    assert.deepEqual(await w.parts(), { "": "1/0/0 à 10" });
    await w.consistent();

    const plain = await workshop("plain", { parameters: [] });
    const built = await plain.make(1);
    assert.equal((await prisma.build.findUniqueOrThrow({ where: { id: built } })).variantId, null);
    assert.equal(await prisma.designVariant.count({ where: { workspaceId: plain.workspaceId } }), 0);
    assert.deepEqual([(await plain.detail()).variants, await plain.parts()], [[], { "": "1/0/0 à 10" }]);
    assert.equal((await refusal(plain.variant("L=1"))).code, "parameter-not-found");
    assert.equal((await refusal(createDesignVariant({ ...plain.scope, designId: plain.designId, parameterValues: {} }))).code, "design-has-no-parameters");
  });
});

describe("a variant and the parameters of its design", () => {
  test("a design with stock that gets a parameter keeps its part, and a default build adds to it", async () => {
    const w = await workshop("late", { parameters: [] });
    await w.make(2);
    assert.ok((await w.save([LENGTH])).ok);
    assert.deepEqual(await w.parts(), { "": "2/0/0 à 10" });
    assert.deepEqual(await variantsOf(w), [["L=1", "2"]]);
    await w.make(1);
    assert.deepEqual(await w.parts(), { "": "3/0/0 à 10" });
  });

  test("a variant keeps its values when a default changes, and gets the default of a new parameter", async () => {
    const w = await workshop("changes");
    await w.make(1);
    await w.make(1, "L=2");
    assert.ok((await w.save([{ ...LENGTH, defaultValue: "2" }])).ok);
    assert.deepEqual(await variantsOf(w), [["L=1", "1"], ["L=2", "1"]]);
    // The default is what the second variant has now.
    await w.make(1);
    assert.deepEqual(await variantsOf(w), [["L=1", "1"], ["L=2", "2"]]);

    assert.ok((await w.save([{ ...LENGTH, defaultValue: "2" }, WIRES])).ok);
    assert.deepEqual(await variantsOf(w), [["L=1 N=2", "1"], ["L=2 N=2", "2"]]);
    await w.make(1, "N=2");
    await w.make(1, "N=3");
    assert.deepEqual(await w.parts(), { "": "1/0/0 à 10", "L=2": "3/0/0 à 20", "L=2 N=3": "1/0/0 à 20" });

    // Without N two variants would be one.
    const own = w.own.catalogNumber;
    assert.deepEqual(await refusal(w.save([LENGTH])), { code: "parameter-has-variants", symbol: "N", parts: `${own}, ${own} L=2 N=3` });
    assert.equal((await w.detail()).variants.length, 3);
  });

  test("a parameter that no variant differs in can go, and what is left finds its variants", async () => {
    const w = await workshop("removed", { parameters: [LENGTH, WIRES] });
    await w.make(1, "L=2");
    assert.ok((await w.save([LENGTH])).ok);
    await w.make(1, "L=2");
    assert.deepEqual(await variantsOf(w), [["L=1", "0"], ["L=2", "2"]]);
    // The part keeps the number it got, and a new one that is taken gets another behind it.
    assert.deepEqual(Object.keys(await w.parts()), ["", "L=2 N=2"]);
    assert.ok((await w.save([LENGTH, { ...WIRES, defaultValue: "3" }])).ok);
    await w.variant("L=2 N=2");
    assert.deepEqual(Object.keys(await w.parts()), ["", "L=2 N=2", "L=2 N=2 (2)"]);
  });

  test("a build and a change of the parameters at once agree on what there is", async () => {
    const w = await workshop("overlap");
    for (let round = 0; round < 4; round++) {
      const [built, saved] = await Promise.allSettled([w.create(1, `L=${round + 2}`), w.save([LENGTH, ...(round % 2 ? [] : [WIRES])])]);
      assert.equal(saved.status, "fulfilled");
      if (built.status === "rejected") assert.match(String(built.reason), /concurrent-change-try-again/);
    }
    const count = await prisma.designParameter.count({ where: { designId: w.designId } });
    for (const { parameterValues } of (await w.detail()).variants) assert.equal(parameterValues.length, count);
    await w.consistent();
  });
});

describe("a variant in another design", () => {
  test("a device short of the 2 m cord is told to get cable for 2 m, whatever 0.3 m cords there are", async () => {
    const w = await workshop("nested", { metres: 0 });
    const short = await w.variant("L=0.3");
    const long = await w.variant("L=2");
    await createInventoryEntry({ workspaceId: w.workspaceId, partId: short.outputPart.id, entryType: "RECEIPT", quantity: "9", toLocationId: w.locationId });
    const lamp = await w.design("Lamp");
    await w.line(lamp.revisionId, "C1", long.outputPart.id);

    const analysis = await w.analyze(lamp.revisionId, 3);
    assert.deepEqual(toBuy(analysis), [["CABLE", 6]]);
    const [line] = analysis.lines;
    assert.deepEqual([line!.sourcingDesignId, line!.sourcingParameterValues], [w.designId, ["L=2"]]);
    // One 2 m cord in stock, one being allocated for: only that variant's count.
    await createInventoryEntry({ workspaceId: w.workspaceId, partId: long.outputPart.id, entryType: "RECEIPT", quantity: "1", toLocationId: w.locationId });
    await w.create(5, "L=0.3");
    assert.equal((await w.analyze(lamp.revisionId, 3)).lines[0]!.incomingQty, 0);
    await w.create(1, "L=2");
    const later = await w.analyze(lamp.revisionId, 3);
    assert.equal(later.lines[0]!.incomingQty, 1);
    // The last cord, and what the planned one is itself short of.
    assert.deepEqual(toBuy(later), [["CABLE", 4]]);
  });
});

describe("deleting", () => {
  test("a design goes with its variants' parts, unless one has stock or a history", async () => {
    const w = await workshop("delete");
    await w.make(1, "L=2");
    const remove = () => deleteDesign({ ...w.scope, designId: w.designId });
    assert.deepEqual(await remove(), { ok: false, error: "output_part_has_stock" });
    const { outputPart: used } = (await w.detail()).variants[1]!;
    await createInventoryEntry({ workspaceId: w.workspaceId, partId: used.id, entryType: "ISSUE", quantity: "1", fromLocationId: w.locationId });
    assert.deepEqual(await remove(), { ok: false, error: "output_part_has_inventory_history" });
    assert.equal(Object.keys(await w.parts()).length, 2);

    const unused = await workshop("delete-unused");
    const { outputPart } = await unused.variant("L=2");
    // By itself the part of a variant stays: it is archived, like any part that is in use.
    assert.equal((await refusal(deletePartForActor(unused.actor, outputPart.id))).code, "part-in-use");
    await unused.ok(deleteDesign({ ...unused.scope, designId: unused.designId }));
    assert.deepEqual(await unused.parts(), {});
  });
});

describe("through the API", () => {
  test("a variant is created and listed, and the build window reads the parameters", async () => {
    const w = await workshop("api");
    const variant = await w.run(createDesignVariantImplementation, { designId: w.designId, parameterValues: ["L=2"] });
    assert.deepEqual(variant.parameterValues, ["L=2"]);
    // Once more answers the same one.
    assert.deepEqual(await w.run(createDesignVariantImplementation, { designId: w.designId, parameterValues: ["L=2.00"] }), variant);
    const design = await w.run(getDesignImplementation, { designId: w.designId });
    assert.deepEqual(design.variants.map(({ parameterValues }) => parameterValues), [["L=1"], ["L=2"]]);

    const { designs } = await getBuildCreateOptions(w.scope);
    assert.deepEqual(designs[0]!.parameters.map(({ symbol, defaultValue }) => [symbol, defaultValue]), [["L", "1"]]);
    const buildId = await w.create(1, "L=2");
    assert.deepEqual((await getBuildPickList({ ...w.scope, buildId }))!.parameterValues, ["L=2"]);
    await w.start(buildId);
    const assembly = await w.run(getBuildAssemblyListImplementation, { buildId });
    assert.deepEqual(assembly.parameterValues, ["L=2"]);
  });

  test("another workspace's design and variants are not there", async () => {
    const [mine, other] = [await workshop("mine"), await workshop("other")];
    const { outputPart } = await other.variant("L=2");
    assert.equal((await refusal(mine.variant("L=3", other.designId))).code, "design-not-found");
    assert.deepEqual(await variantsOf(mine), [["L=1", "0"]]);
    assert.deepEqual(await getPartProductionBuilds({ ...mine.scope, partId: outputPart.id }), []);
    assert.equal(await prisma.designVariant.count({ where: { workspaceId: other.workspaceId } }), 2);
  });
});
