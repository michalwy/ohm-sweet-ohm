import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as listPartsRest } from "../../src/app/api/v1/parts/route";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { createStorageLocation } from "../../src/server/inventory/locationMutations";
import { createPartCategory } from "../../src/server/parts/categories";
import { mcpAppViews } from "../../src/server/mcp/apps/views";
import { mcpTools } from "../../src/server/mcp/tools";
import { ensureDefaultUnitsForWorkspace, getDefaultPartUnitId } from "../../src/server/units/defaultUnits";
import { prisma } from "../../src/server/db/prisma";
import { getOAuthBaseUrl } from "../../src/server/oauth/oauthServer";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * MCP App views (#355, #359, ADR 0033): the parts list and shortage tools point at their views, the
 * views are served as resources on both protocol generations, a tool's result is the same whether
 * or not the client declares MCP Apps, and the shortage view adds exactly what the user chose.
 */

const endpoint = new URL("http://localhost/api/mcp");
const LEGACY_REVISION = "2025-11-25";
const MODERN_REVISION = "2026-07-28";
const PARTS_TABLE_URI = "ui://ohm-sweet-ohm/parts-table";
const DESIGN_SHORTAGE_URI = "ui://ohm-sweet-ohm/design-shortage";
const VIEW_META = (uri: string) => ({ ui: { resourceUri: uri }, "ui/resourceUri": uri });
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

describe("MCP App views (#355, #359)", () => {
  test("list_parts and analyze_shortage point at their views, and no other tool names a view", async () => {
    const { workspace, owner } = await createApiTestWorkspace("apps-list");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

    for (const answer of [await legacyRpc(value, "tools/list"), await modernRpc(value, "tools/list")]) {
      const tools = (answer.result as { tools: ToolEntry[] }).tools;

      assert.deepEqual(tools.find((tool) => tool.name === "list_parts")?._meta, VIEW_META(PARTS_TABLE_URI));
      assert.deepEqual(tools.find((tool) => tool.name === "analyze_shortage")?._meta, VIEW_META(DESIGN_SHORTAGE_URI));
      assert.deepEqual(
        tools.filter((tool) => tool._meta !== undefined).map((tool) => tool.name),
        ["list_parts", "analyze_shortage"]
      );
    }

    assert.deepEqual(
      mcpTools.filter((tool) => tool.view).map((tool) => [tool.implementation.operation.name, tool.view]),
      [
        ["list_parts", "parts-table"],
        ["analyze_shortage", "design-shortage"]
      ]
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

      assert.deepEqual(
        (listed.result as { resources: unknown[] }).resources,
        mcpAppViews.map((view) => ({
          uri: view.uri,
          name: view.name,
          title: view.title,
          description: view.description,
          mimeType: MCP_APP_MIME_TYPE
        }))
      );
      assert.deepEqual(
        mcpAppViews.map((view) => [view.uri, view.title]),
        [
          [PARTS_TABLE_URI, "Parts and stock"],
          [DESIGN_SHORTAGE_URI, "Design shortage"]
        ]
      );

      for (const [uri, toolName] of [
        [PARTS_TABLE_URI, "list_parts"],
        [DESIGN_SHORTAGE_URI, "add_shopping_list_items"]
      ]) {
        const read = await rpc(value, "resources/read", { uri });
        const [content, ...rest] = (read.result as { contents: ResourceContent[] }).contents;

        assert.equal(rest.length, 0);
        assert.equal(content.uri, uri);
        assert.equal(content.mimeType, MCP_APP_MIME_TYPE);
        assert.deepEqual(content._meta, {
          ui: { prefersBorder: false, csp: { resourceDomains: ["https://assets.claude.ai"] } }
        });
        assert.match(content.text, /^<!DOCTYPE html>/);
        assert.match(content.text, /globalThis\.OsoMcpApps=Object\.freeze\(\{App:/);
        assert.match(content.text, /globalThis\.OsoMcpView = Object\.freeze/);
        assert.ok(content.text.includes(`"${toolName}"`), `${uri} calls ${toolName}`);
        // Self-contained: no script or stylesheet is loaded from anywhere.
        assert.doesNotMatch(content.text, /<script[^>]*\ssrc=/i);
        assert.doesNotMatch(content.text, /<link[^>]*stylesheet/i);
        // Nothing of the instance's address: the page is the same on every instance.
        assert.ok(!content.text.includes(getOAuthBaseUrl()), "the page names the instance's address");
      }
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

  test("analyze_shortage answers the same with and without MCP Apps", async () => {
    const s = await createWorkspaceWithShortage("apps-shortage-result");
    const args = { revisionId: s.revisionId, targetQuantity: 2 };

    const legacy = await legacyRpc(s.readOnly, "tools/call", { name: "analyze_shortage", arguments: args });
    const plain = await modernRpc(s.readOnly, "tools/call", { name: "analyze_shortage", arguments: args });
    const withApps = await modernRpc(
      s.readOnly,
      "tools/call",
      { name: "analyze_shortage", arguments: args },
      { extensions: UI_EXTENSION }
    );
    const analysis = (legacy.result as { structuredContent: Shortage }).structuredContent;

    assert.deepEqual(legacy.result, {
      content: [{ type: "text", text: JSON.stringify(analysis) }],
      structuredContent: analysis
    });
    assert.deepEqual(withApps.result, plain.result);
    assert.deepEqual((plain.result as { structuredContent: unknown }).structuredContent, analysis);
  });

  test("adding from the shortage view puts exactly the chosen parts and quantities on the list", async () => {
    const s = await createWorkspaceWithShortage("apps-shortage-add");
    const view = loadDesignShortageView();
    const shortage = await legacyRpc(s.readWrite, "tools/call", {
      name: "analyze_shortage",
      arguments: { revisionId: s.revisionId, targetQuantity: 2 }
    });
    const { procurement } = (shortage.result as { structuredContent: Shortage }).structuredContent;

    // R1-R4 twice is 8; 1 is on hand, so 7 are missing; either resistor fits the line.
    assert.equal(procurement.length, 1);
    assert.equal(procurement[0].partId, s.firstId);
    assert.equal(procurement[0].shortageQty, 7);
    assert.deepEqual(
      procurement[0].candidates.map((candidate) => candidate.partId).sort(),
      [s.firstId, s.secondId].sort()
    );

    // The user picks the substitute and buys 5 of it instead of 7.
    const [chosen] = view.procurementRows(procurement, new Map([[s.firstId, { partId: s.secondId, quantity: "5" }]]));
    const substitute = view.addItemsArguments({ listId: s.listId, partId: chosen.chosen.partId, quantity: chosen.quantity });

    assert.ok(substitute.ok);

    const first = await legacyRpc(s.readWrite, "tools/call", { name: "add_shopping_list_items", arguments: substitute.arguments });

    assert.ok(!(first.result as { isError?: boolean }).isError, JSON.stringify(first));

    // Then the suggested part, untouched: the tool's own quantity.
    const [untouched] = view.procurementRows(procurement);
    const suggested = view.addItemsArguments({ listId: s.listId, partId: untouched.chosen.partId, quantity: untouched.quantity });

    assert.ok(suggested.ok);

    const second = await legacyRpc(s.readWrite, "tools/call", { name: "add_shopping_list_items", arguments: suggested.arguments });

    assert.ok(!(second.result as { isError?: boolean }).isError, JSON.stringify(second));

    const list = await legacyRpc(s.readWrite, "tools/call", { name: "get_shopping_list", arguments: { listId: s.listId } });
    const items = (list.result as { structuredContent: { items: Array<{ partId: string; quantity: string }> } })
      .structuredContent.items;

    assert.deepEqual(
      items.map((item) => [item.partId, item.quantity]),
      [
        [s.secondId, "5"],
        [s.firstId, "7"]
      ]
    );

    // A read-only connection cannot add from the view: the tool's own rules apply.
    const refused = await legacyRpc(s.readOnly, "tools/call", { name: "add_shopping_list_items", arguments: suggested.arguments });

    assert.ok(refused.error ?? (refused.result as { isError?: boolean }).isError, JSON.stringify(refused));

    const after = await legacyRpc(s.readWrite, "tools/call", { name: "get_shopping_list", arguments: { listId: s.listId } });

    assert.equal((after.result as { structuredContent: { items: unknown[] } }).structuredContent.items.length, 2);
  });
});

type Shortage = {
  procurement: Array<{
    partId: string;
    catalogNumber: string;
    manufacturerName: string;
    shortageQty: number;
    candidates: Array<{ partId: string; catalogNumber: string; manufacturerName: string }>;
  }>;
};

type DesignShortageView = {
  procurementRows: (
    procurement: Shortage["procurement"],
    choices?: Map<string, { partId: string; quantity: string }>
  ) => Array<{ chosen: { partId: string }; quantity: string }>;
  addItemsArguments: (choice: { listId: string; partId: string; quantity: string }) =>
    | { ok: true; arguments: { listId: string; items: Array<{ partId: string; quantity: string }> } }
    | { ok: false; error: string };
};

/** The shortage view's own code for what it sends, run as the page runs it (after the runtime). */
function loadDesignShortageView(): DesignShortageView {
  const directory = path.join(process.cwd(), "src", "server", "mcp", "apps");
  const context = vm.createContext({});

  vm.runInContext(readFileSync(path.join(directory, "runtime.js"), "utf8"), context);
  vm.runInContext(readFileSync(path.join(directory, "design-shortage.js"), "utf8"), context);

  return (context as { OsoDesignShortage: DesignShortageView }).OsoDesignShortage;
}

/**
 * A workspace with two resistors of one category (the first with 1 in stock), an empty shopping
 * list, and a design whose BOM line R1-R4 takes any part of that category; read-write and read-only
 * tokens.
 */
async function createWorkspaceWithShortage(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const suffix = uniqueSuffix();
  const { value: readWrite } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const { value: readOnly } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);

  const unitId = (await getDefaultPartUnitId(prisma, workspace.id)) as string;
  const category = await createPartCategory({
    workspaceId: workspace.id,
    parentId: null,
    name: `Resistors ${suffix}`,
    isAssignable: true
  });
  const location = await createStorageLocation({
    workspaceId: workspace.id,
    parentId: null,
    name: `Bin ${suffix}`,
    isAssignable: true
  });
  const partIds: string[] = [];

  for (const catalogNumber of [`RES-A-${suffix}`, `RES-B-${suffix}`]) {
    const created = await legacyRpc(readWrite, "tools/call", {
      name: "create_part",
      arguments: { catalogNumber, manufacturerName: "Acme", unitId, primaryCategoryId: category.id }
    });

    assert.ok(!(created.result as { isError?: boolean }).isError, JSON.stringify(created));
    partIds.push((created.result as { structuredContent: { id: string } }).structuredContent.id);
  }

  await createInventoryEntry({
    workspaceId: workspace.id,
    partId: partIds[0],
    entryType: "RECEIPT",
    quantity: "1",
    toLocationId: location.id
  });

  const call = async <T>(name: string, args: Record<string, unknown>) => {
    const answer = await legacyRpc(readWrite, "tools/call", { name, arguments: args });

    assert.ok(!(answer.result as { isError?: boolean }).isError, JSON.stringify(answer));

    return (answer.result as { structuredContent: T }).structuredContent;
  };
  const list = await call<{ id: string }>("create_shopping_list", { name: `Restock ${suffix}` });
  const design = await call<{ revisions: Array<{ id: string }> }>("create_design", { name: `Amplifier ${suffix}` });
  const revisionId = design.revisions[0].id;

  await call("create_bom_line_item", { revisionId, designators: "R1-R4", categoryId: category.id });

  return { readWrite, readOnly, revisionId, listId: list.id, firstId: partIds[0], secondId: partIds[1] };
}
