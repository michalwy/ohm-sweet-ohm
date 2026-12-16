import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as createPart } from "../../src/app/api/v1/parts/route";
import { prisma } from "../../src/server/db/prisma";
import { createStorageLocation } from "../../src/server/inventory/locationMutations";
import { MCP_DEFAULT_LIST_PAGE_SIZE } from "../../src/server/mcp/listPageSize";
import {
  attachOrOverrideCategoryAttribute,
  createAttribute
} from "../../src/server/parts/attributeMutations";
import { createPartCategoryPath } from "../../src/server/parts/categories";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { MAX_LIST_PAGE_SIZE } from "../../src/server/paginationLimits";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * A page of the largest list tool fits what Claude reads from a connector (#347).
 *
 * `list_parts` has the largest items of the paged tools: a part carries its categories, its default
 * location, its stock figures, its link, and one entry per attribute value. Each part here is as
 * large as a part imported from a supplier with a full set of parameters: a long description, a
 * category three levels deep and 16 attribute values with long names (about 3,000 characters).
 *
 * Claude's documented limits for a tool result: about 150,000 characters in the hosted apps;
 * 25,000 tokens in Claude Code (`MAX_MCP_OUTPUT_TOKENS`), which also puts a text result longer than
 * 50,000 characters in a file instead of the conversation. The page an MCP call gets without naming
 * a size (`MCP_DEFAULT_LIST_PAGE_SIZE`) must fit all three: the hosted limit with both copies the
 * server sends (the JSON text and `structuredContent`), Claude Code's with the text, its tokens
 * estimated pessimistically at 3 characters each.
 */

const HOSTED_RESULT_CHARACTERS = 150_000;
const CLAUDE_CODE_RESULT_TOKENS = 25_000;
const CLAUDE_CODE_RESULT_CHARACTERS = 50_000;
const CHARACTERS_PER_TOKEN = 3;
const ATTRIBUTES_PER_PART = 16;

async function rpc(token: string, method: string, params: Record<string, unknown>) {
  const response = await mcpPost(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        ...bearer(token),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25"
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    })
  );

  assert.equal(response.status, 200);

  return response.text();
}

/** A workspace holding more parts than the largest page, each as large as a fully imported part. */
async function createLargePartsWorkspace() {
  const { workspace, owner } = await createApiTestWorkspace("result-size");

  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);

  const unitId = await getDefaultPartUnitId(prisma, workspace.id);
  const category = await createPartCategoryPath({
    workspaceId: workspace.id,
    parentId: null,
    path: "Semiconductors / Discrete semiconductors / Bipolar transistors (BJT)",
    finalIsAssignable: true
  });

  assert.ok(unitId);
  assert.ok(category);

  const attributeIds: string[] = [];

  for (let index = 0; index < ATTRIBUTES_PER_PART; index += 1) {
    const attribute = await createAttribute({
      workspaceId: workspace.id,
      name: `Collector-emitter breakdown voltage ${index + 1}`,
      type: "QUANTITY",
      baseUnitSymbol: "V"
    });

    await attachOrOverrideCategoryAttribute({
      workspaceId: workspace.id,
      categoryId: category.id,
      attributeId: attribute.id,
      sortOrder: index,
      defaultValue: null,
      isPrimary: index < 4
    });
    attributeIds.push(attribute.id);
  }

  const location = await createStorageLocation({
    workspaceId: workspace.id,
    parentId: null,
    name: `Cabinet A / Drawer 12 ${uniqueSuffix()}`,
    isAssignable: true
  });
  const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });

  for (let index = 0; index < MAX_LIST_PAGE_SIZE; index += 1) {
    const response = await createPart(
      new Request("http://localhost/api/v1/parts", {
        method: "POST",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify({
          catalogNumber: `MMBT3904LT1G-${String(index).padStart(4, "0")}`,
          manufacturerName: "onsemi",
          unitId,
          description:
            "Bipolar (BJT) transistor NPN 40 V 200 mA 300 MHz 300 mW surface mount SOT-23-3 (TO-236)",
          primaryCategoryId: category.id,
          defaultLocationId: location.id,
          attributeValues: Object.fromEntries(
            attributeIds.map((id, position) => [id, `${(position + 1) * 12.5} m`])
          )
        })
      })
    );

    assert.equal(response.status, 200, await response.clone().text());
  }

  return token;
}

/** One workspace for both tests: creating its parts is most of the time this file takes. */
let largePartsWorkspace: Promise<string> | undefined;

function largePartsToken() {
  largePartsWorkspace ??= createLargePartsWorkspace();
  return largePartsWorkspace;
}

describe("MCP result size (#347)", () => {
  test("the page list_parts gives by default fits Claude's tool result limits", async () => {
    const token = await largePartsToken();
    const answer = await rpc(token, "tools/call", { name: "list_parts", arguments: {} });
    const { result } = JSON.parse(answer) as {
      result: { structuredContent: { items: unknown[] }; content: Array<{ text: string }> };
    };
    const text = result.content[0].text;
    const tokens = Math.ceil(text.length / CHARACTERS_PER_TOKEN);

    assert.equal(result.structuredContent.items.length, MCP_DEFAULT_LIST_PAGE_SIZE);
    assert.ok(answer.length <= HOSTED_RESULT_CHARACTERS, `the result is ${answer.length} characters`);
    assert.ok(text.length <= CLAUDE_CODE_RESULT_CHARACTERS, `its text is ${text.length} characters`);
    assert.ok(tokens <= CLAUDE_CODE_RESULT_TOKENS, `its text is about ${tokens} tokens`);
  });

  test("a call can still ask for the largest page", async () => {
    const token = await largePartsToken();
    const answer = await rpc(token, "tools/call", {
      name: "list_parts",
      arguments: { pageSize: MAX_LIST_PAGE_SIZE }
    });
    const { result } = JSON.parse(answer) as { result: { structuredContent: { items: unknown[] } } };

    assert.equal(result.structuredContent.items.length, MAX_LIST_PAGE_SIZE);
  });
});
