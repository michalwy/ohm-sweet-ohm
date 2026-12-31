// Before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  addParameter,
  fillCatalogNumber,
  newDesignForm,
  openDesignForm,
  readDesignForm,
  rebaseDesignForm,
  setDesignField,
  setParameterAttribute,
  setParameterField,
  type DesignForm,
  type ParameterField
} from "../../src/lib/designForm";
import { placeRefusals, removeLine } from "../../src/lib/recordEdit";
import { createBuildAction, getDesignProductionBuildsForWorkspace } from "../../src/server/builds/buildActions";
import { analyzeShortageAction } from "../../src/server/designs/bomActions";
import { createDesignVariantAction, saveDesignAction } from "../../src/server/designs/designActions";
import { getDesignDetail } from "../../src/server/designs/designs";
import { saveDesign, type DesignSaveRefusal, type SaveDesignInput } from "../../src/server/designs/designSave";
import { getParameterAttributes } from "../../src/server/designs/designParameters";
import { createAttribute } from "../../src/server/parts/attributeMutations";
import { SaveRefusedError } from "../../src/server/recordSave";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { cord, setup, type Fixture } from "./designParameterFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";
import { signInAsOwner } from "./signedInOwner";

/**
 * The save of a design's dialog (#828): its fields and its parameters in one step or nothing at all, by the rules of
 * the single calls (`design-parameters.test.ts`), with every refused place named. And the screens' own actions with
 * the values of a design's parameters.
 */

type Input = Omit<SaveDesignInput, "workspaceId" | "userId">;

async function newPart(f: Fixture) {
  const unit = await prisma.unit.findFirstOrThrow({ where: { workspaceId: f.workspaceId, allowsFraction: false } });
  return { workspaceName: f.workspace.name, unitId: unit.id };
}
const save = (f: Fixture, input: Input) => saveDesign({ ...f.scope, ...input }, () => newPart(f));

async function refusals(run: Promise<unknown>): Promise<DesignSaveRefusal[]> {
  try {
    await run;
  } catch (error) {
    assert.ok(error instanceof SaveRefusedError, String(error));
    return error.refusals as DesignSaveRefusal[];
  }
  throw new assert.AssertionError({ message: "nothing was refused" });
}
const places = (found: DesignSaveRefusal[]) =>
  found.map((refusal) => [
    "list" in refusal && refusal.list ? `${refusal.list}[${refusal.index}]` : refusal.on,
    refusal.fields.join(),
    refusal.code
  ]);

async function read(f: Fixture, designId: string) {
  const design = await getDesignDetail({ ...f.scope, designId });
  assert.ok(design);
  return design;
}
const type = (form: DesignForm, symbol: string, texts: Partial<Record<ParameterField, string>>) => {
  const key = form.parameters.find(({ text }) => text.symbol === symbol)!.key;
  return Object.entries(texts).reduce((now, [field, value]) => setParameterField(now, key, field as ParameterField, value), form);
};
const add = (form: DesignForm, texts: Partial<Record<ParameterField, string>>) => {
  const added = addParameter(form);
  return Object.entries(texts).reduce(
    (now, [field, value]) => setParameterField(now, added.key, field as ParameterField, value),
    added.form
  );
};
const remove = (form: DesignForm, symbol: string) => ({
  ...form,
  parameters: removeLine(form.parameters, form.parameters.find(({ text }) => text.symbol === symbol)!.key)
});

describe("what the dialog sends is saved", () => {
  test("a new design with its parameters, and without", async () => {
    const f = await setup("save-new");
    const number = `CORD-${uniqueSuffix()}`;
    let form = fillCatalogNumber(setDesignField(newDesignForm(), "name", "Cord"), number);
    form = add(form, { name: "Length", symbol: "L", unit: "m", defaultValue: "1", minValue: "0.1", maxValue: "10" });
    form = add(form, { name: "Wires", symbol: "N", defaultValue: "2", allowedValues: "2, 3" });
    const { designId } = await save(f, readDesignForm(form).input);
    const design = await read(f, designId);
    assert.equal(design.outputPart?.catalogNumber, number);
    assert.deepEqual(
      design.parameters,
      [
        { name: "Length", symbol: "L", unit: "m", defaultValue: "1", minValue: "0.1", maxValue: "10", allowedValues: [] },
        { name: "Wires", symbol: "N", unit: null, defaultValue: "2", minValue: null, maxValue: null, allowedValues: ["2", "3"] }
      ].map((parameter, index) => ({ id: design.parameters[index]?.id, attributeId: null, attribute: null, ...parameter }))
    );
    assert.equal(readDesignForm(openDesignForm(design)).count, 0);

    assert.deepEqual(places(await refusals(save(f, readDesignForm(form).input))), [["design", "catalogNumber", "catalog-number-taken"]]);
    const plain = await save(f, { design: { create: { name: "Board", catalogNumber: `B-${uniqueSuffix()}` } } });
    assert.deepEqual((await read(f, plain.designId)).parameters, []);
  });

  test("changed, removed and added at once; what was not touched stays", async () => {
    const f = await setup("save-change");
    const { designId } = await f.design("Cord", [
      { name: "Length", symbol: "L", defaultValue: "1" },
      { name: "Wires", symbol: "N", defaultValue: "2" }
    ]);
    let form = setDesignField(openDesignForm(await read(f, designId)), "description", "Mains");
    form = type(form, "L", { defaultValue: "2.5", maxValue: "5" });
    form = add(remove(form, "N"), { name: "Colour", symbol: "C", defaultValue: "1" });
    await save(f, readDesignForm(form).input);
    const design = await read(f, designId);
    assert.deepEqual([design.name, design.description], ["Cord", "Mains"]);
    assert.deepEqual(await f.parametersOf(designId), ["L=2.5", "C=1"]);
    assert.equal(design.parameters[0]?.maxValue, "5");

    // Two symbols can change places in one save.
    const swapped = type(type(openDesignForm(design), "L", { symbol: "X" }), "C", { symbol: "L" });
    await save(f, readDesignForm(type(swapped, "X", { symbol: "C" })).input);
    assert.deepEqual(await f.parametersOf(designId), ["C=2.5", "L=1"]);
  });

  test("a parameter linked to an attribute, and to another one after that (#829)", async () => {
    const f = await setup("save-attribute");
    const { workspaceId } = f;
    await createAttribute({ workspaceId, name: "Rating", type: "QUANTITY", baseUnitSymbol: "V" });
    const choiceOptions = ["red", "black"].map((label, sortOrder) => ({ label, sortOrder }));
    await createAttribute({ workspaceId, name: "Colour", type: "CHOICE", choiceOptions });
    const note = await createAttribute({ workspaceId, name: "Note", type: "TEXT" });
    const [colour, rating, ...others] = await getParameterAttributes(f.scope);
    assert.deepEqual([colour?.name, rating?.name, others.length], ["Colour", "Rating", 0], "no text attribute is offered");
    const link = (form: DesignForm, symbol: string, attribute: typeof colour | null) =>
      setParameterAttribute(form, form.parameters.find(({ text }) => text.symbol === symbol)!.key, attribute!);

    const { designId } = await f.design("Cord", [{ name: "Value", symbol: "X", unit: "m", defaultValue: "12", minValue: "5" }]);
    await save(f, readDesignForm(link(openDesignForm(await read(f, designId)), "X", rating!)).input);
    const linked = (await read(f, designId)).parameters[0]!;
    assert.deepEqual([linked.attribute?.name, linked.unit, linked.defaultValue, linked.minValue], ["Rating", "V", "12 V", "5 V"]);

    const chosen = type(link(openDesignForm(await read(f, designId)), "X", colour!), "X", { defaultValue: "black" });
    await save(f, readDesignForm(chosen).input);
    const design = await read(f, designId);
    const choice = design.parameters[0]!;
    assert.deepEqual([choice.attributeId, choice.unit, choice.defaultValue, choice.minValue], [colour!.id, null, "black", null]);
    assert.equal(readDesignForm(openDesignForm(design)).count, 0);

    const text = link(openDesignForm(design), "X", { ...colour!, id: note.id });
    const refused = await refusals(save(f, readDesignForm(type(text, "X", { defaultValue: "red" })).input));
    assert.deepEqual(places(refused), [["changed[0]", "attributeId", "parameter-attribute-type"]]);
  });
});

describe("a refusal names its place, and nothing is saved", () => {
  test("a formula or a variant that stands in the way", async () => {
    const f = await setup("save-in-the-way");
    const { designId } = await cord(f);
    const open = openDesignForm(await read(f, designId));
    const attempt = async (form: DesignForm) => {
      const { input, places: sent } = readDesignForm(form);
      const found = placeRefusals(await refusals(save(f, input)), sent);
      const names = new Map(form.parameters.map(({ key, stored }) => [key, stored?.symbol]));
      return found.map(({ line, fields, code, details }) => [line && names.get(line), fields.join(), code, details]);
    };
    assert.deepEqual(await attempt(setDesignField(remove(open, "N"), "name", "Other")), [
      ["N", "", "parameter-in-use", { symbol: "N", designators: "W2, W3", revision: "1" }]
    ]);
    assert.deepEqual(await attempt(type(open, "L", { symbol: "D" })), [
      ["L", "symbol", "parameter-in-use", { symbol: "L", designators: "W1", revision: "1" }]
    ]);
    assert.equal((await read(f, designId)).name, "Cord");

    const other = await f.design("Lead", [{ name: "Length", symbol: "L", defaultValue: "1" }]);
    await runInRequest(await signInAsOwner(f.workspaceId), async () => {
      const made = await createDesignVariantAction({ workspaceSlug: f.workspace.slug, designId: other.designId, parameterValues: { L: "2" } });
      assert.ok(made.ok, JSON.stringify(made));
    });
    const [refused] = await refusals(save(f, readDesignForm(remove(openDesignForm(await read(f, other.designId)), "L")).input));
    assert.equal(refused?.code, "parameter-has-variants");
    assert.match(refused?.details?.parts ?? "", /L=2/);
  });

  test("everything wrong is said at once", async () => {
    const f = await setup("save-wrong");
    const { designId } = await f.design("Cord", [{ name: "Length", symbol: "L", defaultValue: "1" }]);
    const [parameter] = (await read(f, designId)).parameters;
    const { id, ...seen } = parameter!;
    const found = await refusals(
      save(f, {
        design: { id: designId, change: { seen: { name: "Cord", description: null }, set: { name: " " } } },
        parameters: {
          changed: [{ id, seen, set: { defaultValue: "5", maxValue: "2" } }],
          added: [
            { name: " ", symbol: "N", defaultValue: "1" },
            { name: "Twice", symbol: "L", defaultValue: "1" },
            { name: "Both", symbol: "B", defaultValue: "1", minValue: "1", allowedValues: ["1"] },
            { name: "Text", symbol: "T", defaultValue: "1", minValue: "a", maxValue: "b" }
          ]
        }
      })
    );
    assert.deepEqual(places(found), [
      ["design", "name", "name-required"],
      ["changed[0]", "defaultValue", "parameter-value-not-allowed"],
      ["added[0]", "name", "parameter-name-required"],
      ["added[1]", "symbol", "duplicate-parameter-symbol"],
      ["added[2]", "minValue,allowedValues", "invalid-parameter-limits"],
      ["added[3]", "minValue", "invalid-parameter-value"],
      ["added[3]", "maxValue", "invalid-parameter-value"]
    ]);
    assert.deepEqual(await f.parametersOf(designId), ["L=1"]);
  });

  test("somebody else's change in between is not written over", async () => {
    const f = await setup("save-meanwhile");
    const { designId } = await f.design("Cord", [
      { name: "Length", symbol: "L", defaultValue: "1" },
      { name: "Wires", symbol: "N", defaultValue: "2" }
    ]);
    const opened = openDesignForm(await read(f, designId));
    await save(f, readDesignForm(type(setDesignField(opened, "name", "Lead"), "L", { defaultValue: "3" })).input);

    const mine = type(setDesignField(opened, "name", "Mine"), "L", { defaultValue: "4", unit: "m" });
    assert.deepEqual(places(await refusals(save(f, readDesignForm(mine).input))), [
      ["design", "name", "changed-meanwhile"],
      ["changed[0]", "defaultValue", "changed-meanwhile"]
    ]);
    assert.deepEqual(places(await refusals(save(f, readDesignForm(remove(opened, "L")).input))), [["removed[0]", "defaultValue", "changed-meanwhile"]]);
    // Another field of the same parameter is nobody's loss, nor is a save on top of what is there now.
    await save(f, readDesignForm(type(opened, "L", { unit: "m" })).input);
    await save(f, readDesignForm(rebaseDesignForm(mine, await read(f, designId))).input);
    const now = await read(f, designId);
    assert.deepEqual([now.name, now.parameters[0]?.unit, now.parameters[0]?.defaultValue], ["Mine", "m", "4"]);

    const gone = remove(openDesignForm(now), "N");
    await save(f, readDesignForm(gone).input);
    assert.deepEqual(places(await refusals(save(f, readDesignForm(gone).input))), [["removed[0]", "", "parameter-not-found"]]);
  });

  test("a design or a parameter of another workspace is not there", async () => {
    const [f, g] = [await setup("save-mine"), await setup("save-theirs")];
    const [mine, theirs] = [await f.design("Mine"), await g.design("Theirs", [{ name: "Length", symbol: "L", defaultValue: "1" }])];
    assert.deepEqual(places(await refusals(save(f, { design: { id: theirs.designId } }))), [["design", "", "design-not-found"]]);
    const { id, ...seen } = (await read(g, theirs.designId)).parameters[0]!;
    assert.deepEqual(places(await refusals(save(f, { design: { id: mine.designId }, parameters: { removed: [{ id, seen }] } }))), [
      ["removed[0]", "", "parameter-not-found"]
    ]);
    await assert.rejects(saveDesign({ ...g.scope, workspaceId: f.workspaceId, design: { id: mine.designId } }, () => newPart(f)), /permission/i);
  });
});

test("the screens' actions: the dialog's save, a variant, a shortage and a build with values", async () => {
  const f = await setup("screens");
  const made = await cord(f, 100);
  const { slug } = f.workspace;
  await runInRequest(await signInAsOwner(f.workspaceId), async () => {
    const refused = await saveDesignAction({
      workspaceSlug: slug,
      ...readDesignForm(remove(openDesignForm(await read(f, made.designId)), "L")).input
    });
    assert.ok(!refused.ok);
    assert.deepEqual(refused.refusals?.map(({ code, details }) => [code, details?.designators]), [["parameter-in-use", "W1"]]);

    // The design's own part is the variant of the defaults.
    const variant = await createDesignVariantAction({ workspaceSlug: slug, designId: made.designId, parameterValues: { L: "3" } });
    assert.ok(variant.ok, JSON.stringify(variant));
    const { variants } = await read(f, made.designId);
    assert.deepEqual(variants.map(({ parameterValues }) => parameterValues), [["L=1", "N=2"], ["L=3", "N=2"]]);

    const shortage = (parameterValues?: Record<string, string>) =>
      analyzeShortageAction({ workspaceSlug: slug, revisionId: made.revisionId, targetQuantity: 2, parameterValues });
    const analysis = await shortage({ L: "2" });
    assert.ok(analysis.ok, JSON.stringify(analysis));
    assert.equal(analysis.data.lines.find(({ designators }) => designators === "W1")?.requiredQty, 4.04);
    const outside = await shortage({ L: "20" });
    assert.ok(!outside.ok);
    assert.deepEqual([outside.error, outside.errorDetails], [
      "parameter-value-not-allowed",
      { symbol: "L", value: "20", min: "0.1", max: "10" }
    ]);

    const build = (parameterValues?: Record<string, string>) =>
      createBuildAction({ workspaceSlug: slug, designRevisionId: made.revisionId, targetQuantity: 1, outputLocationId: f.locationId, parameterValues });
    const values = [undefined, { L: "2", N: "3" }];
    for (const given of values) {
      const created = await build(given);
      assert.ok(created.ok, JSON.stringify(created));
    }
    assert.ok(!(await build({ L: "x" })).ok);

    // The design's own list holds the builds in production of every variant, not only of its own part.
    await prisma.build.updateMany({ where: { workspaceId: f.workspaceId }, data: { state: "STARTED" } });
    const builds = await getDesignProductionBuildsForWorkspace({ workspaceSlug: slug, designId: made.designId });
    assert.ok(builds.ok);
    assert.deepEqual(builds.data.map(({ parameterValues }) => parameterValues.join()).sort(), ["L=1,N=2", "L=2,N=3"]);
  });
  const stranger = await createApiTestWorkspace("screens-other");
  await runInRequest(await signInAsOwner(stranger.workspace.id), async () => {
    const builds = await getDesignProductionBuildsForWorkspace({ workspaceSlug: stranger.workspace.slug, designId: made.designId });
    assert.ok(builds.ok);
    assert.deepEqual(builds.data, []);
  });
});
