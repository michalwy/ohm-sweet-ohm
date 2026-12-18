/**
 * The MCP App views the server offers (#355, ADR 0033): interactive HTML views a host that supports
 * MCP Apps renders in the conversation, in place of (or beside) a tool's result.
 *
 * A view is a `ui://` resource. A tool points at it with `_meta.ui.resourceUri` in `tools/list`; a
 * host that supports MCP Apps reads the resource with `resources/read`, renders it in a sandboxed
 * frame and hands it the tool's input and result. A host without MCP Apps ignores the `_meta` and
 * gets the tool's ordinary result, which a view never changes.
 *
 * A view shows a tool's result, and anything more it loads or changes goes through the server's
 * tools, called through the host as the connection's caller, with the permissions that caller has.
 * A view adds no operation the tools lack. Views are read-only unless their issue records the
 * owner's decision otherwise: the design shortage view (#359) adds to a shopping list, the build
 * pick list view (#360) assembles the designators the user ticks, and the purchase order receiving
 * view (#356) receives the lines the user chose, and nothing else.
 *
 * To add a view: write its script next to this file (`<name>.js`, in the shape `parts-table.js`
 * has), add an entry here, and name it as `view` in the tool's `defineMcpTool` (`tools.ts`).
 * Pure, so the unit tests can load it.
 */

export type McpAppViewName = "parts-table" | "design-shortage" | "build-pick-list" | "purchase-order-receive";

export type McpAppView = {
  name: McpAppViewName;
  /** The resource's address; stable once released, like a tool name. */
  uri: string;
  /** Shown by hosts that list resources. */
  title: string;
  description: string;
  /** The view's script, a file in `src/server/mcp/apps/`, run after the shared runtime. */
  script: string;
};

const URI_PREFIX = "ui://ohm-sweet-ohm/";

/** In the order their tools come in `tools.ts`, which is the order `resources/list` answers them in. */
export const mcpAppViews: readonly McpAppView[] = [
  {
    name: "parts-table",
    uri: `${URI_PREFIX}parts-table`,
    title: "Parts and stock",
    description:
      "An interactive, read-only table of the parts list_parts returned, with their stock: filter, sort, load more and open a part in OhmSweetOhm.",
    script: "parts-table.js"
  },
  {
    name: "build-pick-list",
    uri: `${URI_PREFIX}build-pick-list`,
    title: "Build pick list",
    description:
      "What get_build_pick_list returned for a build, grouped by part: per storage location the quantity to pick and the designators it goes to, with placed-of-total progress per part and for the build. Ticking a designator of a started build assembles it, as assemble_build_designator does.",
    script: "build-pick-list.js"
  },
  {
    name: "design-shortage",
    uri: `${URI_PREFIX}design-shortage`,
    title: "Design shortage",
    description:
      "What analyze_shortage found missing to build a design revision: per BOM line required, available, incoming and short quantities, and what to buy, with each item's substitutes and their stock. Each item can be added to a shopping list, at a chosen quantity and as a chosen substitute.",
    script: "design-shortage.js"
  },
  {
    name: "purchase-order-receive",
    uri: `${URI_PREFIX}purchase-order-receive`,
    title: "Receive a purchase order",
    description:
      "What get_purchase_order returned for an order: every open line with its ordered, received and open quantity, and the quantity and storage location it would be received with, each editable. Receive receives the lines the user ticked, as receive_purchase_order_items does, and shows each line's result.",
    script: "purchase-order-receive.js"
  }
];

export function getMcpAppView(name: McpAppViewName): McpAppView {
  const view = mcpAppViews.find((candidate) => candidate.name === name);

  if (!view) {
    throw new Error(`Unknown MCP App view: ${name}`);
  }

  return view;
}

export function findMcpAppViewByUri(uri: string): McpAppView | undefined {
  return mcpAppViews.find((view) => view.uri === uri);
}
