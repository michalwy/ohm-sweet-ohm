import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { figures, setupBomWorkspace as setup, toAcquire } from "./bomFixtures";
import { startBuild } from "../../src/server/builds/builds";

/**
 * #735: a BOM line several parts fit leaves the part another line needs to that line, in the
 * shortage analysis and in the pre-fill of a new build alike. Parts are taken in catalog-number
 * order, so without that the flexible line, coming first, would use up A-100.
 */

describe("a flexible BOM line leaves the stock another line needs (#735)", () => {
  test("a line two parts fit and a line pinned to the first of them are both covered", async () => {
    const fx = await setup("flexible-pinned");
    const a = await fx.resistor("A-100", 1000, 5);
    await fx.resistor("B-200", 1000, 5);
    const { revisionId } = await fx.design("Board");
    await fx.line(revisionId, 0, "R1", {});
    await fx.line(revisionId, 1, "R2", { pinnedPartId: a });

    const analysis = await fx.analyze(revisionId, 5);
    assert.deepEqual(figures(analysis), [
      ["R1", 5, 0, 0],
      ["R2", 5, 0, 0]
    ]);
    assert.deepEqual(toAcquire(analysis), []);
    assert.equal(analysis.requiresIncoming, false);

    const { buildId, prefilled } = await fx.build(revisionId, 5);
    assert.deepEqual(prefilled, {
      R1: [["B-200", "on hand", 5]],
      R2: [["A-100", "on hand", 5]]
    });
    const started = await startBuild({ userId: fx.userId, workspaceId: fx.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
  });

  test("two unpinned lines whose parts overlap get the one assignment that covers both", async () => {
    const fx = await setup("flexible-overlap");
    await fx.resistor("A-100", 2000, 5);
    await fx.resistor("B-200", 3000, 5);
    await fx.resistor("C-300", 1000, 0);
    const { revisionId } = await fx.design("Board");
    // R1 fits A-100 and B-200, R2 fits A-100 and C-300, of which there is none.
    await fx.line(revisionId, 0, "R1", { operator: "GTE", ohms: 2000 });
    await fx.line(revisionId, 1, "R2", { operator: "LTE", ohms: 2000 });

    const analysis = await fx.analyze(revisionId, 5);
    assert.deepEqual(
      analysis.lines.map((line) => line.matchCount),
      [2, 2]
    );
    assert.deepEqual(figures(analysis), [
      ["R1", 5, 0, 0],
      ["R2", 5, 0, 0]
    ]);
    assert.deepEqual(toAcquire(analysis), []);
    assert.deepEqual((await fx.build(revisionId, 5)).prefilled, {
      R1: [["B-200", "on hand", 5]],
      R2: [["A-100", "on hand", 5]]
    });
  });

  test("a real shortage stays: the earlier line is covered, only what is missing is to be acquired", async () => {
    const fx = await setup("flexible-short");
    const a = await fx.resistor("A-100", 1000, 5);
    await fx.resistor("B-200", 1000, 2);
    const { revisionId } = await fx.design("Board");
    await fx.line(revisionId, 0, "R1", {});
    await fx.line(revisionId, 1, "R2", { pinnedPartId: a });

    const analysis = await fx.analyze(revisionId, 5);
    assert.deepEqual(figures(analysis), [
      ["R1", 5, 0, 0],
      ["R2", 2, 0, 3]
    ]);
    assert.deepEqual(toAcquire(analysis), [["A-100", 3]]);
    assert.deepEqual((await fx.build(revisionId, 5)).prefilled, {
      R1: [
        ["A-100", "on hand", 3],
        ["B-200", "on hand", 2]
      ],
      R2: [["A-100", "on hand", 2]]
    });
  });

  test("the line that can wait for incoming stock waits, whichever of its parts is on order", async () => {
    const fx = await setup("flexible-incoming");
    const a = await fx.resistor("A-100", 1000, 5);
    await fx.resistor("B-200", 1000, 0, 5);
    const { revisionId } = await fx.design("Board");
    await fx.line(revisionId, 0, "R1", {});
    await fx.line(revisionId, 1, "R2", { pinnedPartId: a });

    const analysis = await fx.analyze(revisionId, 5);
    assert.deepEqual(figures(analysis), [
      ["R1", 0, 5, 0],
      ["R2", 5, 0, 0]
    ]);
    assert.deepEqual(toAcquire(analysis), []);
    assert.equal(analysis.requiresIncoming, true);
    assert.deepEqual((await fx.build(revisionId, 5)).prefilled, {
      R1: [["B-200", "incoming", 5]],
      R2: [["A-100", "on hand", 5]]
    });
  });

  test("a sub-assembly that has to be built shares the stock with the design's own lines the same way", async () => {
    const fx = await setup("flexible-sub");
    const a = await fx.resistor("A-100", 1000, 5);
    await fx.resistor("B-200", 1000, 5);
    const sub = await fx.design("Module");
    await fx.line(sub.revisionId, 0, "R9", { pinnedPartId: a });
    const board = await fx.design("Board");
    await fx.line(board.revisionId, 0, "R1", {});
    await fx.line(board.revisionId, 1, "U1", { pinnedPartId: sub.outputPartId });

    // The module is not in stock and its R9 needs A-100, so R1, served before it, takes B-200.
    const analysis = await fx.analyze(board.revisionId, 5);
    assert.deepEqual(figures(analysis), [
      ["R1", 5, 0, 0],
      ["U1", 0, 0, 5]
    ]);
    assert.deepEqual(toAcquire(analysis), []);
  });
});

describe("a substitute is offered only for the quantity it fits (#750)", () => {
  test("quantities with the same substitutes are added up, also across sub-assemblies; others are listed apart", async () => {
    const fx = await setup("substitutes-split");
    const a = await fx.resistor("A-100", 1000, 0);
    const b = await fx.resistor("B-200", 1000, 0);
    const sub = await fx.design("Module");
    await fx.line(sub.revisionId, 0, "R8", {});
    await fx.line(sub.revisionId, 1, "R9", { pinnedPartId: a });
    const board = await fx.design("Board");
    await fx.line(board.revisionId, 0, "R1", {});
    await fx.line(board.revisionId, 1, "R2", { pinnedPartId: a });
    await fx.line(board.revisionId, 2, "U1", { pinnedPartId: sub.outputPartId });

    const items = (await fx.analyze(board.revisionId, 5)).procurement;
    assert.deepEqual(
      items.map((item) => [item.partId, item.shortageQty, item.candidates.map((candidate) => candidate.partId)]),
      [
        [a, 10, [a]],
        [a, 10, [a, b]]
      ]
    );

    // An item keeps its id while its substitutes stay the same, whatever the quantity.
    assert.deepEqual(
      (await fx.analyze(board.revisionId, 7)).procurement.map((item) => item.id),
      items.map((item) => item.id)
    );
  });
});
