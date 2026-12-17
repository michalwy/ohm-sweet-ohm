import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { prisma } from "../../src/server/db/prisma";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as postStockTakeRoute } from "../../src/app/api/v1/locations/[id]/stock-take/route";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { postStockTake, previewStockTake } from "../../src/server/inventory/stockTake";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/** Stock-take of a location (#417, the owner's decision Q9). */

type Line = {
  partId: string;
  recordedQuantity: string;
  countedQuantity: string;
  difference: string;
  reservedQuantity: string;
  problem: string | null;
};
type Result = { posted: boolean; adjustmentCount: number; lines: Line[] };

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const token = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: {
      workspaceId: workspace.id,
      name: `pcs-${suffix}`,
      normalizedName: `pcs-${suffix}`,
      symbol: "pcs",
      allowsFraction: false
    }
  });
  const maker = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `Maker ${suffix}`,
      normalizedName: `maker ${suffix}`,
      roles: { create: [{ role: "manufacturer" }] }
    }
  });
  const createPart = (name: string) =>
    prisma.part.create({
      data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `${name}-${suffix}` },
      select: { id: true }
    });
  const parts = await Promise.all(["A", "B", "C", "D", "E"].map(createPart));
  const location = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, name: `Drawer ${suffix}`, normalizedName: `drawer ${suffix}`, isAssignable: true }
  });

  return {
    workspaceId: workspace.id,
    userId: owner.id,
    token: token.value,
    locationId: location.id,
    partIds: parts.map((part) => part.id)
  };
}

async function receive(workspaceId: string, partId: string, quantity: string, toLocationId: string) {
  await createInventoryEntry({ workspaceId, partId, entryType: "RECEIPT", quantity, toLocationId });
}

async function stockAt(locationId: string, partId: string) {
  const row = await prisma.partLocationStock.findUnique({
    where: { partId_locationId: { partId, locationId } },
    select: { quantity: true }
  });
  return row?.quantity.toString() ?? "0";
}

async function stockTakeAdjustments(workspaceId: string) {
  return prisma.inventoryEntry.findMany({
    where: { workspaceId, entryType: "ADJUSTMENT" },
    select: { partId: true, quantity: true, adjustmentReason: true, note: true }
  });
}

/** A started build holding `quantity` of the part at the location, as assignment rows do. */
async function reserve(workspaceId: string, partId: string, locationId: string, quantity: number, outputPartId: string) {
  const design = await prisma.design.create({ data: { workspaceId, name: `Board ${uniqueSuffix()}`, outputPartId } });
  const revision = await prisma.designRevision.create({ data: { workspaceId, designId: design.id, revisionNumber: 1 } });
  const build = await prisma.build.create({
    data: { workspaceId, designRevisionId: revision.id, targetQuantity: 1, state: "STARTED", outputLocationId: locationId }
  });
  const line = await prisma.buildLineItem.create({
    data: { workspaceId, buildId: build.id, designators: "R1", designatorCount: quantity }
  });
  for (let index = 1; index <= quantity; index += 1) {
    await prisma.buildDesignatorAssignment.create({
      data: { workspaceId, buildLineItemId: line.id, designator: `R${index}`, unitIndex: 1, partId, sourceLocationId: locationId }
    });
  }
  await prisma.part.update({ where: { id: partId }, data: { reservedQty: { increment: quantity } } });
}

describe("stock-take of a location", () => {
  test("three differing parts post three stock-take adjustments at once", async () => {
    const scope = await setup("take-post");
    const [a, b, c, d, e] = scope.partIds as [string, string, string, string, string];
    await receive(scope.workspaceId, a, "10", scope.locationId);
    await receive(scope.workspaceId, b, "5", scope.locationId);
    await receive(scope.workspaceId, c, "7", scope.locationId);
    await receive(scope.workspaceId, d, "3", scope.locationId);

    const counts = [
      { partId: a, countedQuantity: "8" }, // two missing
      { partId: b, countedQuantity: "6" }, // one more
      { partId: c, countedQuantity: "7" }, // as recorded
      { partId: e, countedQuantity: "4" } // found here, not recorded
    ];

    const preview = await previewStockTake({ workspaceId: scope.workspaceId, locationId: scope.locationId, counts });
    assert.equal(preview.posted, false);
    assert.equal(preview.adjustmentCount, 3);
    assert.deepEqual(
      Object.fromEntries(preview.lines.map((line) => [line.partId, [line.recordedQuantity, line.difference, line.problem]])),
      { [a]: ["10", "-2", null], [b]: ["5", "1", null], [c]: ["7", "0", null], [e]: ["0", "4", null] }
    );
    assert.equal((await stockTakeAdjustments(scope.workspaceId)).length, 0, "a preview records nothing");

    const posted = await postStockTake({
      workspaceId: scope.workspaceId,
      locationId: scope.locationId,
      counts,
      note: "yearly count",
      createdByUserId: scope.userId
    });
    assert.equal(posted.posted, true);
    assert.equal(posted.adjustmentCount, 3);

    const adjustments = await stockTakeAdjustments(scope.workspaceId);
    assert.deepEqual(
      adjustments
        .map((entry) => [entry.partId, entry.quantity.toString(), entry.adjustmentReason, entry.note])
        .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
      [
        [a, "-2", "STOCK_TAKE", "yearly count"],
        [b, "1", "STOCK_TAKE", "yearly count"],
        [e, "4", "STOCK_TAKE", "yearly count"]
      ].sort((left, right) => String(left[0]).localeCompare(String(right[0])))
    );
    assert.deepEqual(
      await Promise.all([a, b, c, d, e].map((partId) => stockAt(scope.locationId, partId))),
      ["8", "6", "7", "3", "4"],
      "an uncounted part stays as recorded"
    );
  });

  test("a line that breaks a rule blocks the whole count and posts nothing", async () => {
    const scope = await setup("take-blocked");
    const [a, b, c, , output] = scope.partIds as [string, string, string, string, string];
    await receive(scope.workspaceId, a, "10", scope.locationId);
    await receive(scope.workspaceId, b, "6", scope.locationId);
    await receive(scope.workspaceId, c, "2", scope.locationId);
    await reserve(scope.workspaceId, b, scope.locationId, 4, output);

    const counts = [
      { partId: a, countedQuantity: "9" },
      { partId: b, countedQuantity: "3" }, // below the 4 a started build holds here
      { partId: c, countedQuantity: "2.5" } // c is not divisible
    ];

    const preview = await previewStockTake({ workspaceId: scope.workspaceId, locationId: scope.locationId, counts });
    assert.deepEqual(
      Object.fromEntries(preview.lines.map((line) => [line.partId, [line.reservedQuantity, line.problem]])),
      {
        [a]: ["0", null],
        [b]: ["4", "stock-reserved-by-build"],
        [c]: ["0", "fractional-quantity-not-allowed"]
      }
    );

    await assert.rejects(
      postStockTake({ workspaceId: scope.workspaceId, locationId: scope.locationId, counts, createdByUserId: scope.userId }),
      /stock-take-blocked/
    );
    assert.equal((await stockTakeAdjustments(scope.workspaceId)).length, 0, "not even the valid line");
    assert.equal(await stockAt(scope.locationId, a), "10");

    // A count down to what the build holds is allowed.
    const allowed = await postStockTake({
      workspaceId: scope.workspaceId,
      locationId: scope.locationId,
      counts: [{ partId: b, countedQuantity: "4" }],
      createdByUserId: scope.userId
    });
    assert.equal(allowed.adjustmentCount, 1);
    assert.equal(await stockAt(scope.locationId, b), "4");
  });

  test("a wrong location or a part counted twice is refused", async () => {
    const scope = await setup("take-refused");
    const [a] = scope.partIds as [string];
    const organizational = await prisma.storageLocation.create({
      data: { workspaceId: scope.workspaceId, name: `Cabinet ${uniqueSuffix()}`, normalizedName: `cabinet ${uniqueSuffix()}`, isAssignable: false }
    });

    await assert.rejects(
      previewStockTake({ workspaceId: scope.workspaceId, locationId: organizational.id, counts: [{ partId: a, countedQuantity: "1" }] }),
      /location-not-assignable/
    );
    await assert.rejects(
      previewStockTake({
        workspaceId: scope.workspaceId,
        locationId: scope.locationId,
        counts: [
          { partId: a, countedQuantity: "1" },
          { partId: a, countedQuantity: "2" }
        ]
      }),
      /duplicate-stock-take-part/
    );
  });

  test("REST previews and MCP posts a count", async () => {
    const scope = await setup("take-api");
    const [a, b] = scope.partIds as [string, string];
    await receive(scope.workspaceId, a, "5", scope.locationId);

    const response = await postStockTakeRoute(
      new Request(`http://localhost/api/v1/locations/${scope.locationId}/stock-take`, {
        method: "POST",
        headers: { ...bearer(scope.token), "content-type": "application/json" },
        body: JSON.stringify({ counts: [{ partId: a, countedQuantity: "4" }], previewOnly: true })
      }),
      { params: Promise.resolve({ id: scope.locationId }) }
    );
    const preview = (await response.json()) as Result;
    assert.equal(response.status, 200, JSON.stringify(preview));
    assert.equal(preview.posted, false);
    assert.equal(preview.lines[0]?.difference, "-1");
    assert.equal(await stockAt(scope.locationId, a), "5");

    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(scope.token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-integration-test", version: "1.0.0" });
    await client.connect(transport);

    const posted = await client.callTool({
      name: "post_stock_take",
      arguments: {
        id: scope.locationId,
        counts: [
          { partId: a, countedQuantity: "4" },
          { partId: b, countedQuantity: "2" }
        ]
      }
    });
    assert.ok(!posted.isError, JSON.stringify(posted));
    assert.equal((posted.structuredContent as Result).adjustmentCount, 2);
    assert.equal(await stockAt(scope.locationId, a), "4");
    assert.equal(await stockAt(scope.locationId, b), "2");

    await client.close();
  });

  test("a movement booked during the count is not reversed by rows the user did not change (#488)", async () => {
    const scope = await setup("stock-take-488-untouched");
    const [a, b] = scope.partIds;
    await receive(scope.workspaceId, a, "10", scope.locationId);
    await receive(scope.workspaceId, b, "3", scope.locationId);

    // The sheet reads 10 of A and 3 of B; then 5 more of A are received by someone else.
    await receive(scope.workspaceId, a, "5", scope.locationId);

    // The user changes only B's count, and the sheet sends only that row with what it read.
    const result = await postStockTake({
      workspaceId: scope.workspaceId,
      locationId: scope.locationId,
      counts: [{ partId: b, countedQuantity: "2", recordedQuantity: "3" }],
      createdByUserId: scope.userId
    });
    assert.equal(result.posted, true);
    assert.equal(result.adjustmentCount, 1);
    assert.equal(await stockAt(scope.locationId, a), "15");
    assert.equal(await stockAt(scope.locationId, b), "2");
  });

  test("a count made against a quantity that has since changed is refused and books nothing (#488)", async () => {
    const scope = await setup("stock-take-488-changed");
    const [a, b] = scope.partIds;
    await receive(scope.workspaceId, a, "10", scope.locationId);
    await receive(scope.workspaceId, b, "3", scope.locationId);
    await receive(scope.workspaceId, a, "5", scope.locationId);

    const counts = [
      { partId: a, countedQuantity: "12", recordedQuantity: "10" },
      { partId: b, countedQuantity: "2", recordedQuantity: "3" }
    ];
    for (const attempt of [
      () => previewStockTake({ workspaceId: scope.workspaceId, locationId: scope.locationId, counts }),
      () =>
        postStockTake({
          workspaceId: scope.workspaceId,
          locationId: scope.locationId,
          counts,
          createdByUserId: scope.userId
        })
    ]) {
      await assert.rejects(attempt, (error: Error & { details?: Record<string, string> }) => {
        assert.equal(error.message, "stock-changed-during-count");
        assert.equal(error.details?.partIds, a);
        return true;
      });
    }
    assert.equal(await stockAt(scope.locationId, a), "15");
    assert.equal(await stockAt(scope.locationId, b), "3");
    assert.equal((await stockTakeAdjustments(scope.workspaceId)).length, 0);

    // The same count without the recorded quantity is posted against what is recorded now.
    const result = await postStockTake({
      workspaceId: scope.workspaceId,
      locationId: scope.locationId,
      counts: counts.map(({ partId, countedQuantity }) => ({ partId, countedQuantity })),
      createdByUserId: scope.userId
    });
    assert.equal(result.adjustmentCount, 2);
    assert.equal(await stockAt(scope.locationId, a), "12");
    assert.equal(await stockAt(scope.locationId, b), "2");
  });

  test("REST and MCP refuse a count whose stock moved, naming the parts (#488)", async () => {
    const scope = await setup("stock-take-488-channels");
    const [a] = scope.partIds;
    await receive(scope.workspaceId, a, "5", scope.locationId);
    await receive(scope.workspaceId, a, "1", scope.locationId);

    const response = await postStockTakeRoute(
      new Request(`http://localhost/api/v1/locations/${scope.locationId}/stock-take`, {
        method: "POST",
        headers: { ...bearer(scope.token), "content-type": "application/json" },
        body: JSON.stringify({ counts: [{ partId: a, countedQuantity: "4", recordedQuantity: "5" }] })
      }),
      { params: Promise.resolve({ id: scope.locationId }) }
    );
    const body = (await response.json()) as { error: { code: string; details?: Record<string, string> } };
    assert.equal(response.status, 409, JSON.stringify(body));
    assert.equal(body.error.code, "stock-changed-during-count");
    assert.equal(body.error.details?.partIds, a);

    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(scope.token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-integration-test", version: "1.0.0" });
    await client.connect(transport);
    const refused = await client.callTool({
      name: "post_stock_take",
      arguments: { id: scope.locationId, counts: [{ partId: a, countedQuantity: "4", recordedQuantity: "5" }] }
    });
    assert.ok(refused.isError, JSON.stringify(refused));
    assert.match(JSON.stringify(refused), /stock-changed-during-count/);
    await client.close();

    assert.equal(await stockAt(scope.locationId, a), "6");
  });
});
