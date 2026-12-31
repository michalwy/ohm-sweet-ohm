import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createElement, type ComponentProps } from "react";

import { keysAsCopy, renderDetailTab } from "./renderDetailTab";

import { BuildDetailPanel, getBuildDetailTabs, type BuildsCopy } from "@/app/builds-client";

const copy = keysAsCopy<BuildsCopy>(["states"]);
const content = { units: "the units", allocations: "the allocations" };

describe("getBuildDetailTabs", () => {
  const summary = (change: Partial<Parameters<typeof getBuildDetailTabs>[0]>) =>
    getBuildDetailTabs({ content, copy, isError: false, state: "STARTED", unitCount: 5, lineCount: 8, ...change }).map(
      (tab) => [tab.id, tab.count, renderDetailTab(tab.content).replace(/<[^>]*>/g, "")]
    );

  test("the units first, then the allocations", () => {
    assert.deepEqual(summary({}), [["units", 5, "the units"], ["allocations", 8, "the allocations"]]);
  });

  test("a build being allocated has no units, so no tab for them", () => {
    assert.deepEqual(summary({ state: "ALLOCATING", unitCount: 0 }), [["allocations", 8, "the allocations"]]);
  });

  test("a build that ended without units says so", () => {
    assert.deepEqual(summary({ state: "CANCELLED", unitCount: 0 })[0], ["units", 0, "noUnits"]);
  });

  test("while the build loads the tabs are there and say so; so they do when it cannot be read", () => {
    const waiting = { content: null, unitCount: undefined, lineCount: undefined };
    const both = (text: string) => [["units", undefined, text], ["allocations", undefined, text]];

    assert.deepEqual(summary(waiting), both("loadingDetails"));
    assert.deepEqual(summary({ ...waiting, isError: true }), both("requestFailed"));
  });

  test("a later read that fails does not take away what is shown", () => {
    assert.deepEqual(summary({ isError: true }), summary({}));
  });
});

describe("BuildDetailPanel", () => {
  type Props = ComponentProps<typeof BuildDetailPanel>;
  const unused = () => {};
  const part = { id: "part-1", catalogNumber: "NE555P", onHandAvailableQuantity: "9", incomingAvailableQuantity: "0" };
  const line = {
    id: "line-1",
    designators: "U1",
    designatorCount: 1,
    categoryName: "Timers",
    quantityPerDesignator: "1",
    requiredUnits: 2,
    matchSpec: null,
    matchCandidates: [part],
    partBalances: [],
    allocations: [{ part, sourceLocation: { id: "loc-1", name: "Drawer A", path: "Drawer A" }, quantity: 2 }],
    assignments: []
  };
  const assignment = { id: "a-1", unitIndex: 1, designator: "U1", quantity: 1, assembled: true, part };
  const unit = {
    unitIndex: 1,
    status: "complete",
    received: false,
    designators: [{ assignmentId: "a-1", lineItemId: "line-1", designator: "U1", part, sourceLocation: null, assembled: true }]
  };
  const allocating = {
    id: "build-1",
    designName: "Bench supply",
    revisionNumber: 2,
    revisionId: "rev-2",
    parameterValues: [],
    state: "ALLOCATING",
    targetQuantity: 2,
    outputPart: { id: "part-9", catalogNumber: "DESIGN-0001" },
    outputLocation: { id: "loc-2", name: "Shelf 3" },
    outputUnitCost: null,
    unitsFinished: 0,
    unitsReceived: 0,
    units: [],
    lines: [line],
    locations: [],
    allocationWarnings: [
      { lineItemId: "line-1", partId: "part-1", partCatalogNumber: "NE555P", requiredQuantity: 2, reason: "insufficient-available-stock" }
    ]
  } as unknown as NonNullable<Props["detail"]>;
  const started = {
    ...allocating,
    state: "STARTED",
    unitsFinished: 1,
    allocationWarnings: [],
    units: [unit],
    lines: [{ ...line, assignments: [assignment] }]
  } as unknown as NonNullable<Props["detail"]>;

  const render = (build: NonNullable<Props["detail"]>, detail: Props["detail"] = build) =>
    renderDetailTab(
      createElement(BuildDetailPanel, {
        build,
        detail,
        isDetailError: false,
        actionPending: false,
        canWrite: true,
        canWriteShoppingLists: true,
        copy,
        workspaceSlug: "bench",
        onSetBuildAllocations: unused,
        onAssemble: unused,
        onAssembleUnit: unused,
        onReassign: unused,
        onStart: unused,
        onCancel: unused,
        onReceiveUnits: unused,
        onCloseBuild: unused,
        onClosePanel: unused,
        onDelete: unused,
        onToast: unused
      })
    );
  /** What is over the tab, and what is in it. */
  const split = (html: string) => {
    const [above = "", inTab = ""] = html.split('role="tabpanel"');
    return { above, inTab };
  };

  test("the figures and the actions stand over the tab, whichever is open", () => {
    for (const build of [allocating, started]) {
      const { above, inTab } = split(render(build));
      for (const text of ["DESIGN-0001", "Shelf 3", "targetQuantity"]) {
        assert.ok(above.includes(text), `${build.state}: ${text}`);
        assert.ok(!inTab.includes(text), `${build.state}: ${text} in the tab`);
      }
    }
    assert.match(split(render(allocating)).above, /applyAllocation.*start/);
    assert.match(split(render(started)).above, /receiveUnits \(1\).*1 \/ 2 unitsComplete.*0 \/ 2 unitsReceived.*1 \/ 2 partsAssembled/);
  });

  test("the values that it is built with stand behind the revision (#828)", () => {
    assert.match(render({ ...allocating, parameterValues: ["L=2", "N=3"] }), />v2 · L=2, N=3</);
    assert.match(render(allocating), />v2</);
  });

  test("a build being allocated opens on its allocations, with the warning and the state of stock", () => {
    const { inTab } = split(render(allocating));
    for (const text of ["allocationWarningHeading", "Checking stock", "U1", "Timers"]) {
      assert.ok(inTab.includes(text), text);
    }
  });

  test("the lines are one list with its columns named once, whatever a line holds (#861)", () => {
    const spare = { ...part, id: "part-2", catalogNumber: "TLC555" };
    const allocation = line.allocations[0]!;
    const splitLine = {
      ...line,
      id: "line-2",
      designators: "U2",
      matchCandidates: [part, spare],
      allocations: [allocation, { part: spare, sourceLocation: null, quantity: 1 }]
    };
    const empty = { ...line, id: "line-3", designators: "U3", allocations: [] };
    const lines = [line, splitLine, empty] as unknown as (typeof allocating)["lines"];
    const { inTab } = split(render({ ...allocating, lines }));
    const count = (text: string) => inTab.split(text).length - 1;

    for (const heading of ["designators", "categoryAndSpec", "part", "sourceLocation", "quantity"]) {
      assert.equal(count(`>${heading}<`), 1, heading);
    }
    assert.equal(count(">addPartEntry<"), 3);
    assert.equal(count('aria-label="removeEntry"'), 3);
    assert.equal(count(">incoming</span>"), 2, "the state, and the location that is not there");
    assert.match(inTab, /U3.*unassigned/);
  });

  test("free height stays under a tab's content, not between its rows (#861)", () => {
    assert.match(render(allocating), /content-start[^"]*"[^>]*role="tabpanel"/);
  });

  test("a started one opens on its units", () => {
    const { inTab } = split(render(started));
    assert.match(inTab, /unit 1/);
    assert.doesNotMatch(inTab, /Timers<|allocationWarningHeading/);
  });
});
