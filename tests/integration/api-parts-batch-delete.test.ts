import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { DELETE as deleteParts } from "../../src/app/api/v1/parts/batch/route";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { prisma } from "./ownerPrisma";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * Deleting many parts in one call (#687), over REST and MCP alike: each part is deleted or refused
 * on its own, as `delete_part` would. The question an MCP client's user is asked first is tested in
 * `mcp-elicitation.test.ts`; the client here cannot be asked.
 */

type ErrorBody = { code: string; message: string; details?: Record<string, string> };

type BatchResult = { deleted: number; results: Array<{ index: number; id?: string; ok: boolean; error?: ErrorBody }> };

type Answer = { status: number | null; body: BatchResult | null; error: ErrorBody | null };

async function callRest(token: string, input: unknown): Promise<Answer> {
  const response = await deleteParts(
    new Request("http://localhost/api/v1/parts/batch", {
      method: "DELETE",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify(input)
    })
  );
  const answer = (await response.json()) as BatchResult & { error?: ErrorBody };

  return response.ok
    ? { status: response.status, body: answer, error: null }
    : { status: response.status, body: null, error: answer.error ?? null };
}

async function callMcp(token: string, input: unknown): Promise<Answer> {
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
    requestInit: { headers: bearer(token) },
    fetch: async (url, init) => mcpPost(new Request(url, init))
  });
  const client = new Client({ name: "oso-parts-batch-delete-test", version: "1.0.0" });

  await client.connect(transport);

  const result = await client.callTool({ name: "delete_parts", arguments: input as Record<string, unknown> });

  await client.close();

  if (result.isError) {
    const [content] = result.content as Array<{ text: string }>;

    return { status: null, body: null, error: (JSON.parse(content!.text) as { error: ErrorBody }).error };
  }

  return { status: null, body: result.structuredContent as BatchResult, error: null };
}

async function createWorkspace(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId: workspace.id, name: "piece", normalizedName: "piece", symbol: "pcs", allowsFraction: false }
  });
  const maker = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `Maker ${suffix}`,
      normalizedName: `maker ${suffix}`,
      roles: { create: [{ role: "manufacturer" }] }
    }
  });
  const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const { value: readOnly } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

  const createPart = () =>
    prisma.part.create({
      data: {
        workspaceId: workspace.id,
        unitId: unit.id,
        manufacturerId: maker.id,
        catalogNumber: `CAT-${uniqueSuffix()}`
      }
    });

  return { workspace, token, readOnly, createPart };
}

for (const [adapter, call] of [
  ["REST", callRest],
  ["MCP", callMcp]
] as const) {
  describe(`delete many parts in one call, over ${adapter} (#687)`, () => {
    test("a mixed call deletes only what can be deleted and says why for each of the rest", async () => {
      const ws = await createWorkspace("parts-delete-mixed");
      const other = await createWorkspace("parts-delete-other");
      const [first, stocked, emptied, listed, last] = [
        await ws.createPart(),
        await ws.createPart(),
        await ws.createPart(),
        await ws.createPart(),
        await ws.createPart()
      ];
      const foreign = await other.createPart();
      const location = await prisma.storageLocation.create({
        data: { workspaceId: ws.workspace.id, name: "Bin", normalizedName: "bin", isAssignable: true }
      });
      const receipt = { workspaceId: ws.workspace.id, entryType: "RECEIPT", quantity: "5", toLocationId: location.id } as const;

      await createInventoryEntry({ ...receipt, partId: stocked.id });
      await createInventoryEntry({ ...receipt, partId: emptied.id });
      await createInventoryEntry({
        workspaceId: ws.workspace.id,
        partId: emptied.id,
        entryType: "ISSUE",
        quantity: "5",
        fromLocationId: location.id
      });

      const list = await prisma.shoppingList.create({ data: { workspaceId: ws.workspace.id, name: "To buy" } });

      await prisma.shoppingListItem.create({ data: { shoppingListId: list.id, partId: listed.id, quantity: 1 } });

      const { body } = await call(ws.token, {
        ids: [first.id, stocked.id, emptied.id, listed.id, "no-such-part", foreign.id, first.id, last.id]
      });

      assert.equal(body?.deleted, 2);
      assert.deepEqual(
        body?.results.map(({ index, id, ok, error }) => [index, id ?? null, ok, error?.code ?? null, error?.details?.reason ?? null]),
        [
          [0, first.id, true, null, null],
          [1, stocked.id, false, "part-in-use", "stock-or-history"],
          [2, emptied.id, false, "part-in-use", "stock-or-history"],
          [3, listed.id, false, "part-in-use", "referenced"],
          [4, null, false, "part-not-found", null],
          [5, null, false, "part-not-found", null],
          [7, last.id, true, null, null]
        ]
      );
      // An id that is no part of the workspace is never repeated, whoever sent it.
      assert.ok(!JSON.stringify(body).includes(foreign.id));
      assert.match(body?.results[1]?.error?.details?.suggestion ?? "", /archive/i);

      const left = await prisma.part.findMany({
        where: { workspaceId: { in: [ws.workspace.id, other.workspace.id] } },
        select: { id: true }
      });

      assert.deepEqual(
        new Set(left.map((part) => part.id)),
        new Set([stocked.id, emptied.id, listed.id, foreign.id])
      );
    });

    test("no ids, or more than 50, are refused as a whole and delete nothing", async () => {
      const ws = await createWorkspace("parts-delete-limit");
      const part = await ws.createPart();
      const tooMany = await call(ws.token, {
        ids: [part.id, ...Array.from({ length: 50 }, (_, index) => `missing-${index}`)]
      });
      const none = await call(ws.token, { ids: [] });

      for (const refused of [tooMany, none]) {
        assert.equal(refused.error?.code, "invalid-input");
        assert.equal(refused.status, adapter === "REST" ? 400 : null);
      }

      assert.equal(await prisma.part.count({ where: { id: part.id } }), 1);
    });

    test("a caller without parts:write is refused", async () => {
      const ws = await createWorkspace("parts-delete-denied");
      const part = await ws.createPart();
      const denied = await call(ws.readOnly, { ids: [part.id] });

      assert.equal(denied.error?.code, "permission-denied");
      assert.equal(denied.status, adapter === "REST" ? 403 : null);
      assert.equal(await prisma.part.count({ where: { id: part.id } }), 1);
    });
  });
}
