import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as listPartsRest } from "../../src/app/api/v1/parts/route";
import { createStorageLocation } from "../../src/server/inventory/locationMutations";
import { mcpAppViews } from "../../src/server/mcp/apps/views";
import { mcpTools } from "../../src/server/mcp/tools";
import { ensureDefaultUnitsForWorkspace, getDefaultPartUnitId } from "../../src/server/units/defaultUnits";
import { prisma } from "../../src/server/db/prisma";
import { getOAuthBaseUrl } from "../../src/server/oauth/oauthServer";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * MCP App views (#355, ADR 0033): the parts list tool points at its view, the view is served as a
 * resource on both protocol generations, and a tool's result is the same whether or not the client
 * declares MCP Apps.
 */

const endpoint = new URL("http://localhost/api/mcp");
const LEGACY_REVISION = "2025-11-25";
const MODERN_REVISION = "2026-07-28";
const PARTS_TABLE_URI = "ui://ohm-sweet-ohm/parts-table";
const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";
/** The MCP Apps extension a client declares support for (ext-apps' `EXTENSION_ID`). */
const UI_EXTENSION = { "io.modelcontextprotocol/ui": { mimeTypes: [MCP_APP_MIME_TYPE] } };

type RpcAnswer = { result?: Record<string, unknown>; error?: { code: number; message: string } };

/** One request as a 2025-era client sends it after `initialize`. */
async function legacyRpc(token: string, method: string, params: Record<string, unknown> = {}) {
  const response = await mcpPost(
    new Request(endpoint, {
      method: "POST",
      headers: {
        ...bearer(token),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": LEGACY_REVISION
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    })
  );

  assert.equal(response.status, 200, `${method} answered ${response.status}`);

  return (await response.json()) as RpcAnswer;
}

/** One request as a 2026-07-28 client sends it, declaring `capabilities` in its envelope. */
async function modernRpc(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  capabilities: Record<string, unknown> = {}
) {
  const response = await mcpPost(
    new Request(endpoint, {
      method: "POST",
      headers: {
        ...bearer(token),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": MODERN_REVISION,
        "mcp-method": method,
        // The revision's routing header: the tool's name or the resource's address.
        ...(typeof (params.name ?? params.uri) === "string"
          ? { "mcp-name": String(params.name ?? params.uri) }
          : {})
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": MODERN_REVISION,
            "io.modelcontextprotocol/clientInfo": { name: "oso-apps-test", version: "1.0.0" },
            "io.modelcontextprotocol/clientCapabilities": capabilities
          }
        }
      })
    })
  );

  assert.equal(response.status, 200, `${method} answered ${response.status}`);

  return (await response.json()) as RpcAnswer;
}

type ToolEntry = { name: string; _meta?: Record<string, unknown> };
type ResourceContent = { uri: string; mimeType: string; text: string; _meta?: Record<string, unknown> };

async function createWorkspaceWithParts(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);

  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);

  const unitId = await getDefaultPartUnitId(prisma, workspace.id);
  const location = await createStorageLocation({
    workspaceId: workspace.id,
    parentId: null,
    name: `Drawer ${uniqueSuffix()}`,
    isAssignable: true
  });
  const { value: readWrite } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const { value: readOnly } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

  for (const [catalogNumber, quantity] of [
    ["APP-1", "12"],
    ["APP-2", null]
  ] as const) {
    const created = await legacyRpc(readWrite, "tools/call", {
      name: "create_part",
      arguments: { catalogNumber, manufacturerName: "Acme", unitId, defaultLocationId: location.id }
    });
    const part = (created.result as { structuredContent: { id: string } }).structuredContent;

    if (quantity) {
      const moved = await legacyRpc(readWrite, "tools/call", {
        name: "create_inventory_entry",
        arguments: { partId: part.id, entryType: "RECEIPT", quantity, toLocationId: location.id }
      });

      assert.ok(!(moved.result as { isError?: boolean }).isError, JSON.stringify(moved));
    }
  }

  return { readOnly };
}

describe("MCP App views (#355)", () => {
  test("list_parts points at the parts table, and no other tool names a view", async () => {
    const { workspace, owner } = await createApiTestWorkspace("apps-list");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

    for (const answer of [await legacyRpc(value, "tools/list"), await modernRpc(value, "tools/list")]) {
      const tools = (answer.result as { tools: ToolEntry[] }).tools;
      const listParts = tools.find((tool) => tool.name === "list_parts");

      assert.deepEqual(listParts?._meta, {
        ui: { resourceUri: PARTS_TABLE_URI },
        "ui/resourceUri": PARTS_TABLE_URI
      });
      assert.deepEqual(
        tools.filter((tool) => tool._meta !== undefined).map((tool) => tool.name),
        ["list_parts"]
      );
    }

    assert.deepEqual(
      mcpTools.filter((tool) => tool.view).map((tool) => [tool.implementation.operation.name, tool.view]),
      [["list_parts", "parts-table"]]
    );
  });

  test("the server declares resources, lists the view and serves it as an MCP App page", async () => {
    const { workspace, owner } = await createApiTestWorkspace("apps-read");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

    const discover = await modernRpc(value, "server/discover");

    assert.deepEqual((discover.result as { capabilities: unknown }).capabilities, {
      tools: {},
      resources: {}
    });

    for (const rpc of [legacyRpc, modernRpc]) {
      const listed = await rpc(value, "resources/list");

      assert.deepEqual((listed.result as { resources: unknown[] }).resources, [
        {
          uri: PARTS_TABLE_URI,
          name: "parts-table",
          title: "Parts and stock",
          description: mcpAppViews[0].description,
          mimeType: MCP_APP_MIME_TYPE
        }
      ]);

      const read = await rpc(value, "resources/read", { uri: PARTS_TABLE_URI });
      const [content, ...rest] = (read.result as { contents: ResourceContent[] }).contents;

      assert.equal(rest.length, 0);
      assert.equal(content.uri, PARTS_TABLE_URI);
      assert.equal(content.mimeType, MCP_APP_MIME_TYPE);
      assert.deepEqual(content._meta, {
        ui: { prefersBorder: false, csp: { resourceDomains: ["https://assets.claude.ai"] } }
      });
      assert.match(content.text, /^<!DOCTYPE html>/);
      assert.match(content.text, /globalThis\.OsoMcpApps=Object\.freeze\(\{App:/);
      assert.match(content.text, /globalThis\.OsoMcpView = Object\.freeze/);
      assert.match(content.text, /"list_parts"/);
      // Self-contained: no script or stylesheet is loaded from anywhere.
      assert.doesNotMatch(content.text, /<script[^>]*\ssrc=/i);
      assert.doesNotMatch(content.text, /<link[^>]*stylesheet/i);
      // Nothing of the instance's address: the page is the same on every instance.
      assert.ok(!content.text.includes(getOAuthBaseUrl()), "the page names the instance's address");
    }

    const templates = await legacyRpc(value, "resources/templates/list");

    assert.deepEqual((templates.result as { resourceTemplates: unknown[] }).resourceTemplates, []);
  });

  test("an unknown resource is not found", async () => {
    const { workspace, owner } = await createApiTestWorkspace("apps-unknown");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

    for (const rpc of [legacyRpc, modernRpc]) {
      const answer = await rpc(value, "resources/read", { uri: "ui://ohm-sweet-ohm/no-such-view" });

      assert.equal(answer.result, undefined);
      assert.ok(answer.error, JSON.stringify(answer));
      assert.match(answer.error.message, /no-such-view/);
    }
  });

  test("list_parts answers the same with and without MCP Apps, as it did before", async () => {
    const { readOnly } = await createWorkspaceWithParts("apps-result");
    const args = { sortBy: "catalogNumber" };

    const legacy = await legacyRpc(readOnly, "tools/call", { name: "list_parts", arguments: args });
    const plain = await modernRpc(readOnly, "tools/call", { name: "list_parts", arguments: args });
    const withApps = await modernRpc(
      readOnly,
      "tools/call",
      { name: "list_parts", arguments: args },
      { extensions: UI_EXTENSION }
    );

    // The result's shape before #355: the page as text and as structured content, nothing else.
    const page = (legacy.result as { structuredContent: { items: Array<{ catalogNumber: string; currentStock: string | null }> } })
      .structuredContent;

    assert.deepEqual(legacy.result, {
      content: [{ type: "text", text: JSON.stringify(page) }],
      structuredContent: page
    });
    assert.deepEqual(
      page.items.map((item) => [item.catalogNumber, item.currentStock]),
      [
        ["APP-1", "12"],
        ["APP-2", "0"]
      ]
    );

    // The same page the REST endpoint serves.
    const rest = await listPartsRest(
      new Request(`http://localhost/api/v1/parts?sortBy=catalogNumber`, { headers: bearer(readOnly) })
    );

    assert.deepEqual(await rest.json(), page);

    // A 2026-07-28 client gets the same result, whether or not it declares MCP Apps.
    const stripRevisionFields = (result: Record<string, unknown> | undefined) => {
      const { content, structuredContent, isError } = result ?? {};
      return { content, structuredContent, isError };
    };

    assert.deepEqual(stripRevisionFields(plain.result), stripRevisionFields(legacy.result));
    assert.deepEqual(withApps.result, plain.result);
  });
});
