import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { prisma } from "../../src/server/db/prisma";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import {
  GET as listEntries,
  POST as createEntry
} from "../../src/app/api/v1/inventory/entries/route";
import {
  createInventoryEntry,
  getPartInventoryHistory,
  getPartInventoryHistoryPage
} from "../../src/server/inventory/entryMutations";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/** Reason codes on adjustments (#416, the owner's decision Q15). */

const base = "http://localhost/api/v1";

type Entry = {
  id: string;
  entryType: string;
  quantity: string;
  adjustmentReason: string | null;
  note: string | null;
};

type Page = { items: Entry[]; totalCount: number; filteredCount: number };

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
      catalogNumber: `ADJ-${suffix}`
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

function postEntry(token: string, body: Record<string, unknown>) {
  return createEntry(
    new Request(`${base}/inventory/entries`, {
      method: "POST",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify(body)
    })
  );
}

async function json<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body as T;
}

async function errorCode(response: Response) {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

describe("adjustment reasons", () => {
  test("an adjustment stores and returns its reason; no other movement carries one", async () => {
    const { workspaceId, partId, locationId } = await setup("adj-store");

    await createInventoryEntry({
      workspaceId,
      partId,
      entryType: "RECEIPT",
      quantity: "10",
      toLocationId: locationId
    });
    const lost = await createInventoryEntry({
      workspaceId,
      partId,
      entryType: "ADJUSTMENT",
      quantity: "-2",
      toLocationId: locationId,
      adjustmentReason: "LOST"
    });
    const found = await createInventoryEntry({
      workspaceId,
      partId,
      entryType: "ADJUSTMENT",
      quantity: "1",
      toLocationId: locationId,
      adjustmentReason: "FOUND",
      note: "behind the drawer"
    });

    assert.equal(lost.adjustmentReason, "LOST");
    assert.equal(lost.note, null);
    assert.equal(found.adjustmentReason, "FOUND");
    assert.equal(found.note, "behind the drawer");

    const history = await getPartInventoryHistory({ workspaceId, partId });

    assert.deepEqual(
      history.map((item) => [item.entryType, item.adjustmentReason]),
      [
        ["ADJUSTMENT", "FOUND"],
        ["ADJUSTMENT", "LOST"],
        ["RECEIPT", null]
      ]
    );
  });

  test("an adjustment without a reason records OTHER", async () => {
    const { workspaceId, partId, locationId } = await setup("adj-default");

    const entry = await createInventoryEntry({
      workspaceId,
      partId,
      entryType: "ADJUSTMENT",
      quantity: "3",
      toLocationId: locationId
    });

    assert.equal(entry.adjustmentReason, "OTHER");
  });

  test("a reason on any other movement, or a value that is not a reason, is refused", async () => {
    const { workspaceId, partId, locationId } = await setup("adj-refuse");

    await assert.rejects(
      createInventoryEntry({
        workspaceId,
        partId,
        entryType: "RECEIPT",
        quantity: "3",
        toLocationId: locationId,
        adjustmentReason: "FOUND"
      }),
      /invalid-adjustment-reason/
    );
    await assert.rejects(
      createInventoryEntry({
        workspaceId,
        partId,
        entryType: "ADJUSTMENT",
        quantity: "3",
        toLocationId: locationId,
        adjustmentReason: "STOLEN" as never
      }),
      /invalid-adjustment-reason/
    );

    assert.equal(await prisma.inventoryEntry.count({ where: { workspaceId } }), 0);
  });

  test("lost and damaged only lower the stock, found only raises it; the others go either way (#416)", async () => {
    const { workspaceId, partId, locationId, token } = await setup("adj-sign");
    await createInventoryEntry({ workspaceId, partId, entryType: "RECEIPT", quantity: "10", toLocationId: locationId });

    const adjust = (quantity: string, adjustmentReason: "LOST" | "DAMAGED" | "FOUND" | "STOCK_TAKE" | "OTHER") =>
      createInventoryEntry({ workspaceId, partId, entryType: "ADJUSTMENT", quantity, toLocationId: locationId, adjustmentReason });

    for (const [quantity, reason] of [
      ["1", "LOST"],
      ["2", "DAMAGED"],
      ["-1", "FOUND"]
    ] as const) {
      await assert.rejects(adjust(quantity, reason), /invalid-adjustment-reason-sign/, `${reason} ${quantity}`);
    }
    assert.equal(await prisma.inventoryEntry.count({ where: { workspaceId, entryType: "ADJUSTMENT" } }), 0);

    for (const [quantity, reason] of [
      ["-1", "LOST"],
      ["-1", "DAMAGED"],
      ["2", "FOUND"],
      ["1", "STOCK_TAKE"],
      ["-1", "STOCK_TAKE"],
      ["1", "OTHER"],
      ["-1", "OTHER"]
    ] as const) {
      await adjust(quantity, reason);
    }
    // Left out, the reason is OTHER, which goes either way.
    await createInventoryEntry({ workspaceId, partId, entryType: "ADJUSTMENT", quantity: "-1", toLocationId: locationId });
    assert.equal(await prisma.inventoryEntry.count({ where: { workspaceId, entryType: "ADJUSTMENT" } }), 8);

    const refused = await postEntry(token, {
      partId,
      entryType: "ADJUSTMENT",
      quantity: "3",
      toLocationId: locationId,
      adjustmentReason: "LOST"
    });
    assert.equal(refused.status, 400);
    assert.equal(await errorCode(refused), "invalid-adjustment-reason-sign");
  });

  test("the history filters by reason", async () => {
    const { workspaceId, partId, locationId } = await setup("adj-filter");

    await createInventoryEntry({ workspaceId, partId, entryType: "RECEIPT", quantity: "20", toLocationId: locationId });
    for (const [quantity, adjustmentReason] of [
      ["-1", "DAMAGED"],
      ["-2", "LOST"],
      ["-3", "DAMAGED"],
      ["4", "STOCK_TAKE"]
    ] as const) {
      await createInventoryEntry({
        workspaceId,
        partId,
        entryType: "ADJUSTMENT",
        quantity,
        toLocationId: locationId,
        adjustmentReason
      });
    }

    const damaged = await getPartInventoryHistory({ workspaceId, partId, adjustmentReason: "DAMAGED" });
    assert.deepEqual(
      damaged.map((item) => item.quantity),
      ["-3", "-1"]
    );
    assert.equal((await getPartInventoryHistory({ workspaceId, partId, adjustmentReason: "FOUND" })).length, 0);
    assert.equal((await getPartInventoryHistory({ workspaceId, partId })).length, 5);

    const page = await getPartInventoryHistoryPage({ workspaceId, partId, adjustmentReason: "LOST" });
    assert.deepEqual(
      page.items.map((item) => [item.quantity, item.adjustmentReason]),
      [["-2", "LOST"]]
    );
    assert.equal(page.totalCount, 5);
    assert.equal(page.filteredCount, 1);
  });

  test("REST accepts, returns and filters by the reason", async () => {
    const { partId, locationId, token } = await setup("adj-rest");

    await json(await postEntry(token, { partId, entryType: "RECEIPT", quantity: "5", toLocationId: locationId }));
    const damaged = await json<Entry>(
      await postEntry(token, {
        partId,
        entryType: "ADJUSTMENT",
        quantity: "-1",
        toLocationId: locationId,
        adjustmentReason: "DAMAGED"
      })
    );
    const other = await json<Entry>(
      await postEntry(token, { partId, entryType: "ADJUSTMENT", quantity: "2", toLocationId: locationId }),
      200
    );

    assert.equal(damaged.adjustmentReason, "DAMAGED");
    assert.equal(other.adjustmentReason, "OTHER");

    const onReceipt = await postEntry(token, {
      partId,
      entryType: "RECEIPT",
      quantity: "1",
      toLocationId: locationId,
      adjustmentReason: "FOUND"
    });
    assert.equal(onReceipt.status, 400);
    assert.equal(await errorCode(onReceipt), "invalid-adjustment-reason");

    const unknown = await postEntry(token, {
      partId,
      entryType: "ADJUSTMENT",
      quantity: "1",
      toLocationId: locationId,
      adjustmentReason: "STOLEN"
    });
    assert.equal(unknown.status, 400);
    assert.equal(await errorCode(unknown), "invalid-input");

    const filtered = await json<Page>(
      await listEntries(
        new Request(`${base}/inventory/entries?partId=${partId}&adjustmentReason=DAMAGED`, {
          headers: bearer(token)
        })
      )
    );
    assert.deepEqual(
      filtered.items.map((item) => item.id),
      [damaged.id]
    );
    assert.equal(filtered.totalCount, 3);
    assert.equal(filtered.filteredCount, 1);
  });

  test("MCP accepts and returns the reason", async () => {
    const { partId, locationId, token } = await setup("adj-mcp");
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-integration-test", version: "1.0.0" });
    await client.connect(transport);

    const created = await client.callTool({
      name: "create_inventory_entry",
      arguments: {
        partId,
        entryType: "ADJUSTMENT",
        quantity: "6",
        toLocationId: locationId,
        adjustmentReason: "STOCK_TAKE",
        note: "yearly count"
      }
    });
    assert.ok(!created.isError, JSON.stringify(created));
    assert.equal((created.structuredContent as Entry).adjustmentReason, "STOCK_TAKE");

    const listed = await client.callTool({
      name: "list_inventory_entries",
      arguments: { partId, adjustmentReason: "STOCK_TAKE" }
    });
    assert.ok(!listed.isError, JSON.stringify(listed));
    assert.deepEqual(
      (listed.structuredContent as Page).items.map((item) => [item.quantity, item.adjustmentReason, item.note]),
      [["6", "STOCK_TAKE", "yearly count"]]
    );

    await client.close();
  });
});
