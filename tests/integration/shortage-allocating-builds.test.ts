import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { prisma } from "./ownerPrisma";
import { bearer, createTestToken } from "./apiFixtures";
import { figures, setupBomWorkspace, toAcquire, type Analysis } from "./bomFixtures";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as shortageRoute } from "../../src/app/api/v1/design-revisions/[revisionId]/shortage/route";
import {
  assembleBuildUnit,
  cancelBuild,
  closeBuild,
  receiveBuildUnits,
  startBuild
} from "../../src/server/builds/builds";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";

/**
 * #749 (the owner, 2026-12-30): what a build still being allocated will produce counts as incoming
 * in the shortage analysis. Its parts are held for it (#420), so without its output a design that
 * needs it would be told to buy the same parts again.
 */

/** Top needs one Sub per unit, Sub one resistor; 10 resistors in stock unless told otherwise. */
async function setup(label: string, onHand = 10) {
  const fx = await setupBomWorkspace(label);
  const resistor = await fx.resistor("RES", 1000, onHand);
  const sub = await fx.design("Sub");
  await fx.line(sub.revisionId, 0, "R1", { pinnedPartId: resistor });
  const top = await fx.design("Top");
  await fx.line(top.revisionId, 0, "U1", { pinnedPartId: sub.outputPartId });
  return { ...fx, scope: { userId: fx.userId, workspaceId: fx.workspaceId }, resistor, sub, top };
}

function succeeded<T extends { ok: boolean }>(result: T): void {
  assert.ok(result.ok, JSON.stringify(result));
}

describe("a build still being allocated counts as incoming in the shortage analysis (#749)", () => {
  test("its parts are not to be bought again, before and after it starts; cancelled, the shortage is back", async () => {
    const fx = await setup("allocating-sub");
    const before = await fx.analyze(fx.top.revisionId, 10);
    assert.deepEqual(figures(before), [["U1", 0, 0, 10]]);
    assert.deepEqual(toAcquire(before), []);

    const { buildId, prefilled } = await fx.build(fx.sub.revisionId, 10);
    assert.deepEqual(prefilled, { R1: [["RES", "on hand", 10]] });
    const allocating = await fx.analyze(fx.top.revisionId, 10);
    assert.deepEqual(figures(allocating), [["U1", 0, 10, 0]]);
    assert.deepEqual(toAcquire(allocating), []);
    assert.equal(allocating.requiresIncoming, true, "it is never available, only on its way");

    succeeded(await startBuild({ ...fx.scope, buildId }));
    const started = await fx.analyze(fx.top.revisionId, 10);
    assert.deepEqual(figures(started), [["U1", 0, 10, 0]]);
    // Counted once: a target beyond the build is short of the rest.
    assert.deepEqual(figures(await fx.analyze(fx.top.revisionId, 15)), [["U1", 0, 10, 5]]);

    succeeded(await cancelBuild({ ...fx.scope, buildId }));
    assert.deepEqual(figures(await fx.analyze(fx.top.revisionId, 10)), [["U1", 0, 0, 10]]);
  });

  test("cancelled while being allocated, it leaves nothing incoming", async () => {
    const fx = await setup("allocating-cancel");
    const { buildId } = await fx.build(fx.sub.revisionId, 10);
    // Two more are needed than the build makes: only those are exploded into resistors.
    const partly = await fx.analyze(fx.top.revisionId, 12);
    assert.deepEqual(figures(partly), [["U1", 0, 10, 2]]);
    assert.deepEqual(toAcquire(partly), [["RES", 2]]);

    succeeded(await cancelBuild({ ...fx.scope, buildId }));
    const cancelled = await fx.analyze(fx.top.revisionId, 12);
    assert.deepEqual(figures(cancelled), [["U1", 0, 0, 12]]);
    assert.deepEqual(toAcquire(cancelled), [["RES", 2]]);
  });

  test("units already received are stock, the rest is incoming, and a closed build leaves nothing", async () => {
    const fx = await setup("allocating-receive");
    const { buildId } = await fx.build(fx.sub.revisionId, 10);
    succeeded(await startBuild({ ...fx.scope, buildId }));
    for (const unitIndex of [1, 2, 3]) {
      succeeded(await assembleBuildUnit({ ...fx.scope, buildId, unitIndex }));
    }
    assert.deepEqual(figures(await fx.analyze(fx.top.revisionId, 12)), [["U1", 0, 10, 2]]);

    succeeded(await receiveBuildUnits({ ...fx.scope, buildId }));
    assert.deepEqual(figures(await fx.analyze(fx.top.revisionId, 12)), [["U1", 3, 7, 2]]);

    succeeded(await closeBuild({ ...fx.scope, buildId }));
    assert.deepEqual(figures(await fx.analyze(fx.top.revisionId, 12)), [["U1", 3, 0, 9]]);
  });

  test("what other builds planned against incoming stock is taken off it", async () => {
    const fx = await setup("allocating-held");
    const first = await fx.build(fx.sub.revisionId, 6);
    succeeded(await startBuild({ ...fx.scope, buildId: first.buildId }));
    await fx.build(fx.sub.revisionId, 4);
    // A build of Top is pre-filled from the started build only; it holds 6 of the 10 on their way.
    const top = await fx.build(fx.top.revisionId, 8);
    assert.equal(top.prefilled.U1!.length, 1);
    assert.deepEqual(top.prefilled.U1![0]!.slice(1), ["incoming", 6]);

    assert.deepEqual(figures(await fx.analyze(fx.top.revisionId, 8, top.buildId)), [["U1", 0, 8, 0]]);
    assert.deepEqual(figures(await fx.analyze(fx.top.revisionId, 8)), [["U1", 0, 4, 4]]);
  });

  test("a build does not count its own output for itself, being allocated or started", async () => {
    const fx = await setupBomWorkspace("allocating-own");
    // A design that needs its own product: reported as a cycle, and never covered by itself.
    const loop = await fx.design("Loop");
    await fx.line(loop.revisionId, 0, "U1", { pinnedPartId: loop.outputPartId });
    await createInventoryEntry({
      workspaceId: fx.workspaceId,
      partId: loop.outputPartId,
      entryType: "RECEIPT",
      quantity: "5",
      toLocationId: fx.locationId
    });
    const { buildId } = await fx.build(loop.revisionId, 5);

    const own = await fx.analyze(loop.revisionId, 8, buildId);
    assert.deepEqual(figures(own), [["U1", 5, 0, 3]]);
    assert.equal(own.cycles.length, 1);
    // For anybody else its 5 are on their way, and the 5 it holds are not available.
    assert.deepEqual(figures(await fx.analyze(loop.revisionId, 8)), [["U1", 0, 5, 3]]);

    succeeded(await startBuild({ userId: fx.userId, workspaceId: fx.workspaceId, buildId }));
    assert.deepEqual(figures(await fx.analyze(loop.revisionId, 8, buildId)), [["U1", 5, 0, 3]]);
    assert.deepEqual(figures(await fx.analyze(loop.revisionId, 8)), [["U1", 0, 5, 3]]);
  });

  test("the REST API and MCP answer the same figures", async () => {
    const fx = await setup("allocating-api");
    await fx.build(fx.sub.revisionId, 10);
    const { value: token } = await createTestToken(fx.userId, fx.workspaceId, { access: "read-write" });
    const revisionId = fx.top.revisionId;

    const rest = await shortageRoute(
      new Request(`http://localhost/api/v1/design-revisions/${revisionId}/shortage?targetQuantity=12`, {
        headers: bearer(token)
      }),
      { params: Promise.resolve({ revisionId }) }
    );
    assert.equal(rest.status, 200, await rest.clone().text());

    const client = new Client({ name: "oso-integration-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
        requestInit: { headers: bearer(token) },
        fetch: async (input, init) => mcpPost(new Request(input, init))
      })
    );
    const mcp = await client.callTool({ name: "analyze_shortage", arguments: { revisionId, targetQuantity: 12 } });
    assert.ok(!mcp.isError, JSON.stringify(mcp));
    await client.close();

    for (const analysis of [(await rest.json()) as Analysis, mcp.structuredContent as unknown as Analysis]) {
      assert.deepEqual(figures(analysis), [["U1", 0, 10, 2]]);
      assert.deepEqual(toAcquire(analysis), [["RES", 2]]);
    }
  });

  test("the figures agree with what the part itself says is in production", async () => {
    const fx = await setup("allocating-production");
    const { buildId } = await fx.build(fx.sub.revisionId, 10);
    succeeded(await startBuild({ ...fx.scope, buildId }));
    succeeded(await assembleBuildUnit({ ...fx.scope, buildId, unitIndex: 1 }));
    succeeded(await receiveBuildUnits({ ...fx.scope, buildId }));

    const part = await prisma.part.findUniqueOrThrow({
      where: { id: fx.sub.outputPartId },
      select: { inProductionQty: true }
    });
    const [line] = (await fx.analyze(fx.top.revisionId, 100)).lines;
    assert.equal(line!.incomingQty, part.inProductionQty.toNumber());
  });
});

/**
 * #749, second decision (the owner, 2026-12-30): what a build counted on is itself short of shows in
 * the analysis of the design that needs its output, because it cannot start without it.
 */
describe("what a build being allocated is itself short of is to be acquired too (#749)", () => {
  test("with 4 of its 10 resistors in stock, the other 6, as its own analysis says", async () => {
    const fx = await setup("short-sub", 4);
    const { buildId, prefilled } = await fx.build(fx.sub.revisionId, 10);
    assert.deepEqual(prefilled, { R1: [["RES", "on hand", 4]] });

    const top = await fx.analyze(fx.top.revisionId, 10);
    assert.deepEqual(figures(top), [["U1", 0, 10, 0]]);
    assert.deepEqual(toAcquire(top), [["RES", 6]]);
    assert.deepEqual(toAcquire(await fx.analyze(fx.sub.revisionId, 10, buildId)), [["RES", 6]]);

    // Needing only some of its units changes nothing: it starts with all its parts or not at all.
    assert.deepEqual(toAcquire(await fx.analyze(fx.top.revisionId, 2)), [["RES", 6]]);
    // Two more units than it makes need their resistors on top.
    assert.deepEqual(toAcquire(await fx.analyze(fx.top.revisionId, 12)), [["RES", 8]]);

    // For a build of Top itself the same.
    const ofTop = await fx.build(fx.top.revisionId, 10);
    assert.deepEqual(toAcquire(await fx.analyze(fx.top.revisionId, 10, ofTop.buildId)), [["RES", 6]]);
  });

  test("free stock that is not allocated to it yet covers it, once", async () => {
    const fx = await setup("short-free", 4);
    await fx.build(fx.sub.revisionId, 10);
    await createInventoryEntry({
      workspaceId: fx.workspaceId,
      partId: fx.resistor,
      entryType: "RECEIPT",
      quantity: "6",
      toLocationId: fx.locationId
    });
    assert.deepEqual(toAcquire(await fx.analyze(fx.top.revisionId, 10)), []);

    // A resistor on Top itself takes from the same 6 first.
    await fx.line(fx.top.revisionId, 1, "R1", { pinnedPartId: fx.resistor });
    const shared = await fx.analyze(fx.top.revisionId, 5);
    assert.deepEqual(figures(shared), [
      ["U1", 0, 5, 0],
      ["R1", 5, 0, 0]
    ]);
    assert.deepEqual(toAcquire(shared), [["RES", 5]]);
  });

  test("a build is counted on only when stock, incoming stock and builds with all their parts do not do", async () => {
    const fx = await setup("short-last", 4);
    // The oldest build misses everything; then one has all its parts, and one is started.
    const short = await fx.build(fx.sub.revisionId, 10);
    await prisma.buildLineAllocation.deleteMany({ where: { buildLineItem: { buildId: short.buildId } } });
    await prisma.part.update({ where: { id: fx.resistor }, data: { allocatedQty: 0 } });
    const started = await fx.build(fx.sub.revisionId, 2);
    succeeded(await startBuild({ ...fx.scope, buildId: started.buildId }));
    await fx.build(fx.sub.revisionId, 2);

    const covered = await fx.analyze(fx.top.revisionId, 4);
    assert.deepEqual(figures(covered), [["U1", 0, 4, 0]]);
    assert.deepEqual(toAcquire(covered), []);

    const beyond = await fx.analyze(fx.top.revisionId, 5);
    assert.deepEqual(figures(beyond), [["U1", 0, 5, 0]]);
    assert.deepEqual(toAcquire(beyond), [["RES", 10]]);
  });

  test("two builds that hold the same stock are short of it once", async () => {
    const fx = await setup("short-shared");
    await fx.build(fx.sub.revisionId, 10);
    const second = await fx.build(fx.sub.revisionId, 10);
    assert.deepEqual(second.prefilled, { R1: [] });
    // Over-allocation is allowed: the second build plans on the same 10 resistors.
    const line = await prisma.buildLineItem.findFirstOrThrow({
      where: { buildId: second.buildId },
      select: { id: true }
    });
    await prisma.buildLineAllocation.create({
      data: {
        workspaceId: fx.workspaceId,
        buildLineItemId: line.id,
        partId: fx.resistor,
        sourceLocationId: fx.locationId,
        quantity: 10
      }
    });
    await prisma.part.update({ where: { id: fx.resistor }, data: { allocatedQty: 20 } });

    const both = await fx.analyze(fx.top.revisionId, 20);
    assert.deepEqual(figures(both), [["U1", 0, 20, 0]]);
    assert.deepEqual(toAcquire(both), [["RES", 10]]);
  });

  test("across two levels: a build counts on the build of its own sub-assembly", async () => {
    const fx = await setup("short-levels", 4);
    const device = await fx.design("Device");
    await fx.line(device.revisionId, 0, "U9", { pinnedPartId: fx.top.outputPartId });
    // Top is being allocated without its Subs, whose build is made after it and misses 6 resistors.
    const top = await fx.build(fx.top.revisionId, 10);
    assert.deepEqual(top.prefilled, { U1: [] });
    assert.deepEqual(toAcquire(await fx.analyze(device.revisionId, 10)), [["RES", 6]]);
    await fx.build(fx.sub.revisionId, 10);

    const analysis = await fx.analyze(device.revisionId, 10);
    assert.deepEqual(figures(analysis), [["U9", 0, 10, 0]]);
    assert.deepEqual(toAcquire(analysis), [["RES", 6]]);
    assert.deepEqual(analysis.cycles, []);
  });
});
