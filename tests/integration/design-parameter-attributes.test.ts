import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { z } from "zod";

import { resolveMemberActor } from "../../src/server/access-control/actor";
import { executeOperation, type OperationImplementation } from "../../src/server/api/execute";
import {
  createBuild,
  getBuildDetail,
  reassignDesignatorAssignment,
  setBuildLineAllocations,
  startBuild
} from "../../src/server/builds/builds";
import {
  createBomLineItemImplementation,
  getDesignImplementation,
  previewBomLineItemMatchesImplementation,
  updateDesignImplementation
} from "../../src/server/designs/designApi";
import { createBomLineItem, getBomLineItems, updateBomLineItem, type BomMatcherInput } from "../../src/server/designs/bomLineItems";
import { saveBom } from "../../src/server/designs/bomSave";
import { deleteDesign, getDesignDetail, updateDesign } from "../../src/server/designs/designs";
import type { DesignParameterInput } from "../../src/server/designs/designParameters";
import { createDesignVariant } from "../../src/server/designs/designVariants";
import { analyzeShortage } from "../../src/server/designs/shortageAnalysis";
import {
  attachOrOverrideCategoryAttribute,
  createAttribute,
  deleteAttribute,
  deleteChoiceOption,
  setCategoryValueAttribute,
  updateAttribute,
  updateChoiceOption
} from "../../src/server/parts/attributeMutations";
import { createPartCategory } from "../../src/server/parts/categories";
import { listPartsImplementation } from "../../src/server/parts/partsApi";
import { LENGTH, needs, refusal, setup, toBuy } from "./designParameterFixtures";
import { prisma } from "./ownerPrisma";

/** A parameter whose values are an attribute's, and which chooses the part of a BOM line (#829, ADR 0055). */

/** Cables in three colours for 300 V, one for 60 V, and a cord whose cable has the colour `C` and stands the voltage `V`. */
async function workshop(label: string, stock: Partial<Record<string, number>> = { "BLACK-300": 10, "WHITE-300": 10 }) {
  const f = await setup(`attr-${label}`);
  const { workspaceId, scope } = f;
  const category = await createPartCategory({ workspaceId, parentId: null, name: "Cables", isAssignable: true });
  const colour = await createAttribute({
    workspaceId,
    name: "Colour",
    type: "CHOICE",
    choiceOptions: ["black", "white", "red"].map((label, sortOrder) => ({ label, sortOrder }))
  });
  const voltage = await createAttribute({ workspaceId, name: "Voltage", type: "QUANTITY", baseUnitSymbol: "V" });
  const note = await createAttribute({ workspaceId, name: "Note", type: "TEXT" });
  const optionId = (label: string) => colour.choiceOptions.find((option) => option.label === label)!.id;

  const parts: Record<string, string> = {};
  for (const [name, colourName, volts] of [
    ["BLACK-60", "black", 60],
    ["BLACK-300", "black", 300],
    ["WHITE-300", "white", 300]
  ] as const) {
    parts[name] = await f.part(name, false, stock[name] ?? 0);
    await prisma.part.update({ where: { id: parts[name] }, data: { primaryCategoryId: category.id } });
    await prisma.partAttributeValue.createMany({
      data: [
        { workspaceId, partId: parts[name], attributeId: colour.id, choiceOptionId: optionId(colourName), displayValue: colourName },
        { workspaceId, partId: parts[name], attributeId: voltage.id, quantityBaseValue: volts, displayValue: `${volts} V` }
      ]
    });
  }

  const C: DesignParameterInput = { name: "Colour", symbol: "C", attributeId: colour.id, defaultValue: "black" };
  const V: DesignParameterInput = { name: "Voltage", symbol: "V", attributeId: voltage.id, defaultValue: "230 V", minValue: "12", maxValue: "1 kV" };
  const cord = await f.design("CORD", [C, V]);
  const byColour: BomMatcherInput = { attributeId: colour.id, operator: "EQ", rawValue: "", parameter: "C" };
  const byVoltage: BomMatcherInput = { attributeId: voltage.id, operator: "GTE", rawValue: "", parameter: "V" };
  const addLine = async (designators: string, matchers: BomMatcherInput[], revisionId = cord.revisionId) => {
    const created = await createBomLineItem({ ...scope, revisionId, input: { designators, categoryId: category.id, matchers } });
    assert.ok(created.ok, JSON.stringify(created));
    return created.data.id;
  };
  const lineId = await addLine("W1", [byColour, byVoltage]);

  const save = (parameters: DesignParameterInput[]) =>
    updateDesign({ ...scope, designId: cord.designId, name: "CORD", description: null, parameters });
  const detail = async () => (await getDesignDetail({ ...scope, designId: cord.designId }))!;
  const bom = async () => (await getBomLineItems({ ...scope, revisionId: cord.revisionId }))[0]!;
  const build = async (parameterValues?: Record<string, string>, targetQuantity = 2) => {
    const created = await createBuild({
      ...scope,
      designRevisionId: cord.revisionId,
      targetQuantity,
      parameterValues,
      outputLocationId: f.locationId
    });
    assert.ok(created.ok, JSON.stringify(created));
    return created.data.id;
  };
  const buildLine = async (buildId: string) => (await getBuildDetail({ ...scope, buildId }))!.lines[0]!;
  /** What the build's line took, and which parts are offered for it. */
  const chosen = async (buildId: string) => {
    const line = await buildLine(buildId);
    return {
      took: line.allocations.map(({ part }) => part.catalogNumber),
      offered: line.matchCandidates.map(({ catalogNumber }) => catalogNumber)
    };
  };
  const actor = (await resolveMemberActor({ userId: f.ownerId, workspace: { id: workspaceId } }))!;
  const execute = <TInput extends z.ZodType, TOutput extends z.ZodType>(
    operation: OperationImplementation<TInput, TOutput>,
    input: unknown
  ) => executeOperation(actor, operation, input);
  const variant = (values: Record<string, string>) =>
    createDesignVariant({ ...scope, designId: cord.designId, parameterValues: values });
  /** The attribute values of a part, as they are shown. */
  const attributesOf = async (partId: string) =>
    (
      await prisma.partAttributeValue.findMany({ where: { partId }, include: { choiceOption: true }, orderBy: { attribute: { name: "asc" } } })
    ).map(({ choiceOption, displayValue }) => choiceOption?.label ?? displayValue);
  return {
    ...f,
    ...cord,
    category,
    colour,
    voltage,
    note,
    optionId,
    parts,
    C,
    V,
    byColour,
    byVoltage,
    lineId,
    addLine,
    save,
    detail,
    bom,
    build,
    buildLine,
    chosen,
    execute,
    variant,
    attributesOf
  };
}

describe("a parameter that chooses the part", () => {
  test("a black cord takes the black cable, a white one the white", async () => {
    const w = await workshop("colour");
    assert.deepEqual(await w.chosen(await w.build({ C: "Black" })), { took: ["BLACK-300"], offered: ["BLACK-300"] });
    assert.deepEqual(await w.chosen(await w.build({ C: "white" })), { took: ["WHITE-300"], offered: ["WHITE-300"] });
    // Nothing given: the default.
    assert.deepEqual((await w.chosen(await w.build())).took, ["BLACK-300"]);

    // The build says what it asks for, not what the BOM's default is.
    const line = await w.buildLine(await w.build({ C: "white", V: "0.1 kV" }));
    assert.deepEqual(line.matchSpec?.matchers.map(({ attributeName, displayValue }) => [attributeName, displayValue]), [
      ["Colour", "white"],
      ["Voltage", "100 V"]
    ]);
  });

  test("with only the white cable left the black cord is short, and the white one is refused for it", async () => {
    const w = await workshop("short", { "WHITE-300": 10 });
    const short = await w.analyze(w.revisionId, 2, { C: "black" });
    assert.deepEqual(short.lines.map(({ availableQty, gapQty, matchCount }) => [availableQty, gapQty, matchCount]), [[0, 2, 1]]);
    assert.deepEqual(toBuy(short), [["BLACK-300", 2]]);
    assert.deepEqual((await w.analyze(w.revisionId, 2, { C: "white" })).lines.map(({ gapQty }) => gapQty), [0]);
    // The link to the parts filters by the values of the analysis.
    const [colour] = (await w.analyze(w.revisionId, 2, { C: "white" })).lines[0]!.matchers;
    assert.deepEqual([colour!.displayValue, colour!.choiceOptionId], ["white", w.optionId("white")]);

    const buildId = await w.build({ C: "black" });
    assert.deepEqual(await w.chosen(buildId), { took: [], offered: ["BLACK-300"] });
    const { id: buildLineItemId } = await w.buildLine(buildId);
    const allocate = (partId: string) =>
      setBuildLineAllocations({ ...w.scope, buildLineItemId, entries: [{ partId, sourceLocationId: w.locationId, quantity: "2" }] });
    assert.deepEqual(await allocate(w.parts["WHITE-300"]!), { ok: false, error: "part-does-not-match-spec" });
    // An analysis for the build is one for its values.
    const white = await w.build({ C: "white" });
    const own = await analyzeShortage({ ...w.scope, revisionId: w.revisionId, targetQuantity: 2, buildId: white });
    assert.deepEqual(own.lines.map(({ gapQty }) => gapQty), [0]);
  });

  test("Change part takes only what the build's values ask for", async () => {
    const w = await workshop("change", { "BLACK-60": 5, "BLACK-300": 5, "WHITE-300": 5 });
    const buildId = await w.build({ C: "black", V: "24 V" });
    assert.deepEqual((await w.chosen(buildId)).offered, ["BLACK-300", "BLACK-60"]);
    const started = await startBuild({ ...w.scope, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    const { units } = (await getBuildDetail({ ...w.scope, buildId }))!;
    const { assignmentId } = units[0]!.designators[0]!;
    const change = (partId: string) =>
      reassignDesignatorAssignment({ ...w.scope, assignmentId, partId, sourceLocationId: w.locationId });
    assert.deepEqual(await change(w.parts["WHITE-300"]!), { ok: false, error: "part-does-not-match-spec" });
    assert.equal((await change(w.parts["BLACK-60"]!)).ok, true);
  });

  test("a comparison works like a choice: a cable for V or more", async () => {
    const w = await workshop("compare", { "BLACK-60": 5, "BLACK-300": 5 });
    const offered = async (V: string) => (await w.chosen(await w.build({ V }))).offered;
    // A number alone counts volts.
    assert.deepEqual(await offered("60"), ["BLACK-300", "BLACK-60"]);
    assert.deepEqual(await offered("61 V"), ["BLACK-300"]);
    assert.deepEqual(await offered("0.5 kV"), []);
    assert.deepEqual(needs(await w.analyze(w.revisionId, 2, { V: "500" })), [["W1", 2]]);
    assert.equal((await w.analyze(w.revisionId, 2, { V: "500" })).lines[0]!.matchCount, 0);
  });

  test("a pinned line takes its part whatever the values", async () => {
    const w = await workshop("pinned");
    const updated = await updateBomLineItem({
      ...w.scope,
      lineItemId: w.lineId,
      input: { designators: "W1", pinnedPartId: w.parts["WHITE-300"], matchers: [w.byColour] }
    });
    assert.ok(updated.ok);
    assert.deepEqual((await w.chosen(await w.build({ C: "black" }))).took, ["WHITE-300"]);
  });

  test("a build keeps its choice when the BOM's default changes", async () => {
    const w = await workshop("keeps", { "WHITE-300": 5 });
    const [own, white] = [await w.build(), await w.build({ C: "white" })];
    await w.save([{ ...w.C, defaultValue: "white" }, w.V]);
    assert.deepEqual((await w.chosen(own)).offered, ["BLACK-300"]);
    assert.deepEqual((await w.chosen(white)).offered, ["WHITE-300"]);
    // One from before the parameters makes the design's own part, and has its values.
    await prisma.build.update({ where: { id: own }, data: { variantId: null } });
    assert.deepEqual((await w.chosen(own)).offered, ["BLACK-300"]);
    // The BOM counts with the new default.
    assert.deepEqual((await w.bom()).matchCount, 1);
    assert.deepEqual((await w.bom()).matchers.map(({ parameter, displayValue }) => [parameter, displayValue]), [
      ["C", "white"],
      ["V", "230 V"]
    ]);
  });

  test("a sub-assembly and a build it waits for take the parts of their own variant", async () => {
    const w = await workshop("inside", {});
    const white = await w.variant({ C: "white" });
    const kit = await w.design("KIT");
    await w.line(kit.revisionId, "K1", white.outputPart.id);
    const analysis = await w.analyze(kit.revisionId, 3);
    assert.deepEqual(toBuy(analysis), [["WHITE-300", 3]]);
    assert.deepEqual(analysis.lines[0]!.sourcingParameterValues, ["C=white", "V=230 V"]);
    // Counted on while it is being allocated, and what it lacks is white too (#749).
    await w.build({ C: "white" }, 3);
    assert.deepEqual(toBuy(await w.analyze(kit.revisionId, 3)), [["WHITE-300", 3]]);
  });
});

describe("the part of a variant", () => {
  test("two colours are two parts, each with its attribute values", async () => {
    const w = await workshop("parts");
    await w.build({ C: "black" });
    await w.build({ C: "white", V: "60" });
    const { variants } = await w.detail();
    assert.deepEqual(variants.map(({ parameterValues }) => parameterValues), [
      ["C=black", "V=230 V"],
      ["C=white", "V=60 V"]
    ]);
    const [black, white] = variants.map(({ outputPart }) => outputPart);
    assert.deepEqual([await w.attributesOf(black!.id), await w.attributesOf(white!.id)], [
      ["black", "230 V"],
      ["white", "60 V"]
    ]);
    assert.match(white!.catalogNumber, / C=white V=60 V$/);
    const listed = await w.execute(listPartsImplementation, { attributeFilters: [`${w.colour.id}=${w.optionId("white")}`] });
    assert.ok(listed.ok, JSON.stringify(listed));
    assert.deepEqual(listed.data.items.map(({ catalogNumber }) => catalogNumber).sort(), [white!.catalogNumber, "WHITE-300"].sort());
  });

  test("a value of its own stays, and one linked later reaches the variants there are", async () => {
    const w = await workshop("later");
    const plain = await w.design("PLAIN", [LENGTH, { ...w.C, attributeId: null, symbol: "N", defaultValue: "24" }]);
    const make = (N: string) => createDesignVariant({ ...w.scope, designId: plain.designId, parameterValues: { N } });
    const [half, full] = [(await make("12")).outputPart.id, (await make("230")).outputPart.id];
    await prisma.partAttributeValue.create({
      data: { workspaceId: w.workspaceId, partId: half, attributeId: w.voltage.id, quantityBaseValue: 13, displayValue: "13 V" }
    });
    const save = (parameters: DesignParameterInput[]) =>
      updateDesign({ ...w.scope, designId: plain.designId, name: "PLAIN", description: null, parameters });
    await save([LENGTH, { ...w.V, symbol: "N", defaultValue: "24" }]);
    assert.deepEqual([await w.attributesOf(plain.outputPartId), await w.attributesOf(half), await w.attributesOf(full)], [
      ["24 V"],
      ["13 V"],
      ["230 V"]
    ]);
    // The values are the same ones, now with their unit.
    const { variants } = (await getDesignDetail({ ...w.scope, designId: plain.designId }))!;
    assert.deepEqual(variants.map(({ parameterValues }) => parameterValues[1]), ["N=24 V", "N=12 V", "N=230 V"]);
    assert.equal((await make("0.23 kV")).outputPart.id, full);
  });

  test("a part is sorted by the value it gets where its category sorts by that attribute", async () => {
    const w = await workshop("sort");
    const { workspaceId } = w;
    await attachOrOverrideCategoryAttribute({
      workspaceId,
      categoryId: w.category.id,
      attributeId: w.voltage.id,
      sortOrder: 0,
      defaultValue: null,
      isPrimary: false
    });
    await setCategoryValueAttribute({ workspaceId, categoryId: w.category.id, attributeId: w.voltage.id });
    await prisma.part.update({ where: { id: w.outputPartId }, data: { primaryCategoryId: w.category.id } });
    const made = await w.variant({ V: "1 kV" });
    const { valueSortNumber } = await prisma.part.findUniqueOrThrow({ where: { id: made.outputPart.id } });
    assert.equal(Number(valueSortNumber), 1000);
  });
});

describe("what a parameter and a matcher accept", () => {
  test("values are the attribute's: an option in any case, a quantity in any unit, within the limits", async () => {
    const w = await workshop("values");
    const { parameters } = await w.detail();
    assert.deepEqual(
      parameters.map(({ symbol, unit, attributeId, defaultValue, minValue, maxValue, allowedValues }) => [
        symbol, unit, attributeId, defaultValue, minValue, maxValue, allowedValues
      ]),
      [
        ["C", null, w.colour.id, "black", null, null, ["black", "white", "red"]],
        ["V", "V", w.voltage.id, "230 V", "12 V", "1 kV", []]
      ]
    );
    const refused = (values: Record<string, string>) => refusal(w.analyze(w.revisionId, 1, values));
    assert.deepEqual(await refused({ C: "green" }), {
      code: "parameter-value-not-allowed",
      symbol: "C",
      value: "green",
      allowed: "black, white, red"
    });
    assert.deepEqual(await refused({ V: "2 kV" }), {
      code: "parameter-value-not-allowed",
      symbol: "V",
      value: "2 kV",
      min: "12 V",
      max: "1 kV"
    });
    assert.deepEqual(await refused({ V: "5 A" }), { code: "invalid-parameter-value", symbol: "V", unit: "V" });
    // What is read can be sent back.
    await w.save(parameters);
    assert.deepEqual((await w.detail()).parameters, parameters);
  });

  test("refuses a text attribute, an unknown one, a default that is no option, and limits on a choice", async () => {
    const w = await workshop("refused");
    const codeOf = async (parameter: DesignParameterInput) => (await refusal(w.save([parameter, w.V]))).code;
    assert.equal(await codeOf({ ...w.C, attributeId: w.note.id }), "parameter-attribute-type");
    assert.equal(await codeOf({ ...w.C, attributeId: "missing" }), "attribute-not-found");
    assert.equal(await codeOf({ ...w.C, defaultValue: "green" }), "parameter-value-not-allowed");
    assert.equal(await codeOf({ ...w.C, allowedValues: ["black"] }), "invalid-parameter-limits");
    assert.equal(await codeOf({ ...w.C, minValue: "1" }), "invalid-parameter-limits");
  });

  test("a formula counts a quantity in its base unit, and does not know a choice", async () => {
    const w = await workshop("formula");
    const add = (quantityPerDesignator: string) =>
      createBomLineItem({
        ...w.scope,
        revisionId: w.revisionId,
        input: { designators: "R1", pinnedPartId: w.parts["BLACK-60"], quantityPerDesignator, matchers: [] }
      });
    assert.equal((await add("V / 10")).ok, true);
    assert.deepEqual(needs(await w.analyze(w.revisionId, 1, { V: "0.1 kV" })).at(-1), ["R1", 10]);
    assert.deepEqual(await refusal(add("C * 2")), { code: "formula-symbol-unknown", symbol: "C" });
  });

  test("a matcher takes a parameter of its own attribute only, and goes with that parameter", async () => {
    const w = await workshop("matcher");
    const update = (matcher: BomMatcherInput) =>
      updateBomLineItem({ ...w.scope, lineItemId: w.lineId, input: { designators: "W1", matchers: [matcher] } });
    assert.deepEqual(await refusal(update({ ...w.byColour, parameter: "V" })), { code: "parameter-attribute-differs", symbol: "V" });
    assert.deepEqual(await refusal(update({ ...w.byColour, parameter: "X" })), { code: "parameter-not-found", symbol: "X" });
    // A choice is compared as one.
    assert.deepEqual(await update({ ...w.byColour, operator: "GTE" }), { ok: false, error: "invalid-operator-for-type" });

    const inUse = { code: "parameter-in-use", designators: "W1", revision: "1" };
    assert.deepEqual(await refusal(w.save([w.C])), { ...inUse, symbol: "V" });
    const number = { ...w.C, attributeId: null, defaultValue: "1" };
    assert.deepEqual(await refusal(w.save([number, w.V])), { ...inUse, symbol: "C" });
    // Another symbol is no other parameter.
    const { parameters } = await w.detail();
    await w.save(parameters.map((parameter) => (parameter.symbol === "C" ? { ...parameter, symbol: "colour" } : parameter)));
    assert.deepEqual((await w.bom()).matchers.map(({ parameter }) => parameter), ["colour", "V"]);
    assert.deepEqual((await w.chosen(await w.build({ colour: "white" }))).took, ["WHITE-300"]);
  });

  test("a number becomes a choice only as another parameter, when no two variants differ in it", async () => {
    const w = await workshop("becomes");
    const plain = await w.design("PLAIN", [{ ...LENGTH, symbol: "X" }]);
    const save = (parameters: DesignParameterInput[]) =>
      updateDesign({ ...w.scope, designId: plain.designId, name: "PLAIN", description: null, parameters });
    const { parameters: [before] } = (await getDesignDetail({ ...w.scope, designId: plain.designId }))!;
    await save([{ ...w.C, id: before!.id, symbol: "X" }]);
    const { parameters: [after], variants } = (await getDesignDetail({ ...w.scope, designId: plain.designId }))!;
    assert.notEqual(after!.id, before!.id);
    assert.deepEqual(variants.map(({ parameterValues }) => parameterValues), [["X=black"]]);
    await createDesignVariant({ ...w.scope, designId: plain.designId, parameterValues: { X: "red" } });
    assert.equal((await refusal(save([{ ...LENGTH, symbol: "X" }]))).code, "parameter-has-variants");
  });
});

describe("an attribute that a design uses", () => {
  test("neither it nor an option of a default or of a variant can be deleted or changed in kind", async () => {
    const w = await workshop("in-use");
    const { workspaceId } = w;
    await w.variant({ C: "red" });
    const codeOf = async (run: Promise<unknown>) => (await refusal(run)).code;
    const withoutPartValues = () => prisma.partAttributeValue.deleteMany({ where: { workspaceId } });
    await withoutPartValues();
    for (const { id } of [w.colour, w.voltage]) assert.equal(await codeOf(deleteAttribute({ workspaceId, attributeId: id })), "attribute-in-use");
    for (const option of ["black", "red"]) {
      assert.equal(await codeOf(deleteChoiceOption({ workspaceId, optionId: w.optionId(option) })), "choice-option-in-use");
    }
    await deleteChoiceOption({ workspaceId, optionId: w.optionId("white") });
    assert.equal(
      await codeOf(updateAttribute({ workspaceId, attributeId: w.voltage.id, name: "Voltage", type: "QUANTITY", baseUnitSymbol: "A" })),
      "attribute-shape-in-use"
    );
    // A design goes with all of it.
    assert.deepEqual(await deleteDesign({ ...w.scope, designId: w.designId }), { ok: true });
    await deleteAttribute({ workspaceId, attributeId: w.colour.id });
  });

  test("a renamed option shows its new name, and is the same value", async () => {
    const w = await workshop("renamed");
    const buildId = await w.build({ C: "white" });
    await updateChoiceOption({ workspaceId: w.workspaceId, optionId: w.optionId("white"), label: "ivory", sortOrder: 1 });
    const detail = (await getBuildDetail({ ...w.scope, buildId }))!;
    assert.deepEqual(detail.parameterValues, ["C=ivory", "V=230 V"]);
    assert.equal(detail.lines[0]!.matchSpec?.matchers[0]!.displayValue, "ivory");
    const again = await w.variant({ C: "ivory" });
    assert.equal(again.outputPart.id, detail.outputPart.id);
    assert.deepEqual((await w.detail()).parameters[0]!.allowedValues, ["black", "ivory", "red"]);
  });
});

describe("the BOM of a design with such a parameter", () => {
  test("is saved as a whole: a value becomes a parameter, and a page that has not seen that is refused", async () => {
    const w = await workshop("save");
    const seen = async () => {
      const line = await w.bom();
      return {
        designators: line.designators,
        quantityPerDesignator: line.quantityPerDesignator,
        notes: line.notes,
        spec: {
          categoryId: line.category?.id ?? null,
          pinnedPartId: null,
          matchers: line.matchers.map(({ attributeId, operator, displayValue: value, parameter }) => ({ attributeId, operator, value, parameter }))
        }
      };
    };
    const save = (matchers: BomMatcherInput[], now: Awaited<ReturnType<typeof seen>>) =>
      saveBom({
        ...w.scope,
        revision: { id: w.revisionId },
        lines: { changed: [{ id: w.lineId, seen: now, set: { spec: { categoryId: w.category.id, matchers } } }] }
      });
    const fixed = { attributeId: w.colour.id, operator: "EQ" as const, rawValue: "white" };
    const first = await seen();
    // A default that changed meanwhile changes nothing about the line.
    await w.save([{ ...w.C, defaultValue: "red" }, w.V]);
    await save([fixed], first);
    assert.deepEqual((await w.bom()).matchers.map(({ parameter, displayValue }) => [parameter, displayValue]), [[null, "white"]]);
    const now = await seen();
    await save([w.byColour], now);
    assert.deepEqual((await w.bom()).matchers.map(({ parameter, displayValue }) => [parameter, displayValue]), [["C", "red"]]);

    const codes = async (run: Promise<unknown>) => {
      try {
        await run;
      } catch (error) {
        return (error as { refusals: Array<{ code: string; fields: string[] }> }).refusals.map(({ code, fields }) => [code, ...fields]);
      }
      return [];
    };
    assert.deepEqual(await codes(save([fixed], now)), [["changed-meanwhile", "spec"]]);
    assert.deepEqual(await codes(save([{ ...w.byColour, parameter: "V" }], await seen())), [["parameter-attribute-differs", "matchers.0"]]);
  });

  test("over the API: a parameter in place of a value, counted at the default", async () => {
    const w = await workshop("api");
    const matcher = { attributeId: w.colour.id, operator: "EQ", parameter: "C" };
    const created = await w.execute(createBomLineItemImplementation, { revisionId: w.revisionId, designators: "W2", matchers: [matcher] });
    assert.ok(created.ok, JSON.stringify(created));
    // The two black cables, and the cord itself: its own part is black.
    assert.equal(created.data.matchCount, 3);
    assert.deepEqual([created.data.matchers[0]!.parameter, created.data.matchers[0]!.displayValue], ["C", "black"]);
    const preview = await w.execute(previewBomLineItemMatchesImplementation, {
      revisionId: w.revisionId,
      categoryId: w.category.id,
      matchers: [matcher]
    });
    assert.ok(preview.ok, JSON.stringify(preview));
    assert.deepEqual(preview.data.parts.map(({ catalogNumber }) => catalogNumber), ["BLACK-300", "BLACK-60"]);
    const without = await w.execute(previewBomLineItemMatchesImplementation, { matchers: [{ attributeId: w.colour.id, operator: "EQ" }] });
    assert.equal(without.ok, false);

    const design = await w.execute(getDesignImplementation, { designId: w.designId });
    assert.ok(design.ok, JSON.stringify(design));
    assert.equal(design.data.parameters[0]!.attributeId, w.colour.id);
    const sent = await w.execute(updateDesignImplementation, { designId: w.designId, parameters: design.data.parameters });
    assert.ok(sent.ok, JSON.stringify(sent));
    assert.deepEqual(sent.data.parameters, design.data.parameters);
  });
});
