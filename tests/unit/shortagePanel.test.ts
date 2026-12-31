import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement } from "react";

import { renderDetailTab } from "./renderDetailTab";

import { DEFAULT_SHORTAGE_COPY, describeShortageLine, getShortageTone, ShortageResults } from "@/app/shortage-panel";
import type { LineShortage } from "@/server/designs/shortageAnalysis";

const matcher = {
  attributeId: "a-1",
  attributeName: "Resistance",
  type: "QUANTITY" as const,
  operator: "GTE" as const,
  displayValue: "10 kΩ",
  numberValue: null,
  booleanValue: null,
  choiceOptionId: null
};

const covered: LineShortage = {
  lineItemId: "line-1",
  designators: "R1",
  categoryName: "Resistors",
  requiredQty: 4,
  availableQty: 4,
  incomingQty: 0,
  gapQty: 0,
  gapAfterIncomingQty: 0,
  matchCount: 2,
  sourcingDesignName: null,
  sourcingDesignId: null,
  sourcingLatestRevisionId: null,
  sourcingParameterValues: [],
  pinnedPartId: null,
  pinnedPartCatalogNumber: null,
  pinnedPartArchived: false,
  categoryId: "c-1",
  matchers: [matcher],
  heldByOtherBuilds: []
};
const waiting: LineShortage = { ...covered, lineItemId: "line-2", availableQty: 1, incomingQty: 3, gapQty: 3 };
const short: LineShortage = { ...waiting, lineItemId: "line-3", incomingQty: 1, gapAfterIncomingQty: 2 };

const render = (lines: LineShortage[]) =>
  renderDetailTab(
    createElement(ShortageResults, {
      data: { lines, procurement: [], cycles: [], requiresIncoming: false },
      copy: DEFAULT_SHORTAGE_COPY,
      workspaceSlug: "bench",
      canWriteShoppingLists: false,
      onToast: () => {},
      onCreateSubBuild: () => {}
    })
  );

describe("the lines of a shortage analysis (#863)", () => {
  test("a line says what it asks for: its pinned part, or its category and conditions", () => {
    assert.equal(describeShortageLine(covered), "Resistors · Resistance ≥ 10 kΩ");
    assert.equal(describeShortageLine({ ...covered, pinnedPartCatalogNumber: "NE555P" }), "NE555P");
    assert.equal(describeShortageLine({ ...covered, categoryName: null, matchers: [] }), "");
    assert.match(render([covered]), /Resistors · Resistance ≥ 10 kΩ/);
  });

  test("short after delivery, waiting for incoming stock and covered are three tones", () => {
    assert.deepEqual([short, waiting, covered].map(getShortageTone), ["short", "waiting", "covered"]);
    assert.equal(getShortageTone({ ...covered, matchCount: 0 }), "short");
  });

  test("only a line that is short is marked, by its tone, and the lines short now are counted", () => {
    const mark = (tone: string) => new RegExp(`shadow-\\[inset_3px_0_0_var\\(--color-${tone}\\)\\]`);
    assert.match(render([short]), mark("error"));
    assert.match(render([waiting]), mark("warning"));
    assert.doesNotMatch(render([waiting]), mark("error"));
    assert.doesNotMatch(render([covered]), /shadow-\[inset/);
    assert.match(render([short, waiting, covered]), /2 of 3 short now/);
  });

  test("a sub-assembly that is short is named with its values and can be built; a line nothing fits is flagged", () => {
    const viaCord = {
      ...short,
      sourcingDesignName: "Cord",
      sourcingDesignId: "d-1",
      sourcingLatestRevisionId: "rev-1",
      sourcingParameterValues: ["L=2"]
    };
    assert.match(render([viaCord]), /via Cord L=2<[^]*>Create build</);
    assert.match(render([{ ...short, matchCount: 0 }]), />No matching part</);
    assert.match(render([{ ...short, matchCount: 0, pinnedPartArchived: true }]), />Pinned part is archived</);
  });
});
