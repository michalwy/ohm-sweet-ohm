import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as createPart } from "../../src/app/api/v1/parts/route";
import { PATCH as updatePart } from "../../src/app/api/v1/parts/[id]/route";
import { GET as listLowStock } from "../../src/app/api/v1/parts/low-stock/route";
import { resolveMemberActor } from "../../src/server/access-control/actor";
import { prisma } from "../../src/server/db/prisma";
import { getPartsListPage } from "../../src/server/parts/getParts";
import { addLowStockToShoppingList } from "../../src/server/parts/lowStock";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { bearer, createApiTestWorkspace, createTestToken } from "./apiFixtures";

/**
 * Minimum stock, the low-stock list and adding the gap to a shopping list (#415, the owner's
 * decision Q8). A part is low when in stock plus on order is below its minimum; the gap is
 * minimum − in stock − on order.
 */

const base = "http://localhost/api/v1";

type Part = { id: string; minimumStock: string | null };
type LowStockPage = {
  items: Array<{
    partId: string;
    minimumStock: string;
    currentStock: string;
    onOrderQuantity: string;
    gap: string;
  }>;
  filteredCount: number;
};
type ErrorBody = { error: { code: string } };

function jsonRequest(url: string, token: string, method: string, body?: unknown) {
  return new Request(url, {
    method,
    headers: { ...bearer(token), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

function withId(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function createFixture(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);

  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);

  const unitId = await getDefaultPartUnitId(prisma, workspace.id);
  assert.ok(unitId);

  const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const actor = await resolveMemberActor({ userId: owner.id, workspace: { id: workspace.id } });
  assert.ok(actor);

  async function create(catalogNumber: string, minimumStock?: string | null) {
    const response = await createPart(
      jsonRequest(`${base}/parts`, token, "POST", {
        catalogNumber,
        manufacturerName: "Acme",
        unitId,
        ...(minimumStock !== undefined ? { minimumStock } : {})
      })
    );
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body as Part;
  }

  /** Sets what is on hand and on order, as receipts and ordered orders would. */
  async function setQuantities(partId: string, currentStock: string, onOrderQty: string) {
    await prisma.part.update({ where: { id: partId }, data: { currentStock, onOrderQty } });
  }

  async function lowStock() {
    const response = await listLowStock(
      new Request(`${base}/parts/low-stock`, { headers: bearer(token) })
    );
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body as LowStockPage;
  }

  return { workspace, owner, token, actor, create, setQuantities, lowStock };
}

describe("minimum stock and the low-stock list (#415)", () => {
  test("minimum 100, on hand 30, on order 50: listed with gap 20, and the gap is added to a shopping list", async () => {
    const fixture = await createFixture("low-stock-gap");
    const part = await fixture.create("LS-1", "100");

    assert.equal(part.minimumStock, "100");

    await fixture.setQuantities(part.id, "30", "50");

    const page = await fixture.lowStock();
    assert.equal(page.filteredCount, 1);
    assert.deepEqual(
      page.items.map(({ partId, minimumStock, currentStock, onOrderQuantity, gap }) => ({
        partId,
        minimumStock,
        currentStock,
        onOrderQuantity,
        gap
      })),
      [{ partId: part.id, minimumStock: "100", currentStock: "30", onOrderQuantity: "50", gap: "20" }]
    );

    const list = await prisma.shoppingList.create({
      data: { workspaceId: fixture.workspace.id, name: "Restock" }
    });
    const result = await addLowStockToShoppingList(fixture.actor, {
      listId: list.id,
      partIds: [part.id]
    });

    assert.deepEqual(result, { addedCount: 1, skippedPartIds: [] });

    const items = await prisma.shoppingListItem.findMany({ where: { shoppingListId: list.id } });
    assert.deepEqual(
      items.map((item) => [item.partId, item.quantity.toString()]),
      [[part.id, "20"]]
    );

    const after = await prisma.part.findUniqueOrThrow({ where: { id: part.id } });
    assert.equal(after.plannedQty.toString(), "20");
  });

  test("on order 70 (30 + 70 ≥ 100): not listed, and not added", async () => {
    const fixture = await createFixture("low-stock-covered");
    const part = await fixture.create("LS-2", "100");

    await fixture.setQuantities(part.id, "30", "70");

    const page = await fixture.lowStock();
    assert.equal(page.filteredCount, 0);
    assert.deepEqual(page.items, []);

    const list = await prisma.shoppingList.create({
      data: { workspaceId: fixture.workspace.id, name: "Restock" }
    });
    const result = await addLowStockToShoppingList(fixture.actor, {
      listId: list.id,
      partIds: [part.id]
    });

    assert.deepEqual(result, { addedCount: 0, skippedPartIds: [part.id] });
    assert.equal(await prisma.shoppingListItem.count({ where: { shoppingListId: list.id } }), 0);
  });

  test("the parts list filters for parts below their minimum; parts without one and archived parts are left out", async () => {
    const fixture = await createFixture("low-stock-filter");
    const low = await fixture.create("LS-LOW", "10");
    const enough = await fixture.create("LS-ENOUGH", "10");
    const none = await fixture.create("LS-NONE");
    const archived = await fixture.create("LS-ARCHIVED", "10");

    await fixture.setQuantities(enough.id, "10", "0");
    await prisma.part.update({ where: { id: archived.id }, data: { isArchived: true } });

    const below = await getPartsListPage(fixture.actor, { lowStockFilter: "true" });
    assert.deepEqual(below.items.map((item) => item.id), [low.id]);

    const notBelow = await getPartsListPage(fixture.actor, { lowStockFilter: "false" });
    assert.deepEqual(
      notBelow.items.map((item) => item.id).sort(),
      [enough.id, none.id].sort()
    );

    const page = await fixture.lowStock();
    assert.deepEqual(page.items.map((item) => item.partId), [low.id]);
  });

  test("a minimum is 0 or more, whole unless the part is divisible, and null clears it", async () => {
    const fixture = await createFixture("low-stock-validation");
    const part = await fixture.create("LS-V");

    assert.equal(part.minimumStock, null);

    for (const minimumStock of ["-1", "2.5", "ten"]) {
      const response = await updatePart(
        jsonRequest(`${base}/parts/${part.id}`, fixture.token, "PATCH", { minimumStock }),
        withId(part.id)
      );
      const body = (await response.json()) as ErrorBody;
      assert.equal(response.status, 400, minimumStock);
      assert.equal(body.error.code, "invalid-minimum-stock");
    }

    const set = await updatePart(
      jsonRequest(`${base}/parts/${part.id}`, fixture.token, "PATCH", { minimumStock: "5" }),
      withId(part.id)
    );
    assert.equal(((await set.json()) as Part).minimumStock, "5");

    const divisible = await updatePart(
      jsonRequest(`${base}/parts/${part.id}`, fixture.token, "PATCH", {
        divisible: true,
        minimumStock: "2.5"
      }),
      withId(part.id)
    );
    assert.equal(((await divisible.json()) as Part).minimumStock, "2.5");

    // Turning divisible off would leave a fractional minimum: refused.
    const notDivisible = await updatePart(
      jsonRequest(`${base}/parts/${part.id}`, fixture.token, "PATCH", { divisible: false }),
      withId(part.id)
    );
    assert.equal(notDivisible.status, 400);
    assert.equal(((await notDivisible.json()) as ErrorBody).error.code, "invalid-minimum-stock");

    const cleared = await updatePart(
      jsonRequest(`${base}/parts/${part.id}`, fixture.token, "PATCH", { minimumStock: null }),
      withId(part.id)
    );
    assert.equal(((await cleared.json()) as Part).minimumStock, null);
  });

  test("MCP list_low_stock_parts returns the same list", async () => {
    const fixture = await createFixture("low-stock-mcp");
    const part = await fixture.create("LS-MCP", "100");

    await fixture.setQuantities(part.id, "30", "50");

    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(fixture.token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-integration-test", version: "1.0.0" });

    await client.connect(transport);

    try {
      const result = await client.callTool({ name: "list_low_stock_parts", arguments: {} });
      const page = result.structuredContent as LowStockPage;

      assert.equal(result.isError, undefined);
      assert.deepEqual(page.items.map((item) => [item.partId, item.gap]), [[part.id, "20"]]);
    } finally {
      await client.close();
    }
  });
});
