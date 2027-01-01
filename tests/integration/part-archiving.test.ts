import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as listParts, POST as createPart } from "../../src/app/api/v1/parts/route";
import {
  DELETE as deletePart,
  GET as getPart,
  PATCH as updatePart
} from "../../src/app/api/v1/parts/[id]/route";
import { prisma } from "./ownerPrisma";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { createStorageLocation } from "../../src/server/inventory/locationMutations";
import { getPartsListPage } from "../../src/server/parts/getParts";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * Deleting and archiving parts (#410). A part with stock or stock movement history cannot be
 * deleted — not by the API, not by the database — and is archived instead: hidden from the parts
 * list, search and pickers, with its stock and history kept. A part without history is still
 * deleted. Audit experiment E10 (a part with 500 in stock was deleted with its history) is refused.
 */

const base = "http://localhost/api/v1";

type Part = { id: string; catalogNumber: string; isArchived: boolean; currentStock: string };
type PartsPage = { items: Part[]; totalCount: number; filteredCount: number };
type ErrorBody = { error: { code: string; details?: Record<string, string> } };

async function createFixture(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);

  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);

  const unitId = await getDefaultPartUnitId(prisma, workspace.id);
  assert.ok(unitId);

  const location = await createStorageLocation({
    workspaceId: workspace.id,
    parentId: null,
    name: `Drawer ${uniqueSuffix()}`,
    isAssignable: true
  });
  const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });

  async function create(catalogNumber: string) {
    const response = await createPart(
      jsonRequest(`${base}/parts`, token, "POST", {
        catalogNumber,
        manufacturerName: "Acme",
        unitId,
        description: "Archiving fixture"
      })
    );
    assert.equal(response.status, 200);
    return (await response.json()) as Part;
  }

  return { workspace, owner, token, locationId: location.id, create };
}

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

async function restDelete(token: string, id: string) {
  return deletePart(
    new Request(`${base}/parts/${id}`, { method: "DELETE", headers: bearer(token) }),
    withId(id)
  );
}

async function restList(token: string, query = "") {
  const response = await listParts(new Request(`${base}/parts${query}`, { headers: bearer(token) }));
  assert.equal(response.status, 200);
  return (await response.json()) as PartsPage;
}

async function movementCount(partId: string) {
  return prisma.inventoryEntry.count({ where: { partId } });
}

describe("deleting a part with stock or history (#410)", () => {
  test("E10: a part with 500 in stock is refused with part-in-use, offering archiving; stock and history stay", async () => {
    const { workspace, token, locationId, create } = await createFixture("e10");
    const part = await create(`E10-${uniqueSuffix()}`);

    await createInventoryEntry({
      workspaceId: workspace.id,
      partId: part.id,
      entryType: "RECEIPT",
      quantity: "500",
      toLocationId: locationId
    });

    const response = await restDelete(token, part.id);
    assert.equal(response.status, 409);
    const body = (await response.json()) as ErrorBody;
    assert.equal(body.error.code, "part-in-use");
    assert.equal(body.error.details?.reason, "stock-or-history");
    assert.match(body.error.details?.suggestion ?? "", /archive/i);

    const kept = await prisma.part.findUniqueOrThrow({ where: { id: part.id } });
    assert.equal(kept.currentStock.toString(), "500");
    assert.equal(await movementCount(part.id), 1);
  });

  test("a part whose stock is back to zero is still refused: its history would be lost", async () => {
    const { workspace, token, locationId, create } = await createFixture("zero-stock");
    const part = await create(`ZERO-${uniqueSuffix()}`);

    await createInventoryEntry({
      workspaceId: workspace.id,
      partId: part.id,
      entryType: "RECEIPT",
      quantity: "5",
      toLocationId: locationId
    });
    await createInventoryEntry({
      workspaceId: workspace.id,
      partId: part.id,
      entryType: "ISSUE",
      quantity: "5",
      fromLocationId: locationId
    });

    const response = await restDelete(token, part.id);
    const body = (await response.json()) as ErrorBody;
    assert.equal(body.error.code, "part-in-use");
    assert.equal(body.error.details?.reason, "stock-or-history");
    assert.equal(await movementCount(part.id), 2);
  });

  test("the database refuses it too, not only the application", async () => {
    const { workspace, locationId, create } = await createFixture("db-restrict");
    const part = await create(`DB-${uniqueSuffix()}`);

    await createInventoryEntry({
      workspaceId: workspace.id,
      partId: part.id,
      entryType: "RECEIPT",
      quantity: "3",
      toLocationId: locationId
    });

    // A RESTRICT violation (SQLSTATE 23001), which Prisma reports as P2003 with the constraint's name.
    await assert.rejects(prisma.part.delete({ where: { id: part.id } }), (error: unknown) => {
      const { code, message } = error as { code?: string; message?: string };
      return code === "P2003" && /InventoryEntry_partId_fkey/.test(message ?? "");
    });
    assert.equal(await movementCount(part.id), 1);
    assert.equal(await prisma.partLocationStock.count({ where: { partId: part.id } }), 1);
  });

  test("a part a shopping list refers to is refused with part-in-use, reason referenced", async () => {
    const { workspace, token, create } = await createFixture("referenced");
    const part = await create(`REF-${uniqueSuffix()}`);
    const list = await prisma.shoppingList.create({
      data: { workspaceId: workspace.id, name: `List ${uniqueSuffix()}` }
    });
    await prisma.shoppingListItem.create({
      data: { shoppingListId: list.id, partId: part.id, quantity: "2" }
    });

    const response = await restDelete(token, part.id);
    assert.equal(response.status, 409);
    const body = (await response.json()) as ErrorBody;
    assert.equal(body.error.code, "part-in-use");
    assert.equal(body.error.details?.reason, "referenced");
    assert.match(body.error.details?.suggestion ?? "", /archive/i);
  });

  test("a part without stock or history is deleted, as before", async () => {
    const { token, create } = await createFixture("no-history");
    const part = await create(`FREE-${uniqueSuffix()}`);

    const response = await restDelete(token, part.id);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { id: part.id });
    assert.equal(await prisma.part.count({ where: { id: part.id } }), 0);
  });
});

describe("archiving a part (#410)", () => {
  test("an archived part is missing from the list, search and pickers, shown with the archived filter, and its history is unchanged", async () => {
    const { workspace, owner, token, locationId, create } = await createFixture("archive");
    const suffix = uniqueSuffix();
    const kept = await create(`KEEP-${suffix}`);
    const archived = await create(`ARCH-${suffix}`);

    await createInventoryEntry({
      workspaceId: workspace.id,
      partId: archived.id,
      entryType: "RECEIPT",
      quantity: "12",
      toLocationId: locationId
    });
    const historyBefore = await prisma.inventoryEntry.findMany({
      where: { partId: archived.id },
      orderBy: { id: "asc" }
    });

    // A part with stock may be archived.
    const archive = await updatePart(
      jsonRequest(`${base}/parts/${archived.id}`, token, "PATCH", { isArchived: true }),
      withId(archived.id)
    );
    assert.equal(archive.status, 200);
    const archivedPart = (await archive.json()) as Part;
    assert.equal(archivedPart.isArchived, true);
    assert.equal(archivedPart.currentStock, "12");

    // The list and search leave it out; the counts do too.
    const list = await restList(token);
    assert.deepEqual(list.items.map((part) => part.id), [kept.id]);
    assert.equal(list.totalCount, 1);
    const search = await restList(token, `?search=${encodeURIComponent(`ARCH-${suffix}`)}`);
    assert.deepEqual(search.items, []);

    // Pickers read the same list page as the UI's parts list, with its default filter.
    const picker = await getPartsListPage(
      { user: { id: owner.id }, workspace: { id: workspace.id }, permissions: new Set(["admin"] as const) },
      { searchQuery: suffix, pageSize: 12 }
    );
    assert.deepEqual(picker.items.map((part) => part.id), [kept.id]);

    // The archived filter shows it: only archived, or all.
    const onlyArchived = await restList(token, "?archived=archived");
    assert.deepEqual(onlyArchived.items.map((part) => [part.id, part.isArchived]), [[archived.id, true]]);
    const all = await restList(token, `?archived=all&search=${encodeURIComponent(suffix)}`);
    assert.deepEqual(new Set(all.items.map((part) => part.id)), new Set([kept.id, archived.id]));

    // It can still be opened by its id, and its history is unchanged.
    const get = await getPart(
      new Request(`${base}/parts/${archived.id}`, { headers: bearer(token) }),
      withId(archived.id)
    );
    assert.equal(get.status, 200);
    assert.equal(((await get.json()) as Part).isArchived, true);
    assert.deepEqual(
      await prisma.inventoryEntry.findMany({ where: { partId: archived.id }, orderBy: { id: "asc" } }),
      historyBefore
    );

    // Archiving does not make it deletable.
    const remove = await restDelete(token, archived.id);
    assert.equal(((await remove.json()) as ErrorBody).error.code, "part-in-use");

    // Unarchived, it is back in the list.
    const unarchive = await updatePart(
      jsonRequest(`${base}/parts/${archived.id}`, token, "PATCH", { isArchived: false }),
      withId(archived.id)
    );
    assert.equal(((await unarchive.json()) as Part).isArchived, false);
    const listAfter = await restList(token);
    assert.deepEqual(new Set(listAfter.items.map((part) => part.id)), new Set([kept.id, archived.id]));
  });

  test("the tools archive a part and explain a refused deletion", async () => {
    const { workspace, token, locationId, create } = await createFixture("archive-mcp");
    const part = await create(`MCP-${uniqueSuffix()}`);

    await createInventoryEntry({
      workspaceId: workspace.id,
      partId: part.id,
      entryType: "RECEIPT",
      quantity: "1",
      toLocationId: locationId
    });

    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    });
    const client = new Client({ name: "oso-archiving-test", version: "1.0.0" });
    await client.connect(transport);

    try {
      const refused = await client.callTool({ name: "delete_part", arguments: { id: part.id } });
      assert.equal(refused.isError, true);
      const [content] = (refused as { content: Array<{ text: string }> }).content;
      const error = (JSON.parse(content.text) as ErrorBody).error;
      assert.equal(error.code, "part-in-use");
      assert.equal(error.details?.reason, "stock-or-history");

      const archived = await client.callTool({
        name: "update_part",
        arguments: { id: part.id, isArchived: true }
      });
      assert.equal((archived.structuredContent as Part).isArchived, true);

      const listed = await client.callTool({ name: "list_parts", arguments: {} });
      assert.deepEqual((listed.structuredContent as PartsPage).items, []);
      const listedArchived = await client.callTool({
        name: "list_parts",
        arguments: { archived: "archived" }
      });
      assert.deepEqual(
        (listedArchived.structuredContent as PartsPage).items.map((item) => item.id),
        [part.id]
      );
    } finally {
      await client.close();
    }
  });
});
