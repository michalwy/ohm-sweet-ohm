import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";

import {
  exposeSdkBundle,
  inlineScript,
  renderMcpAppView,
  SDK_EXPORTS
} from "../../src/server/mcp/apps/viewDocument";
import { findMcpAppViewByUri, getMcpAppView, mcpAppViews } from "../../src/server/mcp/apps/views";

/**
 * MCP App views (#355, ADR 0033): the registry, the page a view is served as, the SDK bundle the
 * page inlines, and the shared runtime's pure helpers. The integration suite serves the page over
 * MCP (`tests/integration/mcp-apps.test.ts`).
 */

const APPS_DIRECTORY = path.join(process.cwd(), "src", "server", "mcp", "apps");
const SDK_BUNDLE = path.join(
  process.cwd(),
  "node_modules/@modelcontextprotocol/ext-apps/dist/src/app-with-deps.js"
);

type Column = { key: string; kind: "text" | "number"; value: (row: Row) => unknown };
type Row = Record<string, unknown>;
type Runtime = {
  compareValues: (left: unknown, right: unknown, kind?: string) => number;
  sortRows: (rows: Row[], column: Column | null, direction?: "asc" | "desc") => Row[];
  filterRows: (rows: Row[], text: string, fields: (row: Row) => unknown[]) => Row[];
  resultError: (result: unknown) => string | null;
  toNumber: (value: unknown) => number | null;
};

/** The runtime's pure helpers, run as the page runs them: plain script text, no imports. */
function loadRuntime(): Runtime {
  const context = vm.createContext({});

  vm.runInContext(readFileSync(path.join(APPS_DIRECTORY, "runtime.js"), "utf8"), context);

  return (context as { OsoMcpView: Runtime }).OsoMcpView;
}

describe("MCP App view registry", () => {
  test("every view has a unique ui:// address and a script that exists", () => {
    assert.ok(mcpAppViews.length > 0);
    assert.equal(new Set(mcpAppViews.map((view) => view.uri)).size, mcpAppViews.length);

    for (const view of mcpAppViews) {
      assert.match(view.uri, /^ui:\/\/ohm-sweet-ohm\/[a-z0-9-]+$/);
      assert.ok(existsSync(path.join(APPS_DIRECTORY, view.script)), view.script);
      assert.equal(getMcpAppView(view.name), view);
      assert.equal(findMcpAppViewByUri(view.uri), view);
    }

    assert.equal(findMcpAppViewByUri("ui://ohm-sweet-ohm/nothing"), undefined);
  });
});

describe("MCP App page", () => {
  test("the installed SDK bundle exposes every name the runtime uses", () => {
    const exposed = exposeSdkBundle(readFileSync(SDK_BUNDLE, "utf8"));

    assert.doesNotMatch(exposed, /export\s*\{/);
    assert.match(exposed, /globalThis\.OsoMcpApps=Object\.freeze\(\{App:[\w$]+,/);

    for (const name of SDK_EXPORTS) {
      assert.match(exposed, new RegExp(`[{,]${name}:[\\w$]+[,}]`), name);
    }
  });

  test("a bundle without the trailing export, or without a needed name, is refused", () => {
    assert.throws(() => exposeSdkBundle("var a=1;"), /does not end in one export statement/);
    assert.throws(() => exposeSdkBundle("var a=1;export{a as Other};"), /does not export App/);
    assert.throws(
      () => exposeSdkBundle('import x from "y";var a=1;export{a as App};', ["App"]),
      /besides its last one/
    );
    assert.equal(
      exposeSdkBundle("var a=1,b=2;export{a as App,b};", ["App", "b"]),
      "var a=1,b=2;\nglobalThis.OsoMcpApps=Object.freeze({App:a,b:b});\n"
    );
  });

  test("inlined script text can neither close its element nor open a comment", () => {
    assert.equal(inlineScript('a("</script>");b("<!--")'), 'a("<\\/script>");b("<\\!--")');
    assert.equal(inlineScript('"</SCRIPT"'), '"<\\/SCRIPT"');
  });

  test("the parts table page is one self-contained document", () => {
    const html = renderMcpAppView(getMcpAppView("parts-table"));

    assert.match(html, /^<!DOCTYPE html>\n<html lang="en">/);
    assert.match(html, /<meta name="color-scheme" content="light dark">/);
    assert.match(html, /<title>Parts and stock<\/title>/);
    assert.equal(html.match(/<script type="module">/g)?.length, 3);
    assert.equal(html.match(/<\/script>/gi)?.length, 3);
    assert.equal(html.match(/<style>/g)?.length, 1);
    assert.doesNotMatch(html, /<script[^>]*\ssrc=/i);
    assert.ok(html.indexOf("globalThis.OsoMcpApps") < html.indexOf("globalThis.OsoMcpView ="));
    assert.ok(html.indexOf("globalThis.OsoMcpView =") < html.indexOf('"list_parts"'));
  });
});

type ShortageLine = { gapQty: number; gapAfterIncomingQty: number; matchCount: number };
type ProcurementItem = {
  id?: string;
  partId: string;
  catalogNumber: string;
  manufacturerName: string;
  shortageQty: number;
  candidates: Array<{ partId: string; catalogNumber: string; manufacturerName: string }>;
};
type DesignShortage = {
  formatQty: (value: unknown) => string;
  isShortLine: (line: ShortageLine) => boolean;
  verdict: (analysis: {
    lines: ShortageLine[];
    procurement: ProcurementItem[];
    cycles: unknown[];
    requiresIncoming: boolean;
  }) => { tone: string; text: string };
  addItemsArguments: (choice: { listId: string; partId: string; quantity: unknown }) =>
    | { ok: true; arguments: { listId: string; items: Array<{ partId: string; quantity: string }> } }
    | { ok: false; error: string };
  procurementRows: (
    procurement: ProcurementItem[],
    choices?: Map<string, { partId: string; quantity: string }>
  ) => Array<{ item: ProcurementItem; chosen: { partId: string }; isSubstitute: boolean; quantity: string }>;
};

/** The design shortage view's pure part, run as the page runs it, after the runtime, with no page. */
function loadDesignShortage(): DesignShortage {
  const context = vm.createContext({});

  vm.runInContext(readFileSync(path.join(APPS_DIRECTORY, "runtime.js"), "utf8"), context);
  vm.runInContext(readFileSync(path.join(APPS_DIRECTORY, "design-shortage.js"), "utf8"), context);

  return (context as { OsoDesignShortage: DesignShortage }).OsoDesignShortage;
}

describe("MCP App design shortage view (#359)", () => {
  const view = loadDesignShortage();
  const item: ProcurementItem = {
    partId: "a",
    catalogNumber: "RES-A",
    manufacturerName: "Maker",
    shortageQty: 7,
    candidates: [
      { partId: "a", catalogNumber: "RES-A", manufacturerName: "Maker" },
      { partId: "b", catalogNumber: "RES-B", manufacturerName: "Maker" }
    ]
  };

  test("the page is one self-contained document with the view's script last", () => {
    const html = renderMcpAppView(getMcpAppView("design-shortage"));

    assert.match(html, /<title>Design shortage<\/title>/);
    assert.equal(html.match(/<script type="module">/g)?.length, 3);
    assert.ok(html.indexOf("globalThis.OsoMcpView =") < html.indexOf("globalThis.OsoDesignShortage ="));
    assert.match(html, /"add_shopping_list_items"/);
  });

  test("an untouched item buys its own part at the tool's quantity", () => {
    const [row] = view.procurementRows([item]);

    assert.equal(row.chosen.partId, "a");
    assert.equal(row.isSubstitute, false);
    assert.equal(row.quantity, "7");
  });

  test("a chosen substitute and quantity are what is added, and nothing else", () => {
    const [row] = view.procurementRows([item], new Map([["a", { partId: "b", quantity: " 12.5 " }]]));

    assert.equal(row.chosen.partId, "b");
    assert.equal(row.isSubstitute, true);

    const request = view.addItemsArguments({ listId: "list", partId: row.chosen.partId, quantity: row.quantity });

    assert.deepEqual(JSON.parse(JSON.stringify(request)), {
      ok: true,
      arguments: { listId: "list", items: [{ partId: "b", quantity: "12.5" }] }
    });
  });

  test("a part that is not one of the item's candidates falls back to the item's own part", () => {
    const [row] = view.procurementRows([item], new Map([["a", { partId: "elsewhere", quantity: "1" }]]));

    assert.equal(row.chosen.partId, "a");
  });

  test("two items of one part are chosen apart (#750)", () => {
    const pinned = { ...item, id: "1", shortageQty: 5, candidates: item.candidates.slice(0, 1) };
    const flexible = { ...item, id: "2" };
    const rows = view.procurementRows([pinned, flexible], new Map([["2", { partId: "b", quantity: "7" }]]));

    assert.deepEqual(
      Array.from(rows, (row) => [row.chosen.partId, row.quantity]),
      [
        ["a", "5"],
        ["b", "7"]
      ]
    );
  });

  test("nothing is sent without a list, a part or a quantity", () => {
    assert.equal(view.addItemsArguments({ listId: "", partId: "a", quantity: "1" }).ok, false);
    assert.equal(view.addItemsArguments({ listId: "l", partId: "", quantity: "1" }).ok, false);
    assert.equal(view.addItemsArguments({ listId: "l", partId: "a", quantity: "  " }).ok, false);
  });

  test("quantities, short lines and the verdict follow the app's shortage panel", () => {
    assert.equal(view.formatQty(3), "3");
    assert.equal(view.formatQty(0.1 + 0.2), "0.3");
    assert.equal(view.formatQty(null), "");
    assert.equal(view.isShortLine({ gapQty: 0, gapAfterIncomingQty: 0, matchCount: 2 }), false);
    assert.equal(view.isShortLine({ gapQty: 2, gapAfterIncomingQty: 0, matchCount: 2 }), true);
    assert.equal(view.isShortLine({ gapQty: 0, gapAfterIncomingQty: 0, matchCount: 0 }), true);

    const covered = { gapQty: 0, gapAfterIncomingQty: 0, matchCount: 1 };

    assert.equal(view.verdict({ lines: [covered], procurement: [], cycles: [], requiresIncoming: false }).tone, "success");
    assert.equal(view.verdict({ lines: [covered], procurement: [], cycles: [], requiresIncoming: true }).tone, "warning");
    assert.equal(view.verdict({ lines: [covered], procurement: [item], cycles: [], requiresIncoming: false }).tone, "danger");
  });
});

type PickDesignator = { assignmentId: string; designator: string; assembled: boolean };
type PickLocation = {
  locationId: string | null;
  locationPath: string | null;
  total: number;
  placed: number;
  units: Array<{ unitIndex: number; designators: PickDesignator[] }> | null;
  designators: string | null;
};
type PickPart = {
  partId: string;
  catalogNumber: string;
  manufacturerName: string;
  categoryName: string | null;
  total: number;
  placed: number;
  locations: PickLocation[];
};
type AssemblyEntry = {
  assignmentId: string;
  designator: string;
  categoryName: string | null;
  part: { id: string; catalogNumber: string; manufacturerName: string } | null;
  sourceLocation: { id: string; name: string; path: string } | null;
  assembled: boolean;
};
type AssemblyList = { state: string; units: Array<{ unitIndex: number; entries: AssemblyEntry[] }> };
type PickListResult = {
  id: string;
  state: string;
  groups: Array<{
    locationId: string | null;
    locationPath: string;
    entries: Array<{
      partId: string;
      catalogNumber: string;
      manufacturerName: string;
      categoryName: string | null;
      totalQuantity: number;
      assembledQuantity: number;
    }>;
  }>;
};
type BuildPickList = {
  canTick: (state: string) => boolean;
  errorCode: (result: unknown) => string | null;
  pickParts: (input: { pickList: PickListResult; assemblyList?: AssemblyList | null; buildLines?: unknown[] | null }) => PickPart[];
  progress: (parts: PickPart[]) => { placed: number; total: number };
  assembleArguments: (input: { buildId?: string; assignmentId?: string }) =>
    | { ok: true; arguments: { buildId: string; assignmentId: string } }
    | { ok: false; error: string };
  markAssembled: (assemblyList: AssemblyList, assignmentId: string) => AssemblyList;
  isPickList: (value: unknown) => boolean;
};

/** The build pick list view's pure part, run as the page runs it, after the runtime, with no page. */
function loadBuildPickList(): BuildPickList {
  const context = vm.createContext({});

  vm.runInContext(readFileSync(path.join(APPS_DIRECTORY, "runtime.js"), "utf8"), context);
  vm.runInContext(readFileSync(path.join(APPS_DIRECTORY, "build-pick-list.js"), "utf8"), context);

  return (context as { OsoBuildPickList: BuildPickList }).OsoBuildPickList;
}

/** Plain data out of the `vm` context, so deepEqual compares values, not realms. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe("MCP App build pick list view (#360)", () => {
  const view = loadBuildPickList();
  const drawer = { id: "drawer", name: "Drawer 5", path: "Shelf A / Drawer 5" };
  const bin = { id: "bin", name: "Bin 1", path: "Shelf A / Bin 1" };
  const resistor = { id: "r", catalogNumber: "RES-10K", manufacturerName: "Maker" };
  const capacitor = { id: "c", catalogNumber: "CAP-100N", manufacturerName: "Maker" };
  const entry = (
    assignmentId: string,
    designator: string,
    part: typeof resistor,
    sourceLocation: typeof drawer,
    assembled = false
  ): AssemblyEntry => ({ assignmentId, designator, categoryName: "Passives", part, sourceLocation, assembled });
  // Two units; R1 from the drawer, R2 from the bin, C1 from the drawer; unit 1's R1 already placed.
  const assemblyList: AssemblyList = {
    state: "IN_PROGRESS",
    units: [
      {
        unitIndex: 1,
        entries: [entry("c1-1", "C1", capacitor, drawer), entry("r1-1", "R1", resistor, drawer, true), entry("r2-1", "R2", resistor, bin)]
      },
      {
        unitIndex: 2,
        entries: [entry("c1-2", "C1", capacitor, drawer), entry("r1-2", "R1", resistor, drawer), entry("r2-2", "R2", resistor, bin)]
      }
    ]
  };
  const pickList: PickListResult = {
    id: "build",
    state: "IN_PROGRESS",
    groups: [
      {
        locationId: "drawer",
        locationPath: drawer.path,
        entries: [
          { partId: "r", catalogNumber: "RES-10K", manufacturerName: "Maker", categoryName: "Passives", totalQuantity: 2, assembledQuantity: 1 },
          { partId: "c", catalogNumber: "CAP-100N", manufacturerName: "Maker", categoryName: "Passives", totalQuantity: 2, assembledQuantity: 0 }
        ]
      },
      {
        locationId: "bin",
        locationPath: bin.path,
        entries: [
          { partId: "r", catalogNumber: "RES-10K", manufacturerName: "Maker", categoryName: "Passives", totalQuantity: 2, assembledQuantity: 0 }
        ]
      }
    ]
  };

  test("the page is one self-contained document with the view's script last", () => {
    const html = renderMcpAppView(getMcpAppView("build-pick-list"));

    assert.match(html, /<title>Build pick list<\/title>/);
    assert.equal(html.match(/<script type="module">/g)?.length, 3);
    assert.ok(html.indexOf("globalThis.OsoMcpView =") < html.indexOf("globalThis.OsoBuildPickList ="));
    assert.match(html, /"assemble_build_designator"/);
  });

  test("a started build is grouped by part, then location, then unit, with one tick per designator", () => {
    const parts = view.pickParts({ pickList, assemblyList });

    assert.deepEqual(
      plain(parts).map((part) => [part.catalogNumber, part.placed, part.total]),
      [
        ["CAP-100N", 0, 2],
        ["RES-10K", 1, 4]
      ]
    );

    const [, resistorPart] = plain(parts);

    assert.deepEqual(
      resistorPart.locations.map((location) => [location.locationPath, location.placed, location.total]),
      [
        ["Shelf A / Bin 1", 0, 2],
        ["Shelf A / Drawer 5", 1, 2]
      ]
    );
    assert.deepEqual(resistorPart.locations[1].units, [
      { unitIndex: 1, designators: [{ assignmentId: "r1-1", designator: "R1", assembled: true }] },
      { unitIndex: 2, designators: [{ assignmentId: "r1-2", designator: "R1", assembled: false }] }
    ]);
    assert.deepEqual(plain(view.progress(parts)), { placed: 1, total: 6 });
  });

  test("without designators the pick list's own quantities show, the same progress", () => {
    const parts = view.pickParts({ pickList });

    assert.deepEqual(plain(view.progress(parts)), { placed: 1, total: 6 });
    assert.ok(parts.every((part) => part.locations.every((location) => location.units === null && location.designators === null)));
  });

  test("a build being allocated names the designators of the lines allocating each part there", () => {
    const allocating = { ...pickList, state: "ALLOCATING" };
    const buildLines = [
      { designators: "R1, R2", allocations: [{ part: { id: "r" }, sourceLocation: drawer }, { part: { id: "r" }, sourceLocation: bin }] },
      { designators: "C1", allocations: [{ part: { id: "c" }, sourceLocation: drawer }] },
      { designators: "R9", allocations: [{ part: { id: "r" }, sourceLocation: null }] }
    ];
    const parts = plain(view.pickParts({ pickList: allocating, buildLines }));

    assert.deepEqual(
      parts.flatMap((part) => part.locations.map((location) => [part.catalogNumber, location.locationPath, location.designators])),
      [
        ["CAP-100N", "Shelf A / Drawer 5", "C1"],
        ["RES-10K", "Shelf A / Bin 1", "R1, R2"],
        ["RES-10K", "Shelf A / Drawer 5", "R1, R2"]
      ]
    );
    assert.equal(view.canTick("ALLOCATING"), false);
    assert.equal(view.canTick("STARTED"), true);
    assert.equal(view.canTick("IN_PROGRESS"), true);
    assert.equal(view.canTick("COMPLETED"), false);
  });

  test("a tick sends exactly the build and the designator, and marks only that one placed", () => {
    assert.deepEqual(plain(view.assembleArguments({ buildId: "build", assignmentId: "r2-2" })), {
      ok: true,
      arguments: { buildId: "build", assignmentId: "r2-2" }
    });
    assert.equal(view.assembleArguments({ buildId: "build" }).ok, false);
    assert.equal(view.assembleArguments({ assignmentId: "r2-2" }).ok, false);

    const after = view.markAssembled(assemblyList, "r2-2");

    assert.deepEqual(
      after.units.flatMap((unit) => unit.entries.filter((e) => e.assembled).map((e) => e.assignmentId)),
      ["r1-1", "r2-2"]
    );
    // The list it was given is left as it was.
    assert.equal(assemblyList.units[1].entries[2].assembled, false);
    assert.deepEqual(plain(view.progress(view.pickParts({ pickList, assemblyList: after }))), { placed: 2, total: 6 });
  });

  test("an error result's code is read, and only a pick list is shown", () => {
    const refusal = {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ error: { code: "designator-already-assembled", message: "…" } }) }]
    };

    assert.equal(view.errorCode(refusal), "designator-already-assembled");
    assert.equal(view.errorCode({ isError: true, content: [{ type: "text", text: "plain" }] }), null);
    assert.equal(view.errorCode({ content: [] }), null);
    assert.equal(view.isPickList(pickList), true);
    assert.equal(view.isPickList({ id: "x" }), false);
    assert.equal(view.isPickList(null), false);
  });
});

type ReceiveRow = {
  itemId: string;
  partId: string | null;
  catalogNumber: string | null;
  description: string | null;
  ordered: string;
  received: string;
  open: string;
  quantity: string;
  gone: string;
  locationId: string | null;
  records: "EACH" | "ONE" | null;
  addsTo: string | null;
  selected: boolean;
};
type ReceiveOrderItem = {
  id: string;
  partId: string | null;
  partCatalogNumber: string | null;
  partDescription: string | null;
  manufacturerName: string | null;
  description: string | null;
  quantity: string;
  receivedQuantity: string;
  outstandingQuantity: string;
  partDefaultLocationId: string | null;
  isEquipment?: boolean;
  equipmentId?: string | null;
  equipmentName?: string | null;
};
type ReceiveLocation = { id: string; path: string; isAssignable: boolean; isArchived: boolean };
type PurchaseOrderReceive = {
  canReceive: (status: string) => boolean;
  isQuantity: (text: string) => boolean;
  subtract: (a: string, b: string) => string;
  locationChoices: (locations: ReceiveLocation[]) => ReceiveLocation[];
  openRows: (
    order: { items: ReceiveOrderItem[] },
    places?: { choices?: ReceiveLocation[]; defaultLocationId?: string | null }
  ) => ReceiveRow[];
  isOverDelivery: (row: ReceiveRow) => boolean;
  receiveArguments: (input: { orderId: string; row: ReceiveRow; timeZone?: string; receivedAt?: string; requestId?: string }) =>
    | { ok: true; arguments: Record<string, unknown> }
    | { ok: false; error: string };
  isPurchaseOrder: (value: unknown) => boolean;
};

function loadPurchaseOrderReceive(): PurchaseOrderReceive {
  const context = vm.createContext({});

  vm.runInContext(readFileSync(path.join(APPS_DIRECTORY, "runtime.js"), "utf8"), context);
  vm.runInContext(readFileSync(path.join(APPS_DIRECTORY, "purchase-order-receive.js"), "utf8"), context);

  return (context as { OsoPurchaseOrderReceive: PurchaseOrderReceive }).OsoPurchaseOrderReceive;
}

describe("MCP App purchase order receiving view (#356)", () => {
  const view = loadPurchaseOrderReceive();
  const shelf = { id: "shelf", path: "Cabinet / Shelf", isAssignable: true, isArchived: false };
  const drawer = { id: "drawer", path: "Cabinet / Drawer", isAssignable: true, isArchived: false };
  const cabinet = { id: "cabinet", path: "Cabinet", isAssignable: false, isArchived: false };
  const old = { id: "old", path: "Old box", isAssignable: true, isArchived: true };
  const item = (id: string, data: Partial<ReceiveOrderItem>): ReceiveOrderItem => ({
    id,
    partId: `part-${id}`,
    partCatalogNumber: `CAT-${id}`,
    partDescription: null,
    manufacturerName: "Maker",
    description: null,
    quantity: "10",
    receivedQuantity: "0",
    outstandingQuantity: "10",
    partDefaultLocationId: null,
    ...data
  });
  const order = {
    id: "order",
    status: "ORDERED",
    items: [
      item("a", { partDefaultLocationId: "drawer" }),
      item("b", { quantity: "4", receivedQuantity: "4", outstandingQuantity: "0" }),
      item("c", {
        quantity: "2.5",
        receivedQuantity: "0.75",
        outstandingQuantity: "1.75",
        partDefaultLocationId: "old"
      }),
      item("d", {
        partId: null,
        partCatalogNumber: null,
        manufacturerName: null,
        description: "Shipping box",
        quantity: "1",
        outstandingQuantity: "1"
      })
    ]
  };

  test("the page is one self-contained document with the view's script last", () => {
    const html = renderMcpAppView(getMcpAppView("purchase-order-receive"));

    assert.match(html, /<title>Receive a purchase order<\/title>/);
    assert.equal(html.match(/<script type="module">/g)?.length, 3);
    assert.ok(html.indexOf("globalThis.OsoMcpView =") < html.indexOf("globalThis.OsoPurchaseOrderReceive ="));
    assert.match(html, /"receive_purchase_order_items"/);
  });

  test("open lines only, each starting at what is open, none ticked", () => {
    const choices = view.locationChoices([shelf, cabinet, old, drawer]);

    assert.deepEqual(plain(choices).map((location) => location.id), ["drawer", "shelf"], "stock-taking, not archived, by path");

    const rows = view.openRows(order, { choices, defaultLocationId: "shelf" });

    assert.deepEqual(
      plain(rows).map((row) => [row.itemId, row.open, row.quantity, row.locationId, row.selected]),
      [
        ["a", "10", "10", "drawer", false],
        ["c", "1.75", "1.75", "shelf", false],
        ["d", "1", "1", null, false]
      ],
      "the part's default location, else the workspace's when the part's cannot take stock; none for free text"
    );
    assert.deepEqual(
      plain(view.openRows(order, { choices, defaultLocationId: "cabinet" })).map((row) => row.locationId),
      ["drawer", null, null],
      "no preselection that cannot take stock"
    );
  });

  test("an item received in full is open again for the replacements it waits for (#423)", () => {
    const [row] = view.openRows({ items: [item("e", { receivedQuantity: "10", outstandingQuantity: "2" })] });

    assert.deepEqual(plain([row.received, row.open, row.quantity]), ["10", "2", "2"]);
    assert.equal(view.isOverDelivery({ ...row, quantity: "2" }), false);
    assert.equal(view.isOverDelivery({ ...row, quantity: "3" }), true);
  });

  test("equipment goes to a location or to none, as a record for each piece or as one; more of a record does not (#895)", () => {
    const bought = { partId: null, partCatalogNumber: null, manufacturerName: null, isEquipment: true };
    const items = [
      item("f", { ...bought, description: "Scope", outstandingQuantity: "2" }),
      item("g", { ...bought, description: "Probes", equipmentId: "equipment-1", equipmentName: "Probe" })
    ];
    const [device, more] = view.openRows({ items }, { choices: [drawer], defaultLocationId: "drawer" });
    const send = (row: ReceiveRow) => {
      const request = view.receiveArguments({ orderId: "order", row });
      return request.ok && plain(request.arguments.items);
    };

    assert.deepEqual(plain([device.locationId, device.records, more.locationId, more.addsTo]), ["drawer", "EACH", null, "Probe"]);
    assert.deepEqual(send(device), [{ itemId: "f", quantity: "2", locationId: "drawer" }]);
    assert.deepEqual(send({ ...device, locationId: null }), [{ itemId: "f", quantity: "2", locationId: null }]);
    assert.deepEqual(send({ ...device, records: "ONE" }), [
      { itemId: "f", quantity: "2", locationId: "drawer", equipment: { records: "ONE" } }
    ]);
    assert.deepEqual(send(more), [{ itemId: "g", quantity: "10", locationId: null }]);
  });

  test("a receipt sends exactly the line, quantity and location shown", () => {
    const [row] = view.openRows(order, { choices: [drawer] });

    assert.deepEqual(
      plain(view.receiveArguments({ orderId: "order", row: { ...row, quantity: " 3.5 " }, timeZone: "Europe/Warsaw", requestId: "r1" })),
      {
        ok: true,
        arguments: {
          orderId: "order",
          items: [{ itemId: "a", quantity: "3.5", locationId: "drawer" }],
          timeZone: "Europe/Warsaw",
          requestId: "r1"
        }
      }
    );

    const freeText = view.openRows(order).find((candidate) => candidate.itemId === "d")!;

    assert.deepEqual(
      plain(view.receiveArguments({ orderId: "order", row: { ...freeText, locationId: "drawer" } })),
      { ok: true, arguments: { orderId: "order", items: [{ itemId: "d", quantity: "1", locationId: null }] } },
      "a free-text line books no stock, so it goes to no location"
    );
  });

  test("nothing is sent without a quantity greater than zero or a part line's location", () => {
    const [row] = view.openRows(order);

    for (const quantity of ["", "0", "0.000", "-1", "1e3", "abc", "1,5"]) {
      assert.equal(view.receiveArguments({ orderId: "order", row: { ...row, locationId: "drawer", quantity } }).ok, false, quantity);
    }

    assert.deepEqual(plain(view.receiveArguments({ orderId: "order", row })), { ok: false, error: "Choose a location." });

    // The date field's text is the user's own time; left empty, nothing is sent and it is now (#788).
    const dated = (receivedAt: string) =>
      plain(view.receiveArguments({ orderId: "order", row: { ...row, locationId: "drawer" }, receivedAt })) as {
        ok: boolean;
        arguments?: { receivedAt?: string };
      };
    assert.equal(dated("2024-03-05T10:30").arguments?.receivedAt, new Date(2024, 2, 5, 10, 30).toISOString());
    assert.equal("receivedAt" in (dated("").arguments ?? {}), false);
    assert.equal(dated("yesterday").ok, false);
  });

  test("of a past delivery, pieces can be gone, and need no location when all of them are (#789)", () => {
    const [row] = view.openRows(order);
    const send = (change: Partial<ReceiveRow>, receivedAt = "2024-03-05T10:30") =>
      plain(view.receiveArguments({ orderId: "order", row: { ...row, quantity: "4", ...change }, receivedAt })) as {
        ok: boolean;
        arguments?: { items: unknown[] };
      };

    assert.deepEqual(send({ gone: "3", locationId: "drawer" }).arguments?.items, [
      { itemId: "a", quantity: "4", goneQuantity: "3", locationId: "drawer" }
    ]);
    assert.deepEqual(send({ gone: "4.0" }).arguments?.items, [{ itemId: "a", quantity: "4", goneQuantity: "4.0", locationId: null }]);
    assert.equal(send({ gone: "3" }).ok, false, "one comes in, and has to go somewhere");
    assert.equal(send({ gone: "5", locationId: "drawer" }).ok, false);
    assert.equal(send({ gone: "-1", locationId: "drawer" }).ok, false);
    // Without a past date the field is not shown, so what was typed there before is not sent.
    assert.deepEqual(send({ gone: "3", locationId: "drawer" }, "").arguments?.items, [
      { itemId: "a", quantity: "4", locationId: "drawer" }
    ]);
  });

  test("more than is open is flagged as an over-delivery, which the tool allows", () => {
    const [row] = view.openRows(order);

    assert.equal(view.isOverDelivery({ ...row, quantity: "10" }), false);
    assert.equal(view.isOverDelivery({ ...row, quantity: "10.01" }), true);
    assert.equal(view.subtract("2.5", "0.75"), "1.75");
    assert.equal(view.subtract("1", "3"), "0");
    assert.equal(view.subtract("10", "10.000"), "0");
  });

  test("only an ordered order can be received, and only an order is shown", () => {
    assert.equal(view.canReceive("ORDERED"), true);

    for (const status of ["DRAFT", "RECEIVED", "CLOSED", "CANCELLED"]) {
      assert.equal(view.canReceive(status), false, status);
    }

    assert.equal(view.isPurchaseOrder(order), true);
    assert.equal(view.isPurchaseOrder({ id: "x" }), false);
    assert.equal(view.isQuantity("0.5"), true);
  });
});

describe("MCP App runtime", () => {
  const runtime = loadRuntime();

  test("numbers sent as decimal strings compare as numbers, empty values last", () => {
    assert.ok(runtime.compareValues("9", "10", "number") < 0);
    assert.ok(runtime.compareValues("0.5", "-1", "number") > 0);
    assert.ok(runtime.compareValues(null, "0", "number") > 0);
    assert.ok(runtime.compareValues("0", null, "number") < 0);
    assert.equal(runtime.compareValues(null, null, "number"), 0);
    assert.equal(runtime.toNumber("12.50"), 12.5);
    assert.equal(runtime.toNumber("abc"), null);
    assert.equal(runtime.toNumber(""), null);
  });

  test("text compares case-insensitively and naturally", () => {
    assert.ok(runtime.compareValues("R2", "R10") < 0);
    assert.equal(runtime.compareValues("acme", "ACME"), 0);
    assert.ok(runtime.compareValues("", "a") > 0);
  });

  test("sorting keeps empty values last in both directions and ties in their order", () => {
    const rows = [
      { id: "a", stock: "5" },
      { id: "b", stock: null },
      { id: "c", stock: "10" },
      { id: "d", stock: "5" }
    ];
    const column: Column = { key: "stock", kind: "number", value: (row) => row.stock };
    const ids = (sorted: Row[]) => Array.from(sorted, (row) => row.id);

    assert.deepEqual(ids(runtime.sortRows(rows, column, "asc")), ["a", "d", "c", "b"]);
    assert.deepEqual(ids(runtime.sortRows(rows, column, "desc")), ["c", "a", "d", "b"]);
    assert.deepEqual(ids(runtime.sortRows(rows, null)), ["a", "b", "c", "d"]);
    assert.deepEqual(ids(rows), ["a", "b", "c", "d"], "the input is not changed");
  });

  test("filtering needs every word somewhere in the row's fields", () => {
    const rows = [
      { id: "1", mfr: "Yageo", number: "RC0603-10K", description: "Resistor" },
      { id: "2", mfr: "Murata", number: "GRM188", description: null }
    ];
    const fields = (row: Row) => [row.mfr, row.number, row.description];
    const ids = (filtered: Row[]) => Array.from(filtered, (row) => row.id);

    assert.deepEqual(ids(runtime.filterRows(rows, "yageo 10k", fields)), ["1"]);
    assert.deepEqual(ids(runtime.filterRows(rows, "  ", fields)), ["1", "2"]);
    assert.deepEqual(ids(runtime.filterRows(rows, "grm resistor", fields)), []);
  });

  test("a tool's error result gives its message", () => {
    assert.equal(runtime.resultError({ content: [] }), null);
    assert.equal(
      runtime.resultError({
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: { code: "x", message: "Denied." } }) }]
      }),
      "Denied."
    );
    assert.equal(runtime.resultError({ isError: true, content: [{ type: "text", text: "plain" }] }), "plain");
    assert.equal(runtime.resultError({ isError: true }), "The call failed.");
  });
});
