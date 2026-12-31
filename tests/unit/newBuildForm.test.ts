import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { typedFromShown } from "@/lib/designParameterValues";
import { checkNewBuildForm, chooseDesign, openNewBuildForm, readNewBuildForm } from "@/lib/newBuildForm";
import type { BuildCreateOptions } from "@/server/builds/builds";

const length = {
  id: "p-1",
  name: "Length",
  symbol: "L",
  unit: "m",
  attributeId: null,
  attribute: null,
  defaultValue: "1",
  minValue: "0.1",
  maxValue: "10",
  allowedValues: []
};

const options = {
  designs: [
    {
      id: "cord",
      name: "Cord",
      outputPartCatalogNumber: "CORD-0001",
      defaultLocationId: "shelf",
      parameters: [length],
      revisions: [
        { id: "cord-2", revisionNumber: 2 },
        { id: "cord-1", revisionNumber: 1 }
      ]
    },
    {
      id: "supply",
      name: "Bench supply",
      outputPartCatalogNumber: "DESIGN-0001",
      defaultLocationId: "attic",
      parameters: [],
      revisions: [{ id: "supply-1", revisionNumber: 1 }]
    },
    { id: "empty", name: "Empty", outputPartCatalogNumber: "E-1", defaultLocationId: null, parameters: [], revisions: [] }
  ],
  locations: [
    { id: "shelf", isArchived: false },
    { id: "drawer", isArchived: false },
    { id: "attic", isArchived: true }
  ],
  workspaceDefaultLocationId: "drawer"
} as unknown as BuildCreateOptions;

describe("what New build is filled in with (#853)", () => {
  test("empty: nothing chosen, one unit, and what is missing", () => {
    const form = openNewBuildForm(null);
    assert.deepEqual(
      { ...readNewBuildForm(form, options), targetQuantity: form.targetQuantity },
      { design: null, parameters: [], revisionId: "", outputLocationId: "", targetQuantity: "1" }
    );
    assert.deepEqual(checkNewBuildForm(form, options), { problems: ["designId", "outputLocationId"], input: null });
  });

  test("for a design: its latest revision, the default values and the default location", () => {
    assert.deepEqual(checkNewBuildForm(openNewBuildForm({ designId: "cord" }), options).input, {
      designRevisionId: "cord-2",
      targetQuantity: 1,
      outputLocationId: "shelf",
      parameterValues: { L: "1" }
    });
  });

  test("for a revision, a quantity and a variant's values", () => {
    const form = openNewBuildForm({
      designId: "cord",
      revisionId: "cord-1",
      targetQuantity: 5,
      parameterValues: typedFromShown(["L=2"])
    });
    assert.deepEqual(checkNewBuildForm(form, options).input, {
      designRevisionId: "cord-1",
      targetQuantity: 5,
      outputLocationId: "shelf",
      parameterValues: { L: "2" }
    });
  });

  test("before the options are there nothing is sent, and afterwards the same form is filled in", () => {
    const form = openNewBuildForm({ designId: "cord", revisionId: "cord-1" });
    assert.equal(checkNewBuildForm(form, undefined).input, null);
    assert.equal(readNewBuildForm(form, options).revisionId, "cord-1");
  });

  test("a revision that is gone gives way to the latest; a design without one cannot be built", () => {
    assert.equal(readNewBuildForm(openNewBuildForm({ designId: "cord", revisionId: "gone" }), options).revisionId, "cord-2");
    assert.deepEqual(checkNewBuildForm(openNewBuildForm({ designId: "empty" }), options).problems, ["revisionId"]);
  });

  test("an archived default location is not preselected", () => {
    assert.deepEqual(checkNewBuildForm(openNewBuildForm({ designId: "supply" }), options).problems, ["outputLocationId"]);
  });

  test("a location that was cleared stays empty", () => {
    const form = { ...openNewBuildForm({ designId: "cord" }), outputLocationId: "" };
    assert.deepEqual(checkNewBuildForm(form, options).problems, ["outputLocationId"]);
  });
});

test("another design keeps the quantity and nothing else of the one before", () => {
  const form = {
    ...openNewBuildForm({ designId: "cord", revisionId: "cord-1", targetQuantity: 7, parameterValues: { L: "2" } }),
    outputLocationId: "drawer"
  };
  assert.deepEqual(chooseDesign(form, "supply"), {
    designId: "supply",
    revisionId: null,
    targetQuantity: "7",
    parameterValues: {},
    outputLocationId: null
  });
});

test("a quantity that is no whole number, and a value the parameter does not take, are not sent", () => {
  const form = openNewBuildForm({ designId: "cord" });
  for (const targetQuantity of ["", "0", "-1", "1.5", "x"]) {
    assert.deepEqual(checkNewBuildForm({ ...form, targetQuantity }, options), { problems: ["targetQuantity"], input: null });
  }
  assert.deepEqual(checkNewBuildForm({ ...form, parameterValues: { L: "11" } }, options), { problems: [], input: null });
});
