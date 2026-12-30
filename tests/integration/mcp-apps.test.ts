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
import { prisma } from "./ownerPrisma";
import { getOAuthBaseUrl } from "../../src/server/oauth/oauthServer";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { readPluginSkills } from "../../src/server/plugin/pluginArchive";

/**
 * MCP App views (#355, #356, #359, #360, ADR 0033): the parts list, shortage, pick list and purchase
 * order tools point at their views, the views are served as resources on both protocol generations,
 * a tool's result is the same whether or not the client declares MCP Apps, the shortage view adds
 * exactly what the user chose, a tick in the pick list view assembles exactly the designator ticked,
 * and the receiving view receives exactly the lines, quantities and locations shown.
 */

const endpoint = new URL("http://localhost/api/mcp");
const LEGACY_REVISION = "2025-11-25";
const MODERN_REVISION = "2026-07-28";
const PARTS_TABLE_URI = "ui://ohm-sweet-ohm/parts-table";
const DESIGN_SHORTAGE_URI = "ui://ohm-sweet-ohm/design-shortage";
const BUILD_PICK_LIST_URI = "ui://ohm-sweet-ohm/build-pick-list";
const PURCHASE_ORDER_RECEIVE_URI = "ui://ohm-sweet-ohm/purchase-order-receive";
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

describe("MCP App views (#355, #356, #359, #360)", () => {
  test("list_parts, analyze_shortage, get_build_pick_list and get_purchase_order point at their views, and no other tool names a view", async () => {
    const { workspace, owner } = await createApiTestWorkspace("apps-list");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

    for (const answer of [await legacyRpc(value, "tools/list"), await modernRpc(value, "tools/list")]) {
      const tools = (answer.result as { tools: ToolEntry[] }).tools;

      assert.deepEqual(tools.find((tool) => tool.name === "list_parts")?._meta, VIEW_META(PARTS_TABLE_URI));
      assert.deepEqual(tools.find((tool) => tool.name === "analyze_shortage")?._meta, VIEW_META(DESIGN_SHORTAGE_URI));
      assert.deepEqual(tools.find((tool) => tool.name === "get_build_pick_list")?._meta, VIEW_META(BUILD_PICK_LIST_URI));
      assert.deepEqual(tools.find((tool) => tool.name === "get_purchase_order")?._meta, VIEW_META(PURCHASE_ORDER_RECEIVE_URI));
      assert.deepEqual(
        tools.filter((tool) => tool._meta !== undefined).map((tool) => tool.name),
        ["list_parts", "get_build_pick_list", "analyze_shortage", "get_purchase_order"]
      );
    }

    assert.deepEqual(
      mcpTools.filter((tool) => tool.view).map((tool) => [tool.implementation.operation.name, tool.view]),
      [
        ["list_parts", "parts-table"],
        ["get_build_pick_list", "build-pick-list"],
        ["analyze_shortage", "design-shortage"],
        ["get_purchase_order", "purchase-order-receive"]
      ]
    );
  });

  test("the server declares resources, lists the view and serves it as an MCP App page", async () => {
    const { workspace, owner } = await createApiTestWorkspace("apps-read");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

    const discover = await modernRpc(value, "server/discover");

    // Resources declared without list-change notices, and the Skills extension (#351).
    assert.deepEqual((discover.result as { capabilities: unknown }).capabilities, {
      tools: {},
      resources: { listChanged: false },
      extensions: { "io.modelcontextprotocol/skills": { directoryRead: true } }
    });

    for (const rpc of [legacyRpc, modernRpc]) {
      const listed = await rpc(value, "resources/list");

      // The skills' files are resources too (#351, `mcp-skills.test.ts`); the views are the rest.
      const resources = (listed.result as { resources: Array<{ uri: string }> }).resources;

      assert.deepEqual(
        resources.filter((resource) => resource.uri.startsWith("skill://")).map((resource) => resource.uri),
        readPluginSkills().map((skill) => `skill://${skill.name}/SKILL.md`)
      );
      assert.deepEqual(
        resources.filter((resource) => !resource.uri.startsWith("skill://")),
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
          [BUILD_PICK_LIST_URI, "Build pick list"],
          [DESIGN_SHORTAGE_URI, "Design shortage"],
          [PURCHASE_ORDER_RECEIVE_URI, "Receive a purchase order"]
        ]
      );

      for (const [uri, toolName] of [
        [PARTS_TABLE_URI, "list_parts"],
        [DESIGN_SHORTAGE_URI, "add_shopping_list_items"],
        [BUILD_PICK_LIST_URI, "assemble_build_designator"],
        [PURCHASE_ORDER_RECEIVE_URI, "receive_purchase_order_items"]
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

    // The one template is the skills' files (#351).
    assert.deepEqual(
      (templates.result as { resourceTemplates: Array<{ uriTemplate: string }> }).resourceTemplates.map(
        (template) => template.uriTemplate
      ),
      ["skill://{+path}"]
    );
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
    const [chosen] = view.procurementRows(procurement, new Map([[procurement[0].id, { partId: s.secondId, quantity: "5" }]]));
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

  test("get_build_pick_list answers the same with and without MCP Apps", async () => {
    const b = await createWorkspaceWithBuild("apps-pick-result");
    const args = { buildId: b.buildId };

    const legacy = await legacyRpc(b.readOnly, "tools/call", { name: "get_build_pick_list", arguments: args });
    const plain = await modernRpc(b.readOnly, "tools/call", { name: "get_build_pick_list", arguments: args });
    const withApps = await modernRpc(
      b.readOnly,
      "tools/call",
      { name: "get_build_pick_list", arguments: args },
      { extensions: UI_EXTENSION }
    );
    const pickList = (legacy.result as { structuredContent: PickList }).structuredContent;

    assert.deepEqual(legacy.result, {
      content: [{ type: "text", text: JSON.stringify(pickList) }],
      structuredContent: pickList
    });
    assert.deepEqual(withApps.result, plain.result);
    assert.deepEqual((plain.result as { structuredContent: unknown }).structuredContent, pickList);
  });

  test("a build being allocated shows what to pick and its designators, with nothing to tick", async () => {
    const b = await createWorkspaceWithBuild("apps-pick-allocating", { start: false });
    const view = loadBuildPickListView();
    const pickList = await b.call<PickList>("get_build_pick_list", { buildId: b.buildId });
    const build = await b.call<{ lines: unknown[] }>("get_build", { buildId: b.buildId });

    assert.equal(pickList.state, "ALLOCATING");
    assert.equal(view.canTick(pickList.state), false);

    const parts = view.pickParts({ pickList, buildLines: build.lines });

    assert.deepEqual(plain(parts), [
      {
        partId: b.componentId,
        catalogNumber: b.catalogNumber,
        manufacturerName: "Acme",
        categoryName: null,
        total: 4,
        placed: 0,
        locations: [{ locationId: b.sourceId, locationPath: b.sourcePath, total: 4, placed: 0, units: null, designators: "R1, R2" }]
      }
    ]);
  });

  test("a tick in the pick list view assembles exactly that designator, through the tool", async () => {
    const b = await createWorkspaceWithBuild("apps-pick-tick");
    const view = loadBuildPickListView();
    const pickList = await b.call<PickList>("get_build_pick_list", { buildId: b.buildId });
    const assemblyList = await b.call<AssemblyList>("get_build_assembly_list", { buildId: b.buildId });

    assert.equal(pickList.state, "STARTED");
    assert.equal(view.canTick(pickList.state), true);

    // One part, from one location, to R1 and R2 of both units: four ticks, none placed.
    const [part, ...others] = view.pickParts({ pickList, assemblyList });

    assert.equal(others.length, 0);
    assert.equal(part.partId, b.componentId);
    assert.deepEqual([part.placed, part.total], [0, 4]);
    assert.deepEqual(plain(view.progress([part])), { placed: 0, total: 4 });
    assert.deepEqual(
      plain(part.locations[0].units?.map((unit) => [unit.unitIndex, unit.designators.map((designator) => designator.designator)])),
      [
        [1, ["R1", "R2"]],
        [2, ["R1", "R2"]]
      ]
    );

    // The user ticks R2 of unit 2.
    const ticked = part.locations[0].units![1].designators[1];
    const request = view.assembleArguments({ buildId: pickList.id, assignmentId: ticked.assignmentId });

    assert.ok(request.ok);
    assert.deepEqual(plain(request.arguments), { buildId: b.buildId, assignmentId: ticked.assignmentId });

    const assembled = await b.call<{ state: string; completed: boolean }>("assemble_build_designator", request.arguments);

    assert.deepEqual([assembled.state, assembled.completed], ["IN_PROGRESS", false]);

    // Recorded in OSO: exactly that designator is assembled, its part issued from the location.
    const after = await b.call<AssemblyList>("get_build_assembly_list", { buildId: b.buildId });

    assert.deepEqual(
      after.units.flatMap((unit) =>
        unit.entries.filter((entry) => entry.assembled).map((entry) => [unit.unitIndex, entry.designator])
      ),
      [[2, "R2"]]
    );
    assert.equal((await b.call<{ currentStock: string }>("get_part", { id: b.componentId })).currentStock, "4");

    // What the view shows after the tick is what OSO now says, in the view and in the pick list.
    const local = view.pickParts({ pickList, assemblyList: view.markAssembled(assemblyList, ticked.assignmentId) });

    assert.deepEqual(plain(local), plain(view.pickParts({ pickList, assemblyList: after })));
    assert.deepEqual(plain(view.progress(local)), { placed: 1, total: 4 });

    const pickAfter = await b.call<PickList>("get_build_pick_list", { buildId: b.buildId });

    assert.deepEqual(plain(view.progress(view.pickParts({ pickList: pickAfter }))), { placed: 1, total: 4 });

    // A second tick of the same designator is refused as already assembled, which the view reads
    // as placed; nothing is issued twice.
    const again = await legacyRpc(b.readWrite, "tools/call", { name: "assemble_build_designator", arguments: request.arguments });

    assert.equal(view.errorCode(again.result), "designator-already-assembled");
    assert.equal((await b.call<{ currentStock: string }>("get_part", { id: b.componentId })).currentStock, "4");

    // A read-only connection cannot tick: the tool's own rules apply.
    const other = part.locations[0].units![0].designators[0];
    const refused = await legacyRpc(b.readOnly, "tools/call", {
      name: "assemble_build_designator",
      arguments: { buildId: b.buildId, assignmentId: other.assignmentId }
    });

    assert.ok(refused.error ?? (refused.result as { isError?: boolean }).isError, JSON.stringify(refused));

    const unchanged = await b.call<AssemblyList>("get_build_assembly_list", { buildId: b.buildId });

    assert.deepEqual(plain(view.progress(view.pickParts({ pickList, assemblyList: unchanged }))), { placed: 1, total: 4 });
  });

  test("get_purchase_order answers the same with and without MCP Apps", async () => {
    const o = await createWorkspaceWithOrder("apps-po-result");
    const args = { orderId: o.orderId };

    const legacy = await legacyRpc(o.readOnly, "tools/call", { name: "get_purchase_order", arguments: args });
    const plainAnswer = await modernRpc(o.readOnly, "tools/call", { name: "get_purchase_order", arguments: args });
    const withApps = await modernRpc(
      o.readOnly,
      "tools/call",
      { name: "get_purchase_order", arguments: args },
      { extensions: UI_EXTENSION }
    );
    const order = (legacy.result as { structuredContent: unknown }).structuredContent;

    assert.deepEqual(legacy.result, {
      content: [{ type: "text", text: JSON.stringify(order) }],
      structuredContent: order
    });
    assert.deepEqual(withApps.result, plainAnswer.result);
    assert.deepEqual((plainAnswer.result as { structuredContent: unknown }).structuredContent, order);
  });

  test("a confirm in the receiving view receives exactly the lines, quantities and locations shown", async () => {
    const o = await createWorkspaceWithOrder("apps-po-receive");
    const view = loadPurchaseOrderReceiveView();
    const order = await o.call<ReceiveOrder>("get_purchase_order", { orderId: o.orderId });
    const locations = await o.call<{ items: ReceiveLocation[] }>("list_locations", {});
    const workspace = await o.call<{ defaultLocationId: string | null }>("get_workspace", {});
    const choices = view.locationChoices(locations.items);

    assert.equal(view.canReceive(order.status), true);
    assert.deepEqual(
      plain(choices).map((location) => location.id),
      [o.drawerId, o.shelfId],
      "the locations that can take stock, by path; not the organizational or the archived one"
    );

    const rows = view.openRows(order, { choices, defaultLocationId: workspace.defaultLocationId });

    assert.deepEqual(
      plain(rows).map((row) => [row.itemId, row.open, row.locationId, row.selected]),
      [
        [o.firstItemId, "6", o.shelfId, false],
        [o.secondItemId, "3", o.drawerId, false]
      ],
      "the part's default location, else the workspace's"
    );

    // The user ticks only the first line, receives 4 of its 6 and puts them in the drawer; the
    // second line is left untouched.
    const first = { ...rows[0], quantity: "4", locationId: o.drawerId, selected: true };
    const request = view.receiveArguments({ orderId: order.id, row: first, timeZone: "UTC", requestId: `view-${uniqueSuffix()}` });

    assert.ok(request.ok);

    const received = await o.call<{ overDeliveries: unknown[] }>("receive_purchase_order_items", request.arguments);

    assert.deepEqual(received.overDeliveries, []);

    // The answer has no lines (#793), so the view reads the order again.
    const afterFirst = await o.call<ReceiveOrder>("get_purchase_order", { orderId: o.orderId });

    assert.deepEqual(
      afterFirst.items.map((item) => [item.id, item.receivedQuantity]),
      [
        [o.firstItemId, "4"],
        [o.secondItemId, "0"]
      ]
    );

    const entries = await prisma.inventoryEntry.findMany({
      where: { workspaceId: o.workspaceId, entryType: "RECEIPT" },
      select: { partId: true, toLocationId: true, quantity: true }
    });

    assert.deepEqual(
      entries.map((entry) => [entry.partId, entry.toLocationId, entry.quantity.toString()]),
      [[o.firstPartId, o.drawerId, "4"]]
    );

    // What the view shows after reading the order again: the first line's rest, the second as it was.
    assert.deepEqual(
      plain(view.openRows(afterFirst, { choices, defaultLocationId: workspace.defaultLocationId })).map(
        (row) => [row.itemId, row.open]
      ),
      [
        [o.firstItemId, "2"],
        [o.secondItemId, "3"]
      ]
    );

    // A read-only connection cannot receive: the tool's own rules apply.
    const second = view.receiveArguments({ orderId: order.id, row: { ...rows[1], selected: true } });

    assert.ok(second.ok);

    const refused = await legacyRpc(o.readOnly, "tools/call", {
      name: "receive_purchase_order_items",
      arguments: second.arguments
    });

    assert.ok(refused.error ?? (refused.result as { isError?: boolean }).isError, JSON.stringify(refused));
    assert.equal(
      await prisma.inventoryEntry.count({ where: { workspaceId: o.workspaceId, partId: o.secondPartId } }),
      0
    );

    // Line by line until everything is in: then nothing is left to receive.
    for (const row of view.openRows(afterFirst, { choices, defaultLocationId: workspace.defaultLocationId })) {
      const rest = view.receiveArguments({ orderId: order.id, row: { ...row, selected: true }, timeZone: "UTC" });

      assert.ok(rest.ok);
      await o.call("receive_purchase_order_items", rest.arguments);
    }

    const afterAll = await o.call<ReceiveOrder>("get_purchase_order", { orderId: o.orderId });

    assert.equal(afterAll.status, "RECEIVED");
    assert.deepEqual(
      afterAll.items.map((item) => [item.id, item.receivedQuantity]),
      [
        [o.firstItemId, "6"],
        [o.secondItemId, "3"]
      ]
    );
  });

  test("a draft order is shown with nothing to receive", async () => {
    const o = await createWorkspaceWithOrder("apps-po-draft", { order: false });
    const view = loadPurchaseOrderReceiveView();
    const order = await o.call<ReceiveOrder>("get_purchase_order", { orderId: o.orderId });

    assert.equal(order.status, "DRAFT");
    assert.equal(view.canReceive(order.status), false);
  });
});

type PickList = {
  id: string;
  state: string;
  groups: Array<{
    locationId: string | null;
    locationPath: string;
    entries: Array<{ partId: string; totalQuantity: number; assembledQuantity: number }>;
  }>;
};

type AssemblyList = {
  units: Array<{
    unitIndex: number;
    entries: Array<{ assignmentId: string; designator: string; assembled: boolean }>;
  }>;
};

type PickPart = {
  partId: string;
  placed: number;
  total: number;
  locations: Array<{
    units: Array<{ unitIndex: number; designators: Array<{ assignmentId: string; designator: string }> }> | null;
  }>;
};

type BuildPickListView = {
  canTick: (state: string) => boolean;
  errorCode: (result: unknown) => string | null;
  pickParts: (input: { pickList: PickList; assemblyList?: AssemblyList; buildLines?: unknown[] }) => PickPart[];
  progress: (parts: PickPart[]) => { placed: number; total: number };
  assembleArguments: (input: { buildId: string; assignmentId: string }) =>
    | { ok: true; arguments: { buildId: string; assignmentId: string } }
    | { ok: false; error: string };
  markAssembled: (assemblyList: AssemblyList, assignmentId: string) => AssemblyList;
};

/** Plain data out of the `vm` context, so deepEqual compares values, not realms. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** The pick list view's own code for what it shows and sends, run as the page runs it. */
function loadBuildPickListView(): BuildPickListView {
  const directory = path.join(process.cwd(), "src", "server", "mcp", "apps");
  const context = vm.createContext({});

  vm.runInContext(readFileSync(path.join(directory, "runtime.js"), "utf8"), context);
  vm.runInContext(readFileSync(path.join(directory, "build-pick-list.js"), "utf8"), context);

  return (context as { OsoBuildPickList: BuildPickListView }).OsoBuildPickList;
}

/**
 * A workspace with a component (5 in stock at one location), an output location, and a design whose
 * BOM line R1, R2 is pinned to the component; a build of 2 units allocated from that location, and
 * started unless `start` is false. Read-write and read-only tokens.
 */
async function createWorkspaceWithBuild(label: string, { start = true } = {}) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const suffix = uniqueSuffix();
  const { value: readWrite } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const { value: readOnly } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);

  const unitId = (await getDefaultPartUnitId(prisma, workspace.id)) as string;
  const sourcePath = `Source ${suffix}`;
  const source = await createStorageLocation({ workspaceId: workspace.id, parentId: null, name: sourcePath, isAssignable: true });
  const output = await createStorageLocation({
    workspaceId: workspace.id,
    parentId: null,
    name: `Output ${suffix}`,
    isAssignable: true
  });

  const call = async <T>(name: string, args: Record<string, unknown>) => {
    const answer = await legacyRpc(readWrite, "tools/call", { name, arguments: args });

    assert.ok(!(answer.result as { isError?: boolean }).isError, `${name}: ${JSON.stringify(answer)}`);

    return (answer.result as { structuredContent: T }).structuredContent;
  };
  const catalogNumber = `RES-${suffix}`;
  const component = await call<{ id: string }>("create_part", { catalogNumber, manufacturerName: "Acme", unitId });

  await createInventoryEntry({
    workspaceId: workspace.id,
    partId: component.id,
    entryType: "RECEIPT",
    quantity: "5",
    toLocationId: source.id
  });

  const design = await call<{ revisions: Array<{ id: string }> }>("create_design", { name: `Board ${suffix}` });
  const revisionId = design.revisions[0].id;

  await call("create_bom_line_item", { revisionId, designators: "R1, R2", pinnedPartId: component.id });

  const build = await call<{ id: string; lines: Array<{ id: string }> }>("create_build", {
    designRevisionId: revisionId,
    targetQuantity: 2,
    outputLocationId: output.id
  });

  await call("set_build_allocations", {
    buildId: build.id,
    lines: [
      {
        buildLineItemId: build.lines[0].id,
        entries: [{ partId: component.id, sourceLocationId: source.id, quantity: 4 }]
      }
    ]
  });

  if (start) {
    await call("start_build", { buildId: build.id });
  }

  return {
    readWrite,
    readOnly,
    call,
    buildId: build.id,
    componentId: component.id,
    catalogNumber,
    sourceId: source.id,
    sourcePath
  };
}


type Shortage = {
  procurement: Array<{
    id: string;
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

type ReceiveLocation = { id: string; path: string; isAssignable: boolean; isArchived: boolean };

type ReceiveOrder = {
  id: string;
  status: string;
  items: Array<{
    id: string;
    partId: string | null;
    partCatalogNumber: string | null;
    partDescription: string | null;
    manufacturerName: string | null;
    description: string | null;
    quantity: string;
    receivedQuantity: string;
    partDefaultLocationId: string | null;
  }>;
};

type ReceiveRow = {
  itemId: string;
  partId: string | null;
  open: string;
  quantity: string;
  locationId: string | null;
  selected: boolean;
};

type PurchaseOrderReceiveView = {
  canReceive: (status: string) => boolean;
  locationChoices: (locations: ReceiveLocation[]) => ReceiveLocation[];
  openRows: (
    order: ReceiveOrder,
    places?: { choices?: ReceiveLocation[]; defaultLocationId?: string | null }
  ) => ReceiveRow[];
  receiveArguments: (input: { orderId: string; row: ReceiveRow; timeZone?: string; receivedAt?: string; requestId?: string }) =>
    | { ok: true; arguments: Record<string, unknown> }
    | { ok: false; error: string };
};

/** The receiving view's own code for what it shows and sends, run as the page runs it. */
function loadPurchaseOrderReceiveView(): PurchaseOrderReceiveView {
  const directory = path.join(process.cwd(), "src", "server", "mcp", "apps");
  const context = vm.createContext({});

  vm.runInContext(readFileSync(path.join(directory, "runtime.js"), "utf8"), context);
  vm.runInContext(readFileSync(path.join(directory, "purchase-order-receive.js"), "utf8"), context);

  return (context as { OsoPurchaseOrderReceive: PurchaseOrderReceiveView }).OsoPurchaseOrderReceive;
}

/**
 * A workspace with two parts and an order of 6 of the first and 3 of the second, ordered unless
 * `order` is false. The first part's default location is a shelf; the workspace's default location
 * is a drawer; an organizational cabinet and an archived box cannot take stock. Read-write and
 * read-only tokens.
 */
async function createWorkspaceWithOrder(label: string, { order = true } = {}) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const suffix = uniqueSuffix();
  const { value: readWrite } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const { value: readOnly } = await createTestToken(owner.id, workspace.id, { access: "read-only" });

  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);

  const unitId = (await getDefaultPartUnitId(prisma, workspace.id)) as string;
  const location = (name: string, isAssignable = true) =>
    createStorageLocation({ workspaceId: workspace.id, parentId: null, name: `${name} ${suffix}`, isAssignable });
  const drawer = await location("A drawer");
  const shelf = await location("B shelf");
  const box = await location("C box");

  await location("D cabinet", false);
  await prisma.storageLocation.update({ where: { id: box.id }, data: { isArchived: true } });
  await prisma.workspace.update({ where: { id: workspace.id }, data: { defaultLocationId: drawer.id } });

  const call = async <T>(name: string, args: Record<string, unknown>) => {
    const answer = await legacyRpc(readWrite, "tools/call", { name, arguments: args });

    assert.ok(!(answer.result as { isError?: boolean }).isError, `${name}: ${JSON.stringify(answer)}`);

    return (answer.result as { structuredContent: T }).structuredContent;
  };
  const first = await call<{ id: string }>("create_part", {
    catalogNumber: `RCV-1-${suffix}`,
    manufacturerName: "Acme",
    unitId,
    defaultLocationId: shelf.id
  });
  const second = await call<{ id: string }>("create_part", { catalogNumber: `RCV-2-${suffix}`, manufacturerName: "Acme", unitId });
  const supplierName = `Supplier ${suffix}`;
  const supplier = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: supplierName,
      normalizedName: supplierName.toLowerCase(),
      roles: { create: [{ role: "supplier" }] }
    }
  });
  const created = await call<{ id: string }>("create_purchase_order", { supplierId: supplier.id });

  await call("add_purchase_order_item", { orderId: created.id, partId: first.id, quantity: "6", unitPrice: "1" });
  await call("add_purchase_order_item", { orderId: created.id, partId: second.id, quantity: "3", unitPrice: "2" });

  if (order) {
    await call("mark_purchase_order_ordered", { orderId: created.id });
  }

  const items = await prisma.purchaseOrderItem.findMany({ where: { purchaseOrderId: created.id } });
  const itemOf = (partId: string) => items.find((item) => item.partId === partId)!.id;

  return {
    readWrite,
    readOnly,
    call,
    workspaceId: workspace.id,
    orderId: created.id,
    firstPartId: first.id,
    secondPartId: second.id,
    firstItemId: itemOf(first.id),
    secondItemId: itemOf(second.id),
    drawerId: drawer.id,
    shelfId: shelf.id
  };
}
