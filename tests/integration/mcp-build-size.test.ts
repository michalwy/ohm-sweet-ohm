import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { prisma } from "../../src/server/db/prisma";
import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import { createDesign } from "../../src/server/designs/designs";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { MCP_DEFAULT_LIST_PAGE_SIZE } from "../../src/server/mcp/listPageSize";
import { ensureDefaultUnitsForWorkspace, getDefaultPartUnitId } from "../../src/server/units/defaultUnits";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * `get_build` for an ordinary board fits what an assistant reads (#526).
 *
 * The second stock and pricing re-audit (2026-12-17, O4) measured about 465,000 characters for a
 * board of 60 lines, 150 designators and 5 units: every designator row twice, the workspace's
 * whole location tree and every line's candidates with their stock. The answer is now a compact
 * view of a page of lines. Claude Code puts a text result longer than 50,000 characters in a file
 * instead of the conversation (`mcp-result-size.test.ts`).
 */

const CLAUDE_CODE_RESULT_CHARACTERS = 50_000;
const LINES = 60;
const TARGET_QUANTITY = 5;

type BuildAnswer = {
  id: string;
  state: string;
  view: string;
  lineCount: number;
  nextCursor: string | null;
  lines: Array<{
    id: string;
    designatorCount: number;
    assembledCount: number;
    allocations: unknown[];
    assignments?: unknown[];
    matchCandidates?: unknown[];
  }>;
  units: Array<Record<string, unknown>>;
};

async function call(token: string, name: string, args: Record<string, unknown>) {
  const response = await mcpPost(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        ...bearer(token),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25"
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
    })
  );

  assert.equal(response.status, 200);

  const answer = await response.text();
  const { result } = JSON.parse(answer) as {
    result: { isError?: boolean; structuredContent: BuildAnswer; content: Array<{ text: string }> };
  };

  assert.ok(!result.isError, answer.slice(0, 2_000));

  return { build: result.structuredContent, text: result.content[0].text };
}

/**
 * A started build of a board with 60 lines (30 of three designators, 30 of two: 150 in all), five
 * units, each line pinned to its own part stocked in a drawer three levels deep.
 */
async function createStartedBoard() {
  const { workspace, owner } = await createApiTestWorkspace("build-size");
  const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const suffix = uniqueSuffix();

  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);

  const unitId = (await getDefaultPartUnitId(prisma, workspace.id)) as string;
  const maker = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `Maker ${suffix}`,
      normalizedName: `maker ${suffix}`,
      roles: { create: [{ role: "manufacturer" }] }
    }
  });
  const cabinet = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, name: "Component cabinet", normalizedName: "component cabinet" }
  });
  const shelf = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, parentId: cabinet.id, name: "Shelf A", normalizedName: "shelf a" }
  });
  const output = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, name: "Finished boards", normalizedName: "finished boards", isAssignable: true }
  });
  const design = await createDesign({
    userId: owner.id,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    name: `Board ${suffix}`,
    catalogNumber: `BOARD-${suffix}`,
    unitId
  });

  assert.ok(design.ok, JSON.stringify(design));

  const revision = await prisma.designRevision.findFirstOrThrow({
    where: { workspaceId: workspace.id, designId: design.id },
    select: { id: true }
  });
  let designator = 0;

  for (let index = 0; index < LINES; index += 1) {
    const count = index < LINES / 2 ? 3 : 2;
    const drawer = await prisma.storageLocation.create({
      data: {
        workspaceId: workspace.id,
        parentId: shelf.id,
        name: `Drawer ${index + 1}`,
        normalizedName: `drawer ${index + 1}`,
        isAssignable: true
      }
    });
    const part = await prisma.part.create({
      data: {
        workspaceId: workspace.id,
        unitId,
        manufacturerId: maker.id,
        catalogNumber: `RC0603FR-07${String(index).padStart(3, "0")}KL`,
        description: "Thick film resistor 0603 1% 100 mW"
      }
    });

    await createInventoryEntry({
      workspaceId: workspace.id,
      partId: part.id,
      entryType: "RECEIPT",
      quantity: String(count * TARGET_QUANTITY),
      toLocationId: drawer.id
    });

    const designators = Array.from({ length: count }, () => `R${(designator += 1)}`).join(", ");
    const line = await createBomLineItem({
      userId: owner.id,
      workspaceId: workspace.id,
      revisionId: revision.id,
      input: { designators, pinnedPartId: part.id, categoryId: null, matchers: [] }
    });

    assert.ok(line.ok, JSON.stringify(line));
  }

  // create_build pre-fills every line from stock, as the UI does.
  const { build } = await call(token, "create_build", {
    designRevisionId: revision.id,
    targetQuantity: TARGET_QUANTITY,
    outputLocationId: output.id
  });

  await call(token, "start_build", { buildId: build.id });

  return { token, buildId: build.id };
}

let board: ReturnType<typeof createStartedBoard> | undefined;

function startedBoard() {
  board ??= createStartedBoard();
  return board;
}

describe("get_build answer size and paging (#526)", () => {
  test("the compact answer of an ordinary board fits what Claude Code reads", async () => {
    const { token, buildId } = await startedBoard();
    const { build, text } = await call(token, "get_build", { buildId });

    assert.equal(build.state, "STARTED");
    assert.equal(build.view, "compact");
    assert.equal(build.lineCount, LINES);
    assert.equal(build.lines.length, MCP_DEFAULT_LIST_PAGE_SIZE);
    assert.equal(build.units.length, TARGET_QUANTITY);
    assert.deepEqual(Object.keys(build.units[0]).sort(), ["received", "status", "unitIndex"]);
    assert.equal(build.lines[0].assignments, undefined);
    assert.equal(build.lines[0].matchCandidates, undefined);
    assert.ok(build.lines.every((line) => line.allocations.length > 0));
    assert.ok(text.length <= CLAUDE_CODE_RESULT_CHARACTERS, `its text is ${text.length} characters`);
  });

  test("paging answers every line exactly once", async () => {
    const { token, buildId } = await startedBoard();
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;

    do {
      const { build }: { build: BuildAnswer } = await call(token, "get_build", {
        buildId,
        pageSize: 25,
        ...(cursor ? { cursor } : {})
      });

      seen.push(...build.lines.map((line) => line.id));
      cursor = build.nextCursor;
      pages += 1;
    } while (cursor);

    assert.equal(pages, 3);
    assert.equal(seen.length, LINES);
    assert.equal(new Set(seen).size, LINES);
  });

  test("the full view carries a page's assignments and candidates", async () => {
    const { token, buildId } = await startedBoard();
    const { build, text } = await call(token, "get_build", { buildId, view: "full", pageSize: 5 });

    assert.equal(build.view, "full");
    assert.equal(build.lines.length, 5);

    for (const line of build.lines) {
      assert.equal(line.assignments?.length, line.designatorCount * TARGET_QUANTITY);
      assert.equal(line.assembledCount, 0);
      assert.ok((line.matchCandidates?.length ?? 0) > 0);
    }

    assert.ok(text.length <= CLAUDE_CODE_RESULT_CHARACTERS, `its text is ${text.length} characters`);
  });
});
