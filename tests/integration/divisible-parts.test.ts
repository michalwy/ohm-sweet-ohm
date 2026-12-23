import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as createPartRoute } from "../../src/app/api/v1/parts/route";
import { PATCH as updatePartRoute } from "../../src/app/api/v1/parts/[id]/route";
import {
  GET as listBomLinesRoute,
  POST as createBomLineRoute
} from "../../src/app/api/v1/design-revisions/[revisionId]/bom-lines/route";
import { PUT as updateBomLineRoute } from "../../src/app/api/v1/bom-lines/[lineItemId]/route";
import { POST as createEntryRoute } from "../../src/app/api/v1/inventory/entries/route";
import { prisma } from "./ownerPrisma";
import { createDesign } from "../../src/server/designs/designs";
import { analyzeShortage } from "../../src/server/designs/shortageAnalysis";
import { createPartCategory } from "../../src/server/parts/categories";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { createStorageLocation } from "../../src/server/inventory/locationMutations";
import {
  assembleBuildUnit,
  cancelBuild,
  createBuild,
  getBuildDetail,
  setBuildLineAllocations,
  startBuild
} from "../../src/server/builds/builds";
import { ensureDefaultUnitsForWorkspace } from "../../src/server/units/defaultUnits";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * Divisible parts (#418, the owner's decision Q12): a part takes fractional quantities in stock,
 * BOMs and builds only when it is divisible. The setting defaults from the unit (metres yes,
 * pieces no) and can be changed per part. Every quantity derived from a fractional BOM line —
 * allocation, reservation, consumption, shortage — is exact.
 */

const base = "http://localhost/api/v1";

type Part = { id: string; catalogNumber: string; divisible: boolean; currentStock: string };
type BomLine = { id: string; quantity: number; quantityPerDesignator: string };
type ErrorBody = { error: { code: string } };

function jsonRequest(url: string, token: string, method: string, body?: unknown) {
  return new Request(url, {
    method,
    headers: { ...bearer(token), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);
  const units = await prisma.unit.findMany({
    where: { workspaceId: workspace.id, symbol: { in: ["m", "pcs"] } },
    select: { id: true, symbol: true }
  });
  const metreUnitId = units.find((unit) => unit.symbol === "m")!.id;
  const pieceUnitId = units.find((unit) => unit.symbol === "pcs")!.id;
  const location = await createStorageLocation({
    workspaceId: workspace.id,
    parentId: null,
    name: `Reel shelf ${uniqueSuffix()}`,
    isAssignable: true
  });
  const outputLocation = await createStorageLocation({
    workspaceId: workspace.id,
    parentId: null,
    name: `Finished ${uniqueSuffix()}`,
    isAssignable: true
  });
  const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });

  async function createPart(body: Record<string, unknown>) {
    const response = await createPartRoute(
      jsonRequest(`${base}/parts`, token, "POST", { manufacturerName: "Acme", ...body })
    );
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()) as Part;
  }

  async function updatePart(id: string, body: Record<string, unknown>) {
    return updatePartRoute(jsonRequest(`${base}/parts/${id}`, token, "PATCH", body), {
      params: Promise.resolve({ id })
    });
  }

  async function createDesignRevision() {
    const design = await createDesign({
      userId: owner.id,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      name: `Harness ${uniqueSuffix()}`,
      catalogNumber: `HARNESS-${uniqueSuffix()}`,
      unitId: pieceUnitId
    });
    assert.ok(design.ok, JSON.stringify(design));
    const revision = await prisma.designRevision.findFirstOrThrow({
      where: { workspaceId: workspace.id, designId: design.id },
      select: { id: true }
    });
    return revision.id;
  }

  async function addBomLine(revisionId: string, body: Record<string, unknown>) {
    return createBomLineRoute(
      jsonRequest(`${base}/design-revisions/${revisionId}/bom-lines`, token, "POST", body),
      { params: Promise.resolve({ revisionId }) }
    );
  }

  async function listBomLines(revisionId: string) {
    return listBomLinesRoute(
      new Request(`${base}/design-revisions/${revisionId}/bom-lines`, { headers: bearer(token) }),
      { params: Promise.resolve({ revisionId }) }
    );
  }

  async function postEntry(body: Record<string, unknown>) {
    return createEntryRoute(jsonRequest(`${base}/inventory/entries`, token, "POST", body));
  }

  async function partState(partId: string) {
    const part = await prisma.part.findUniqueOrThrow({
      where: { id: partId },
      select: { currentStock: true, allocatedQty: true, reservedQty: true, divisible: true }
    });
    return {
      currentStock: part.currentStock.toString(),
      allocatedQty: part.allocatedQty.toString(),
      reservedQty: part.reservedQty.toString(),
      divisible: part.divisible
    };
  }

  return {
    workspaceId: workspace.id,
    userId: owner.id,
    token,
    metreUnitId,
    pieceUnitId,
    locationId: location.id,
    outputLocationId: outputLocation.id,
    createPart,
    updatePart,
    createDesignRevision,
    addBomLine,
    listBomLines,
    postEntry,
    partState
  };
}

describe("divisible parts (#418)", () => {
  test("a new part's divisible setting defaults from its unit and can be set explicitly", async () => {
    const fx = await setup("div-default");
    const wire = await fx.createPart({ catalogNumber: `WIRE-${uniqueSuffix()}`, unitId: fx.metreUnitId });
    const resistor = await fx.createPart({ catalogNumber: `RES-${uniqueSuffix()}`, unitId: fx.pieceUnitId });
    const pieceButDivisible = await fx.createPart({
      catalogNumber: `TAPE-${uniqueSuffix()}`,
      unitId: fx.pieceUnitId,
      divisible: true
    });

    assert.equal(wire.divisible, true, "metres are divisible by default");
    assert.equal(resistor.divisible, false, "pieces are not divisible by default");
    assert.equal(pieceButDivisible.divisible, true, "the default can be overridden per part");
  });

  test("0.5 m of wire per BOM line, for a build of 4, allocates, reserves and consumes exactly 2 m", async () => {
    const fx = await setup("div-build");
    const wire = await fx.createPart({ catalogNumber: `WIRE-${uniqueSuffix()}`, unitId: fx.metreUnitId });
    await createInventoryEntry({
      workspaceId: fx.workspaceId,
      partId: wire.id,
      entryType: "RECEIPT",
      quantity: "5",
      toLocationId: fx.locationId
    });

    const revisionId = await fx.createDesignRevision();
    const lineResponse = await fx.addBomLine(revisionId, {
      designators: "W1",
      pinnedPartId: wire.id,
      quantityPerDesignator: "0.5"
    });
    assert.equal(lineResponse.status, 200, await lineResponse.clone().text());
    const line = (await lineResponse.json()) as BomLine;
    assert.equal(line.quantity, 1);
    assert.equal(line.quantityPerDesignator, "0.5");

    // Shortage before building: 12 units need 6 m, 5 m are on hand, 1 m is short.
    const shortage = await analyzeShortage({
      userId: fx.userId,
      workspaceId: fx.workspaceId,
      revisionId,
      targetQuantity: 12
    });
    assert.equal(shortage.lines[0]?.requiredQty, 6);
    assert.equal(shortage.lines[0]?.availableQty, 5);
    assert.equal(shortage.lines[0]?.gapAfterIncomingQty, 1);
    assert.equal(shortage.procurement[0]?.shortageQty, 1);

    const build = await createBuild({
      userId: fx.userId,
      workspaceId: fx.workspaceId,
      designRevisionId: revisionId,
      targetQuantity: 4,
      outputLocationId: fx.outputLocationId
    });
    assert.ok(build.ok, JSON.stringify(build));
    const buildId = build.data.id;

    // The pre-fill allocates 4 designator rows × 0.5 m = 2 m.
    const detail = await getBuildDetail({ userId: fx.userId, workspaceId: fx.workspaceId, buildId });
    assert.ok(detail);
    const buildLine = detail.lines[0]!;
    assert.equal(buildLine.quantityPerDesignator, "0.5");
    assert.equal(buildLine.requiredUnits, 2);
    assert.deepEqual(
      buildLine.allocations.map((allocation) => allocation.quantity),
      [2]
    );
    assert.equal((await fx.partState(wire.id)).allocatedQty, "2");

    // An allocation that is not a whole number of rows (0.75 m = 1.5 rows) is refused.
    const partial = await setBuildLineAllocations({
      userId: fx.userId,
      workspaceId: fx.workspaceId,
      buildLineItemId: buildLine.id,
      entries: [{ partId: wire.id, sourceLocationId: fx.locationId, quantity: 0.75 }]
    });
    assert.deepEqual(partial, { ok: false, error: "invalid-allocation-quantity" });

    const started = await startBuild({ userId: fx.userId, workspaceId: fx.workspaceId, buildId });
    assert.ok(started.ok, JSON.stringify(started));
    assert.deepEqual(await fx.partState(wire.id), {
      currentStock: "5",
      allocatedQty: "0",
      reservedQty: "2",
      divisible: true
    });
    const rows = await prisma.buildDesignatorAssignment.findMany({
      where: { buildLineItem: { buildId } },
      select: { quantity: true }
    });
    assert.deepEqual(
      rows.map((row) => row.quantity.toString()),
      ["0.5", "0.5", "0.5", "0.5"]
    );

    for (const unitIndex of [1, 2, 3, 4]) {
      const assembled = await assembleBuildUnit({
        userId: fx.userId,
        workspaceId: fx.workspaceId,
        buildId,
        unitIndex
      });
      assert.ok(assembled.ok, JSON.stringify(assembled));
    }

    assert.deepEqual(await fx.partState(wire.id), {
      currentStock: "3",
      allocatedQty: "0",
      reservedQty: "0",
      divisible: true
    });
    const issues = await prisma.inventoryEntry.findMany({
      where: { partId: wire.id, entryType: "ISSUE" },
      select: { quantity: true }
    });
    assert.equal(
      issues.reduce((sum, issue) => sum + issue.quantity.toNumber(), 0),
      2,
      "the build issued exactly 2 m"
    );
    const balance = await prisma.partLocationStock.findFirstOrThrow({
      where: { partId: wire.id, locationId: fx.locationId },
      select: { quantity: true }
    });
    assert.equal(balance.quantity.toString(), "3");
  });

  test("a part that is not divisible refuses 0.5 in a BOM line and in a movement", async () => {
    const fx = await setup("div-refuse");
    const resistor = await fx.createPart({ catalogNumber: `RES-${uniqueSuffix()}`, unitId: fx.pieceUnitId });
    const revisionId = await fx.createDesignRevision();

    const bom = await fx.addBomLine(revisionId, {
      designators: "R1",
      pinnedPartId: resistor.id,
      quantityPerDesignator: "0.5"
    });
    assert.equal(bom.status, 409);
    assert.equal(((await bom.json()) as ErrorBody).error.code, "fractional-quantity-not-allowed");

    const movement = await fx.postEntry({
      partId: resistor.id,
      entryType: "RECEIPT",
      quantity: "0.5",
      toLocationId: fx.locationId
    });
    assert.equal(movement.status, 409);
    assert.equal(((await movement.json()) as ErrorBody).error.code, "fractional-quantity-not-allowed");

    const invalid = await fx.addBomLine(revisionId, {
      designators: "R1",
      pinnedPartId: resistor.id,
      quantityPerDesignator: "0"
    });
    assert.equal(invalid.status, 400);
    assert.equal(((await invalid.json()) as ErrorBody).error.code, "invalid-quantity-per-designator");

    assert.equal(await prisma.bomLineItem.count({ where: { revisionId } }), 0);
    assert.equal((await fx.partState(resistor.id)).currentStock, "0");
  });

  test("a piece part set divisible accepts 0.5, and cannot be set back while it holds a fraction", async () => {
    const fx = await setup("div-switch");
    const tape = await fx.createPart({ catalogNumber: `TAPE-${uniqueSuffix()}`, unitId: fx.pieceUnitId });
    assert.equal(tape.divisible, false);

    const switched = await fx.updatePart(tape.id, { divisible: true });
    assert.equal(switched.status, 200, await switched.clone().text());
    assert.equal(((await switched.json()) as Part).divisible, true);

    const movement = await fx.postEntry({
      partId: tape.id,
      entryType: "RECEIPT",
      quantity: "0.5",
      toLocationId: fx.locationId
    });
    assert.equal(movement.status, 200, await movement.clone().text());
    assert.equal((await fx.partState(tape.id)).currentStock, "0.5");

    const revisionId = await fx.createDesignRevision();
    const bom = await fx.addBomLine(revisionId, {
      designators: "T1",
      pinnedPartId: tape.id,
      quantityPerDesignator: "0.5"
    });
    assert.equal(bom.status, 200, await bom.clone().text());
    const bomLine = (await bom.json()) as BomLine & { id: string };
    assert.equal(bomLine.quantityPerDesignator, "0.5");

    const refused = await fx.updatePart(tape.id, { divisible: false });
    assert.equal(refused.status, 409);
    assert.equal(((await refused.json()) as ErrorBody).error.code, "part-has-fractional-stock");
    assert.equal((await fx.partState(tape.id)).divisible, true);

    // Back to a whole quantity, the BOM line pinned to it with 0.5 per designator still holds it
    // divisible (#504) until the line takes a whole amount.
    await createInventoryEntry({
      workspaceId: fx.workspaceId,
      partId: tape.id,
      entryType: "RECEIPT",
      quantity: "0.5",
      toLocationId: fx.locationId
    });
    const pinned = await fx.updatePart(tape.id, { divisible: false });
    assert.equal(pinned.status, 409);
    assert.equal(((await pinned.json()) as ErrorBody).error.code, "part-pinned-by-fractional-bom-line");
    assert.equal((await fx.partState(tape.id)).divisible, true);

    const whole = await updateBomLineRoute(
      jsonRequest(`${base}/bom-lines/${bomLine.id}`, fx.token, "PUT", {
        designators: "T1",
        pinnedPartId: tape.id,
        quantityPerDesignator: "1"
      }),
      { params: Promise.resolve({ lineItemId: bomLine.id }) }
    );
    assert.equal(whole.status, 200, await whole.clone().text());

    const allowed = await fx.updatePart(tape.id, { divisible: false });
    assert.equal(allowed.status, 200, await allowed.clone().text());
    assert.equal((await fx.partState(tape.id)).divisible, false);
  });

  test("a fractional BOM line matches only divisible parts", async () => {
    const fx = await setup("div-match");
    const category = await createPartCategory({
      workspaceId: fx.workspaceId,
      parentId: null,
      name: `Wire ${uniqueSuffix()}`,
      isAssignable: true
    });
    await fx.createPart({
      catalogNumber: `WIRE-${uniqueSuffix()}`,
      unitId: fx.metreUnitId,
      primaryCategoryId: category.id
    });
    await fx.createPart({
      catalogNumber: `CUT-${uniqueSuffix()}`,
      unitId: fx.pieceUnitId,
      primaryCategoryId: category.id
    });
    const revisionId = await fx.createDesignRevision();

    const fractional = await fx.addBomLine(revisionId, {
      designators: "W1",
      categoryId: category.id,
      quantityPerDesignator: "0.25"
    });
    assert.equal(fractional.status, 200, await fractional.clone().text());
    const whole = await fx.addBomLine(revisionId, { designators: "W2", categoryId: category.id });
    assert.equal(whole.status, 200, await whole.clone().text());

    const lines = (await (await fx.listBomLines(revisionId)).json()) as {
      items: Array<BomLine & { matchCount: number }>;
    };
    const byQuantity = new Map(lines.items.map((item) => [item.quantityPerDesignator, item.matchCount]));
    assert.equal(byQuantity.get("0.25"), 1, "only the divisible wire matches the fractional line");
    assert.equal(byQuantity.get("1"), 2, "both parts match a whole line");
  });

  test("a part an unfinished build takes in fractions stays divisible, whatever the total (#598)", async () => {
    const fx = await setup("div-build-total");
    const category = await createPartCategory({
      workspaceId: fx.workspaceId,
      parentId: null,
      name: `Wire ${uniqueSuffix()}`,
      isAssignable: true
    });
    const createWire = async (name: string) => {
      const wire = await fx.createPart({
        catalogNumber: `${name}-${uniqueSuffix()}`,
        unitId: fx.metreUnitId,
        primaryCategoryId: category.id
      });
      await createInventoryEntry({
        workspaceId: fx.workspaceId,
        partId: wire.id,
        entryType: "RECEIPT",
        quantity: "10",
        toLocationId: fx.locationId
      });
      return wire;
    };
    const [red, blue] = [await createWire("RED"), await createWire("BLUE")];
    const revisionId = await fx.createDesignRevision();
    const bom = await fx.addBomLine(revisionId, {
      designators: "W1, W2",
      categoryId: category.id,
      quantityPerDesignator: "0.5"
    });
    assert.equal(bom.status, 200, await bom.clone().text());

    // A build whose two designators of 0.5 m are allocated as 1 m of the red wire.
    const actor = { userId: fx.userId, workspaceId: fx.workspaceId };
    const allocate = async (buildLineItemId: string, partId: string) => {
      const saved = await setBuildLineAllocations({
        ...actor,
        buildLineItemId,
        entries: [{ partId, sourceLocationId: fx.locationId, quantity: 1 }]
      });
      assert.ok(saved.ok, JSON.stringify(saved));
    };
    const buildOfRed = async () => {
      const build = await createBuild({
        ...actor,
        designRevisionId: revisionId,
        targetQuantity: 1,
        outputLocationId: fx.outputLocationId
      });
      assert.ok(build.ok, JSON.stringify(build));
      const line = await prisma.buildLineItem.findFirstOrThrow({
        where: { buildId: build.data.id },
        select: { id: true }
      });
      await allocate(line.id, red.id);
      return { buildId: build.data.id, lineId: line.id };
    };
    const assertRefused = async (context: string) => {
      const refused = await fx.updatePart(red.id, { divisible: false });
      assert.equal(refused.status, 409, context);
      assert.equal(((await refused.json()) as ErrorBody).error.code, "part-has-fractional-stock", context);
      assert.equal((await fx.partState(red.id)).divisible, true, context);
    };
    const assertAllowed = async (context: string) => {
      const allowed = await fx.updatePart(red.id, { divisible: false });
      assert.equal(allowed.status, 200, `${context}: ${await allowed.clone().text()}`);
      const back = await fx.updatePart(red.id, { divisible: true });
      assert.equal(back.status, 200, context);
    };

    const reallocated = await buildOfRed();
    await assertRefused("allocating");
    await allocate(reallocated.lineId, blue.id);
    await assertAllowed("the line is allocated from another part");

    const planned = await buildOfRed();
    await assertRefused("allocating, to be cancelled");
    assert.ok((await cancelBuild({ ...actor, buildId: planned.buildId })).ok);
    await assertAllowed("cancelled before it started");

    const dropped = await buildOfRed();
    assert.ok((await startBuild({ ...actor, buildId: dropped.buildId })).ok);
    await assertRefused("started, to be cancelled");
    assert.ok((await cancelBuild({ ...actor, buildId: dropped.buildId })).ok);
    await assertAllowed("cancelled after it started");

    const finished = await buildOfRed();
    assert.ok((await startBuild({ ...actor, buildId: finished.buildId })).ok);
    await assertRefused("started");
    const assembled = await assembleBuildUnit({ ...actor, buildId: finished.buildId, unitIndex: 1 });
    assert.ok(assembled.ok, JSON.stringify(assembled));
    await assertAllowed("completed");
  });

  test("MCP: update_part sets divisible and create_bom_line_item takes quantityPerDesignator", async () => {
    const fx = await setup("div-mcp");
    const resistor = await fx.createPart({ catalogNumber: `RES-${uniqueSuffix()}`, unitId: fx.pieceUnitId });
    const revisionId = await fx.createDesignRevision();

    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(fx.token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-divisible-test", version: "1.0.0" });
    await client.connect(transport);

    try {
      const refused = await client.callTool({
        name: "create_bom_line_item",
        arguments: { revisionId, designators: "R1", pinnedPartId: resistor.id, quantityPerDesignator: "0.5" }
      });
      assert.equal(refused.isError, true);

      const updated = await client.callTool({
        name: "update_part",
        arguments: { id: resistor.id, divisible: true }
      });
      assert.equal((updated.structuredContent as Part).divisible, true);

      const created = await client.callTool({
        name: "create_bom_line_item",
        arguments: { revisionId, designators: "R1", pinnedPartId: resistor.id, quantityPerDesignator: "0.5" }
      });
      assert.equal(created.isError, undefined, JSON.stringify(created));
      assert.equal((created.structuredContent as BomLine).quantityPerDesignator, "0.5");
    } finally {
      await client.close();
    }
  });
});
