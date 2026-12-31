import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { failed, keysAsCopy, loaded, loading, renderDetailTab } from "./renderDetailTab";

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
  outputPart: { id: "part-9", catalogNumber: "DESIGN-0001" }
} as unknown as DesignDetailTabsInput["design"];

const input: DesignDetailTabsInput = {
  copy: keysAsCopy<DesignDetailTabsCopy>(["buildStates", "lifecycleBadgeLabels", "lifecycleStatusLabels"]),
  workspaceSlug: "bench",
  design,
  detail: loaded({ ...design, revisions } as unknown as NonNullable<DesignDetailTabsInput["detail"]["data"]>),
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
      matchers: [{ id: "m-1", attributeName: "Resistance", operator: "EQ", displayValue: "10 kΩ" }],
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
  test("the BOM, the revisions, the builds and the shortage", () => {
    assert.deepEqual(
      tabs().map(({ id, count }) => [id, count]),
      [["bom", 1], ["revisions", 2], ["builds", 1], ["shortage", undefined]]
    );
  });

  test("without the permission to read builds there is no tab for them", () => {
    assert.deepEqual(tabs({ canReadBuilds: false }).map(({ id }) => id), ["bom", "revisions", "shortage"]);
  });

  test("the revision is named in the BOM and in the shortage analysis, and both can change it", () => {
    for (const id of ["bom", "shortage"]) {
      const html = tabHtml(id);
      assert.match(html, /<option[^>]*>v1<\/option>/, id);
      assert.match(html, /<option value="rev-2" selected="">v2 · USB-C<\/option>/, id);
    }
  });

  test("BOM: the lines, and nothing that changes them", () => {
    const html = tabHtml("bom");
    for (const text of ["R1-R4", "Resistors", "Resistance = 10 kΩ", "7"]) {
      assert.ok(html.includes(text), text);
    }
    assert.doesNotMatch(html, /<button|<input/);
  });

  test("Revisions: the output part, the whole description, and which revision is chosen", () => {
    const html = tabHtml("revisions");
    assert.match(html, /DESIGN-0001/);
    assert.match(html, /0 to 30 V, 3 A/);
    assert.match(html, /addRevision/);
    assert.equal(html.match(/<button[^>]*aria-label="editRevision"/g)?.length, 2);
    assert.doesNotMatch(tabHtml("revisions", { canWrite: false }), /<button/);
    assert.match(html, /aria-selected="false"[^]*v1[^]*aria-selected="true"[^]*v2[^]*USB-C/);
  });

  test("Builds: the builds that are making the design", () => {
    assert.match(tabHtml("builds"), /Bench supply r1 ×5.*STARTED.*3/);
  });

  test("Shortage: the target quantity", () => {
    assert.match(tabHtml("shortage"), /value="12"/);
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
