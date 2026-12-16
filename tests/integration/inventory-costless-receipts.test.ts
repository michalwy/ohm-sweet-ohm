import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { Prisma } from "../../src/generated/prisma/client";
import { prisma } from "../../src/server/db/prisma";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as listEntries } from "../../src/app/api/v1/inventory/entries/route";
import {
  createInventoryEntry,
  getPartInventoryHistory
} from "../../src/server/inventory/entryMutations";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * A receipt or positive adjustment without a cost is valued at the part's current average cost,
 * records it, and the history shows it as taken from the average (#412, the owner's decision Q6).
 */

const base = "http://localhost/api/v1";

type Entry = {
  id: string;
  entryType: string;
  quantity: string;
  unitCost: string | null;
  costFromAverage: boolean;
};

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
  const part = await prisma.part.create({
    data: {
      workspaceId: workspace.id,
      unitId: unit.id,
      manufacturerId: maker.id,
      catalogNumber: `AVG-${suffix}`
    }
  });
  const location = await prisma.storageLocation.create({
    data: {
      workspaceId: workspace.id,
      name: `Bin ${suffix}`,
      normalizedName: `bin ${suffix}`,
      isAssignable: true
    }
  });

  return { workspaceId: workspace.id, partId: part.id, locationId: location.id, token: token.value };
}

/** A purchase-order-like receipt: a cost of its own, in the primary currency. */
async function receiveCosted(
  scope: { workspaceId: string; partId: string; locationId: string },
  quantity: string,
  net: string,
  gross: string
) {
  return createInventoryEntry({
    workspaceId: scope.workspaceId,
    partId: scope.partId,
    entryType: "RECEIPT",
    quantity,
    toLocationId: scope.locationId,
    unitCost: new Prisma.Decimal(net),
    costCurrency: "EUR",
    unitCostPrimary: new Prisma.Decimal(net),
    unitGrossCostPrimary: new Prisma.Decimal(gross)
  });
}

async function averages(partId: string) {
  const part = await prisma.part.findFirstOrThrow({
    where: { id: partId },
    select: { avgNetCostPrimary: true, avgGrossCostPrimary: true }
  });
  return [part.avgNetCostPrimary?.toString() ?? null, part.avgGrossCostPrimary?.toString() ?? null];
}

describe("cost-less receipts and positive adjustments take the average cost", () => {
  test("a cost-less receipt records the current average and the history marks it", async () => {
    const scope = await setup("avg-receipt");
    await receiveCosted(scope, "10", "2.00", "2.46");

    const costless = await createInventoryEntry({
      workspaceId: scope.workspaceId,
      partId: scope.partId,
      entryType: "RECEIPT",
      quantity: "5",
      toLocationId: scope.locationId
    });

    assert.equal(costless.unitCost, null, "the receipt has no cost of its own");
    assert.equal(costless.unitCostPrimary?.toString(), "2");
    assert.equal(costless.unitGrossCostPrimary?.toString(), "2.46");
    assert.deepEqual(await averages(scope.partId), ["2", "2.46"], "the average does not move");

    const history = await getPartInventoryHistory({ workspaceId: scope.workspaceId, partId: scope.partId });
    assert.deepEqual(
      history.map((item) => [item.quantity, item.unitCost, item.costFromAverage]),
      [
        ["5", "2.00", true],
        ["10", "2.00", false]
      ]
    );
  });

  test("a positive adjustment is valued at the average; a negative one and an issue are not", async () => {
    const scope = await setup("avg-adjust");
    await receiveCosted(scope, "4", "1.50", "1.80");

    const found = await createInventoryEntry({
      workspaceId: scope.workspaceId,
      partId: scope.partId,
      entryType: "ADJUSTMENT",
      quantity: "2",
      toLocationId: scope.locationId,
      adjustmentReason: "FOUND"
    });
    const lost = await createInventoryEntry({
      workspaceId: scope.workspaceId,
      partId: scope.partId,
      entryType: "ADJUSTMENT",
      quantity: "-1",
      toLocationId: scope.locationId,
      adjustmentReason: "LOST"
    });
    const issued = await createInventoryEntry({
      workspaceId: scope.workspaceId,
      partId: scope.partId,
      entryType: "ISSUE",
      quantity: "1",
      fromLocationId: scope.locationId
    });

    assert.equal(found.unitCostPrimary?.toString(), "1.5");
    assert.equal(found.unitGrossCostPrimary?.toString(), "1.8");
    assert.equal(lost.unitCostPrimary, null);
    assert.equal(issued.unitCostPrimary, null);
    assert.deepEqual(await averages(scope.partId), ["1.5", "1.8"]);
  });

  test("a part without an average cost records no cost and keeps none", async () => {
    const scope = await setup("avg-none");

    const entry = await createInventoryEntry({
      workspaceId: scope.workspaceId,
      partId: scope.partId,
      entryType: "RECEIPT",
      quantity: "3",
      toLocationId: scope.locationId
    });

    assert.equal(entry.unitCostPrimary, null);
    assert.deepEqual(await averages(scope.partId), [null, null]);
    const [item] = await getPartInventoryHistory({ workspaceId: scope.workspaceId, partId: scope.partId });
    assert.equal(item?.unitCost, null);
    assert.equal(item?.costFromAverage, false);
  });

  test("REST and MCP return the cost and where it came from", async () => {
    const scope = await setup("avg-api");
    await receiveCosted(scope, "2", "0.25", "0.30");
    await createInventoryEntry({
      workspaceId: scope.workspaceId,
      partId: scope.partId,
      entryType: "RECEIPT",
      quantity: "8",
      toLocationId: scope.locationId
    });

    const response = await listEntries(
      new Request(`${base}/inventory/entries?partId=${scope.partId}`, { headers: bearer(scope.token) })
    );
    const page = (await response.json()) as { items: Entry[] };
    assert.equal(response.status, 200, JSON.stringify(page));
    assert.deepEqual(
      page.items.map((item) => [item.quantity, item.unitCost, item.costFromAverage]),
      [
        ["8", "0.25", true],
        ["2", "0.25", false]
      ]
    );

    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(scope.token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-integration-test", version: "1.0.0" });
    await client.connect(transport);

    const created = await client.callTool({
      name: "create_inventory_entry",
      arguments: {
        partId: scope.partId,
        entryType: "ADJUSTMENT",
        quantity: "1",
        toLocationId: scope.locationId,
        adjustmentReason: "FOUND"
      }
    });
    assert.ok(!created.isError, JSON.stringify(created));
    const entry = created.structuredContent as Entry;
    assert.equal(entry.unitCost, "0.25");
    assert.equal(entry.costFromAverage, true);

    await client.close();
  });
});
