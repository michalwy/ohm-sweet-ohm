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
