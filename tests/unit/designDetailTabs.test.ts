import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { failed, keysAsCopy, loaded, loading, renderDetailTab, withoutListControls } from "./renderDetailTab";

import {
  getDesignDetailTabs,
  getShownRevision,
  type DesignDetailTabsCopy,
  type DesignDetailTabsInput
} from "@/app/design-detail-tabs";

const revisions = [
  { id: "rev-1", revisionNumber: 1, notes: null },
  { id: "rev-2", revisionNumber: 2, notes: "USB-C" }
] as unknown as NonNullable<DesignDetailTabsInput["revision"]>[];

const design = {
  id: "design-1",
  name: "Bench supply",
  description: "0 to 30 V, 3 A",
  outputPart: { id: "part-9", catalogNumber: "DESIGN-0001" },
  createdAt: new Date("2026-12-01T10:00:00Z")
} as unknown as DesignDetailTabsInput["design"];

const input: DesignDetailTabsInput = {
  copy: keysAsCopy<DesignDetailTabsCopy>(["buildStates", "lifecycleBadgeLabels", "lifecycleStatusLabels", "matchColumns"]),
  attributes: loaded([]),
  workspaceSlug: "bench",
  design,
  detail: loaded({ ...design, parameters: [], variants: [], revisions } as unknown as NonNullable<DesignDetailTabsInput["detail"]["data"]>),
  revision: revisions[1] ?? null,
  onSelectRevision: () => {},
  lineItems: loaded([
    {
      id: "line-1",
      designators: "R1-R4",
      quantity: 4,
      quantityPerDesignator: "1",
      pinnedPart: null,
      category: { name: "Resistors" },
      matchers: [{ id: "m-1", attributeName: "Resistance", operator: "EQ", parameter: null, displayValue: "10 kΩ" }],
      matchCount: 7
    }
  ] as unknown as NonNullable<DesignDetailTabsInput["lineItems"]["data"]>),
  productionBuilds: loaded([
    {
      buildId: "build-1",
      designName: "Bench supply",
      parameterValues: [],
      revisionNumber: 1,
      targetQuantity: 5,
      state: "STARTED" as const,
      inProductionQty: 3
    }
  ]),
  canReadBuilds: true,
  canWrite: true,
  canWriteShoppingLists: true,
  shortageTargetQuantity: 12,
  onShortageTargetQuantityChange: () => {},
  shortageParameterValues: {},
  onShortageParameterValuesChange: () => {},
  onAddVariant: () => {},
  onAddRevision: () => {},
  onEditRevision: () => {},
  onToast: () => {}
};

const tabs = (change: Partial<DesignDetailTabsInput> = {}) => getDesignDetailTabs({ ...input, ...change });

function tabHtml(id: string, change: Partial<DesignDetailTabsInput> = {}) {
  const tab = tabs(change).find((candidate) => candidate.id === id);
  assert.ok(tab, id);
  return renderDetailTab(tab.content);
}

describe("getShownRevision", () => {
  test("the one chosen, or the latest while none of this design's is", () => {
    assert.equal(getShownRevision(revisions, "rev-1")?.id, "rev-1");
    assert.equal(getShownRevision(revisions, null)?.id, "rev-2");
    assert.equal(getShownRevision(revisions, "of-another-design")?.id, "rev-2");
    assert.equal(getShownRevision([...revisions].reverse(), null)?.id, "rev-2");
    assert.equal(getShownRevision([], null), null);
  });
});

describe("getDesignDetailTabs", () => {
  test("the BOM, the details, the revisions, the builds and the shortage", () => {
    assert.deepEqual(
      tabs().map(({ id, count }) => [id, count]),
      [["bom", 1], ["details", undefined], ["revisions", 2], ["builds", 1], ["shortage", undefined]]
    );
  });

  test("without the permission to read builds there is no tab for them", () => {
    assert.deepEqual(tabs({ canReadBuilds: false }).map(({ id }) => id), ["bom", "details", "revisions", "shortage"]);
  });

  test("the revision is named in the BOM and in the shortage analysis, and both can change it", () => {
    for (const id of ["bom", "shortage"]) {
      const html = tabHtml(id);
      assert.match(html, /<option[^>]*>v1<\/option>/, id);
      assert.match(html, /<option value="rev-2" selected="">v2<\/option>/, id);
    }
  });

  test("the notes of the chosen revision stand whole outside the select, and nothing where it has none (#864)", () => {
    for (const id of ["bom", "shortage"]) {
      assert.match(tabHtml(id), /<\/select>[^]*revisionNotes:<\/span> USB-C</, id);
      assert.doesNotMatch(tabHtml(id, { revision: revisions[0] ?? null }), /revisionNotes|USB-C/, id);
    }
  });

  test("Details: the whole description and the output part; an empty description says so (#864)", () => {
    const html = tabHtml("details");
    assert.match(html, /description<[^]*0 to 30 V, 3 A[^]*outputPart<[^]*DESIGN-0001/);
    assert.match(tabHtml("details", { design: { ...design, description: null } }), /description<[^]*no value[^]*DESIGN-0001/);
  });

  test("BOM: the lines, and nothing that changes them", () => {
    const html = withoutListControls(tabHtml("bom"));
    for (const text of ["R1-R4", "Resistors", "Resistance = 10 kΩ", "7"]) {
      assert.ok(html.includes(text), text);
    }
    // The one button of a line shows its matching parts, and nothing of them is there before it is pressed (#873).
    assert.equal(html.match(/<button/g)?.length, 1);
    assert.match(html, /<button aria-expanded="false"[^>]*><span>7<span class="sr-only"> lineMatchesOf</);
    assert.doesNotMatch(html, /<input|<section|loadingLineMatches/);
  });

  test("Revisions: their notes, and which revision is chosen", () => {
    const html = tabHtml("revisions");
    assert.match(html, /addRevision/);
    assert.equal(html.match(/<button[^>]*aria-label="editRevision"/g)?.length, 2);
    assert.doesNotMatch(withoutListControls(tabHtml("revisions", { canWrite: false })), /<button/);
    assert.match(html, /aria-selected="false"[^]*v1[^]*aria-selected="true"[^]*v2[^]*USB-C/);
  });

  test("Builds: the builds that are making the design", () => {
    assert.match(tabHtml("builds"), /Bench supply r1 ×5.*STARTED.*3/);
  });

  test("Shortage: the target quantity", () => {
    assert.match(tabHtml("shortage"), /value="12"/);
  });

  describe("a design with parameters (#828)", () => {
    const parameters = [
      { id: "p-1", name: "Length", symbol: "L", unit: "m", attributeId: null, attribute: null, defaultValue: "1", minValue: "0.1", maxValue: "10", allowedValues: [] },
      { id: "p-2", name: "Wires", symbol: "N", unit: null, attributeId: null, attribute: null, defaultValue: "2", minValue: null, maxValue: null, allowedValues: ["2", "3"] }
    ];
    const variants = [
      { outputPart: { id: "part-9", catalogNumber: "DESIGN-0001", currentStock: "4" }, parameterValues: ["L=1", "N=2"] },
      { outputPart: { id: "part-10", catalogNumber: "DESIGN-0001 L=2 N=2", currentStock: "0" }, parameterValues: ["L=2", "N=2"] }
    ];
    const line = input.lineItems.data![0]!;
    const withParameters: Partial<DesignDetailTabsInput> = {
      detail: loaded({ ...design, parameters, variants, revisions }),
      lineItems: loaded([
        { ...line, id: "line-1", quantity: 1, quantityPerDesignator: "L + 0.02" },
        { ...line, id: "line-2", quantity: 2, quantityPerDesignator: "L - 5" }
      ])
    };

    test("Variants: the parameters, and each set of values with its part and stock", () => {
      assert.deepEqual(
        tabs(withParameters).map(({ id, count }) => [id, count]),
        [["bom", 2], ["details", undefined], ["revisions", 2], ["variants", 2], ["builds", 1], ["shortage", undefined]]
      );
      const html = tabHtml("variants", withParameters);
      assert.match(html, /Length L \(m\) = 1 \[0\.1–10\]; Wires N = 2 \[2, 3\]/);
      assert.match(html, /L=1, N=2.*DESIGN-0001.*>4<.*L=2, N=2.*DESIGN-0001 L=2 N=2.*>0</);
      assert.match(html, /<button[^>]*>addVariant</);
      assert.doesNotMatch(tabHtml("variants", { ...withParameters, canWrite: false }), /addVariant/);
    });

    test("Variants: a build can be started from each, by whoever may create builds (#853)", () => {
      assert.doesNotMatch(tabHtml("variants", withParameters), /createBuild/);
      const html = tabHtml("variants", { ...withParameters, canWrite: false, onBuildVariant: () => {} });
      assert.equal(html.match(/<button[^>]*>createBuild</g)?.length, 2);
    });

    test("BOM: a formula with its result at the defaults, or why it has none", () => {
      const html = tabHtml("bom", withParameters);
      assert.match(html, /linesAtDefaults/);
      assert.match(html, /1 × \(L \+ 0\.02\) = 1\.02/);
      assert.match(html, /2 × \(L - 5\)<[^]*formulaNegative/);
    });

    test("a matcher that compares with a parameter says so, with its default; a choice names its attribute (#829)", () => {
      const options = ["red", "black"];
      const colour = {
        ...parameters[1]!,
        id: "p-3",
        name: "Cable colour",
        symbol: "C",
        attributeId: "attr-c",
        attribute: {
          id: "attr-c",
          name: "Colour",
          type: "CHOICE" as const,
          baseUnitSymbol: null,
          displayUnitSymbol: null,
          choiceOptions: options.map((label) => ({ id: label, label }))
        },
        defaultValue: "red",
        allowedValues: options
      };
      const matcher = { ...line.matchers[0]!, attributeName: "Colour", parameter: "C", displayValue: "red" };
      const changed: Partial<DesignDetailTabsInput> = {
        detail: loaded({ ...design, parameters: [colour], variants, revisions }),
        lineItems: loaded([{ ...line, matchers: [matcher] }])
      };
      const html = tabHtml("bom", changed);
      assert.match(html, /linesAtDefaults/);
      assert.match(html, /Colour = C \(red\)/);
      assert.match(tabHtml("variants", changed), /Cable colour C = red \[Colour\]/);
      assert.match(tabHtml("shortage", changed), /<select[^>]*id="shortage-C".*<option value="black">black/);
    });

    test("Shortage: a field for each, at its default or as it was typed; what it does not take is said", () => {
      const html = tabHtml("shortage", withParameters);
      assert.match(html, /Length L \(m\)<input[^>]*id="shortage-L"[^>]*value="1"/);
      assert.match(html, /<select[^>]*id="shortage-N".*<option value="2" selected="">2<\/option><option value="3">3/);
      const refused = tabHtml("shortage", { ...withParameters, shortageParameterValues: { L: "20" } });
      assert.match(refused, /<input[^>]*aria-invalid="true"[^>]*value="20"/);
      assert.match(refused, /L goes from 0\.1 to 10\./);
    });
  });

  test("without parameters nothing of them is shown (#828)", () => {
    assert.doesNotMatch(tabHtml("bom"), /formula|linesAtDefaults/);
    assert.doesNotMatch(tabHtml("shortage"), /shortage-/);
  });

  test("loading, a failure and nothing to show are told apart", () => {
    const noRevisions = { detail: loaded({ ...design, parameters: [], variants: [], revisions: [] }), revision: null };
    const cases: [string, Partial<DesignDetailTabsInput>, string][] = [
      ["bom", { detail: loading, revision: null }, "loadingDetails"],
      ["bom", { detail: failed, revision: null }, "requestFailed"],
      ["bom", noRevisions, "noRevisions"],
      ["bom", { lineItems: loading }, "loadingDetails"],
      ["bom", { lineItems: failed }, "requestFailed"],
      ["bom", { lineItems: loaded([]) }, "noLineItems"],
      ["revisions", { detail: loading, revision: null }, "loadingDetails"],
      ["revisions", { detail: failed, revision: null }, "requestFailed"],
      ["builds", { productionBuilds: failed }, "requestFailed"],
      ["builds", { productionBuilds: loaded([]) }, "noProductionBuilds"],
      ["shortage", { detail: loading, revision: null }, "loadingDetails"],
      ["shortage", { detail: failed, revision: null }, "requestFailed"],
      ["shortage", noRevisions, "noRevisions"]
    ];

    for (const [id, change, expected] of cases) {
      const html = tabHtml(id, change);
      for (const message of ["loadingDetails", "requestFailed", "noRevisions", "noLineItems", "noProductionBuilds"]) {
        assert.equal(html.includes(message), message === expected, `${id}: ${message} instead of ${expected}`);
      }
    }
  });
});
