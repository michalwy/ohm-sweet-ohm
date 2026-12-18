# ADR 0033 — MCP App views: interactive views in the conversation

**Status:** Accepted
**Date:** 2026-12-16
**Amends:** [ADR 0032](0032-mcp-sdk-v2-and-workspace-scope.md) (§ 6, "MCP Apps start with one pilot")

Built by #355, the pilot the owner chose on 2026-12-16 ("MCP App: a pilot on the table of parts and
stock, read-only": "Ok"). A statement marked **(reading)** is this ADR's own: the most reasonable
way to carry the decision out where the owner did not speak. The owner has since decided that three
more views follow on the same plumbing (#356, #359, #360), so it is built to be reused.

## Context

An MCP tool returns text and structured data. For many rows — a parts list with its stock — that is
awkward in a conversation. **MCP Apps** (the MCP Apps extension, specification 2026-01-26, SDK
`@modelcontextprotocol/ext-apps` 2.x for the SDK's second generation) let a server ship an HTML view
as a `ui://` resource that a tool points at; a host that supports the extension renders it in a
sandboxed frame, hands it the tool's input and result, and lets it call the server's tools and open
links through the host. A host without the extension ignores the pointer.

The app is desktop-only, and a view is a second user interface to maintain, so the pilot must stay
small and the plumbing must not add a build step, a public endpoint or an instance address.

## Decision

### 1. Where views live and how a tool points at one

- A view is an entry in `src/server/mcp/apps/views.ts` (`McpAppView`: name, `ui://ohm-sweet-ohm/<name>`
  address, title, description, script) and a script file next to it. Its address is stable once
  released, like a tool name.
- A tool names its view as `defineMcpTool(…, { view })` (`tools.ts`). Its `tools/list` entry then
  carries `_meta.ui.resourceUri` and the same address under the flat key `ui/resourceUri` that
  earlier hosts read — exactly what the SDK's `registerAppTool` writes. The server keeps its own
  low-level `Server` and dispatch (ADR 0032 § 4), so it writes the field itself.
- The server declares the `resources` capability and answers `resources/list` (the views of the
  offered tools), `resources/templates/list` (none) and `resources/read` (the view's page, MIME type
  `text/html;profile=mcp-app`). An unknown address is the SDK's resource-not-found error.
- **A tool's result never changes for a view** (#355: "a client without MCP Apps keeps getting the
  tool's ordinary result, unchanged"). The view reads the same `structuredContent` every client gets.
- **The pointer is sent to every client (reading).** A 2025-era client declares its capabilities only
  in `initialize`, which a stateless server never sees again, so the server cannot tell later which
  client supports the extension; the SDK's own helper sends it unconditionally too, and hosts without
  the extension ignore `_meta`.

### 2. The page: one self-contained document

`renderMcpAppView` (`viewDocument.ts`) builds one HTML page with everything inline:

1. the shared styles, `runtime.css`: the host's style variables with fallbacks, a transparent
   background, desktop layout;
2. the SDK's browser client: ext-apps' prebuilt `app-with-deps` bundle, read from the installed
   package so it is always the pinned version. Its single trailing `export { … }` is replaced by
   `globalThis.OsoMcpApps = { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables }`,
   because one inline module cannot import from another. A bundle without that shape, or without one
   of those names, fails the unit tests (`tests/unit/mcpAppViews.test.ts`), not the view in a
   conversation;
3. the shared runtime, `runtime.js` (`globalThis.OsoMcpView`): the host connection with the theme,
   colours and fonts applied, the call's arguments, tool calls that keep the call's `workspace`
   argument, links, a sortable table, sorting and filtering helpers;
4. the view's own script.

Scripts are inline module scripts, which run in document order. Script text is escaped so it cannot
close its element. No build step and no bundler: the files are read at request time from
`src/server/mcp/apps/` and `node_modules` under the working directory, as the plugin's skills are,
and the container image ships both.

**Size (reading).** The page is about 535 KB, almost all of it the SDK bundle (about 130 KB
gzipped). Accepted for the pilot: it is fetched once per rendered view and holds nothing per caller.
If it ever matters, a bundler step that tree-shakes the SDK is the remedy, not a CDN.

### 3. What the page asks of the host

The resource's `_meta.ui` is `{ prefersBorder: false, csp: { resourceDomains: ["https://assets.claude.ai"] } }`:
no border of the host's own, and the host's font origin so its `@font-face` rules can load. Nothing
else is loaded from anywhere, so no instance address is needed.

**No `ui.domain` (reading).** The field opts a view into a stable sandbox origin, which only a view
running its own sign-in or calling its own server directly needs. In Claude its value must match a
hash of the connector's exact address or the view does not render at all, so setting it would add a
way to fail and no benefit. A later view that needs it computes it from the public URL setting
(`getOAuthBaseUrl()`), never from a committed address (#355's decision).

### 4. Read-only by construction (the pilot; see § 6 for the view that writes)

A view shows a tool's result. Anything more it loads comes from calling the server's tools through
the host, as the connection's caller, in the call's own workspace, with that caller's permissions and
the connection's scope — the same checks as any tool call. A view adds no operation the tools lack
(#355). The pilot calls only `list_parts` again, with the call's arguments and the next page's cursor.

### 5. The pilot: parts and stock

`list_parts` → `ui://ohm-sweet-ohm/parts-table`: manufacturer, catalog number (opens the part in the
app through the host, from the record's `url`, #354), description, value, category, default location,
in stock, available, on order. Filter the loaded parts by text and by stock (all, in stock, out of
stock), sort by any column, load the call's next page. "Available" is the tool's: in stock minus
reserved; incoming stock is shown apart, as "On order", never as available.

### 6. The design shortage view (#359)

`analyze_shortage` → `ui://ohm-sweet-ohm/design-shortage`, the second view and the first that changes
data — by the owner's decision recorded in #359: it adds to a shopping list, and nothing else.

- **What it shows** is the tool's result, as the app's shortage panel shows it: the panel's verdict;
  per BOM line required, available (on hand only), incoming, short now and short after delivery (the
  owner, 2026-12-16, #364); the procurement items ("To buy") at the tool's quantity, after delivery.
- **Substitutes and their stock**: an item's substitutes are the tool's `candidates`; their stock
  comes from `get_part`, called through the host when the user opens an item's **Stock**. The
  analysis' output is not extended for the view (§ 1).
- **Adding** calls `add_shopping_list_items` — the tool behind the app's own "Create shopping list"
  dialog — with exactly one item: the part chosen (the suggested one or one of its candidates) and
  the quantity typed. The tool's rules apply (merge into an existing line, quantity format,
  permissions, the connection's scope and access); the view checks only that a list, a part and a
  quantity are given. The lists to add to come from `list_shopping_lists`.
- **(reading)** Not `add_shortage_to_shopping_list`, although it validates substitutes: it re-runs
  the analysis and adds every item not overridden, so adding one line means zeroing all others by
  part id — an item that appears between the view's analysis and the click would be added unasked.
  The view offers only the analysis' own candidates, so no substitute outside them can be sent.
- **(reading)** The view creates no shopping list: creating one is a change the issue does not name.
  With no list, it says to create one and offers **Reload lists**.
- The view's pure part (`OsoDesignShortage`: the rows, the add call's arguments, the verdict) runs
  without a page, so the unit and integration suites run the view's own code for what it sends.

### 7. The build pick list view (#360)

`get_build_pick_list` → `ui://ohm-sweet-ohm/build-pick-list`, a checklist to work through while
assembling, by the owner's decision recorded in #360.

- **What it shows** is the tool's pick list regrouped **by part** (#360: "grouped by part"): per
  part its locations, the quantity to pick at each and the designators it goes to, per physical
  unit when the build makes more than one; placed of total per part and for the build.
- **Designators** are not in the pick list's result, which the view does not extend (§ 1). It reads
  them through the host: `get_build_assembly_list` for a started build (one entry per designator and
  unit, with the assignment id), `get_build`'s lines for a build being allocated (the designators of
  the lines allocating that part from that location — text only, nothing to tick).
- **A tick is recorded** through `assemble_build_designator`, the tool behind the app's own
  **Assemble** on a build's designator — #360's "the existing build tools … have a place for it".
  It has that tool's effects and no other: the part is issued from its source location, the
  reservation released, the last one completes the build. **(reading)** Placing a designator is
  assembling it: the app has no other per-designator record, and a session-only tick would be lost
  when the view loads again (Claude's design guidelines: "store on your server anything that you
  need to keep"). The view adds no build state and no confirmation of its own; it says before the
  first tick that a tick takes stock and cannot be undone, as an assembled designator cannot.
- **(reading)** A tick answered `designator-already-assembled` (assembled meanwhile in the app or by
  another call) is shown as placed: that is what the tick asserts, and nothing was issued twice.
- **(reading)** Only `get_build_pick_list` points at the view. `get_build_assembly_list` lists the
  same designators per unit, but #360 names the pick-list tool, and a second pointer would mean a
  second result shape for one view.
- **(reading)** No **Assemble whole unit** in the view: #360 asks for a tick per designator.
- The view's pure part (`OsoBuildPickList`: grouping, progress, the assemble call's arguments) runs
  without a page; the integration suite runs it against a real started build.

### 8. The purchase order receiving view (#356)

`get_purchase_order` → `ui://ohm-sweet-ohm/purchase-order-receive`, a receiving form, by the owner's
decision recorded in #356 (2026-12-16: "receive PO" is one of the three further views).

- **What it shows** is the tool's order, as the app's **Receive items** dialog shows it: the open
  lines (ordered minus received), each with a quantity (the open quantity) and a location. The
  location is preselected as the dialog does: the part's default location, else the workspace's
  default location (`get_workspace`); the choices are `list_locations`' assignable, unarchived
  locations, by path. A free-text line has no location, as in the dialog.
- **Receiving** calls `receive_purchase_order_items`, the tool behind the dialog, with exactly the
  lines, quantities and locations the form shows when **Receive** is pressed, and the browser's
  time zone (the receipt day, as the dialog sends it). The tool's rules apply (over-delivery,
  divisible quantities, archived locations, the receipt day's exchange rate, permissions, the
  connection's scope and access); the view checks only that a ticked line has a quantity above
  zero and, for a part, a location. Then it reads `get_purchase_order` again.
- **(reading)** Only **ticked** lines are received; changing a line's quantity or location ticks it,
  and a header box ticks every line. The dialog receives every line with a quantity, but a form
  prefilled with every open quantity would receive the whole order on one click; in the
  conversation the user says what arrived.
- **(reading)** **One call per ticked line**, each with its own `requestId`, so every line shows its
  own result (received, an over-delivery, or the refusal) and a refused line does not hold back the
  others. The tool is all or nothing per call; the dialog's all-or-nothing save is kept per line.
  The id makes a line's retry by the host safe; a press of **Receive** again sends a new one.
- **(reading)** No exchange-rate field: a missing rate is the tool's error, shown on the line; where
  the host answers elicitation, the server asks for it (ADR 0044) as for any call.
- **(reading)** Only an **Ordered** order can be received, as the tool allows; any other status is
  shown with nothing to tick.
- **(reading)** Only `get_purchase_order` points at the view: `receive_purchase_order_items` returns
  the receipt, not the order, and `list_purchase_orders` lists many orders.
- The view's pure part (`OsoPurchaseOrderReceive`: open lines, preselection, the receive call's
  arguments) runs without a page; the integration suite runs it against a real ordered order and
  receives through the tool what the form would send.

## Rejected

- **Loading the SDK from a CDN** (Claude's quickstart does): a third party in the view's supply chain
  and a CSP entry, for a pilot that can inline it.
- **Serving the SDK from the instance's own address**: the CSP would need the instance's public
  origin, and the view would depend on the tunnel answering the sandbox.
- **Hand-writing the host protocol in the view** instead of the SDK: smaller, but a second
  implementation of a protocol that still moves (Claude's display modes and app tools).
- **A bundler (Vite single-file, esbuild) build step**: the right answer once there are several large
  views; not for one table.
- **Sending the pointer only to clients that declare the extension**: impossible for 2025-era
  stateless clients (§ 1), and a host may well connect as one.

## Consequences

- Adding a view (#356, #359, #360) is a `views.ts` entry, a script using `OsoMcpView`, and `view` on
  its tool. Views that change data need their own decision: the pilot's "read-only" is the pilot's
  (#359's decision: the shortage view adds to a shopping list, § 6; #360's: the pick list view
  assembles ticked designators, § 7; #356's: the receiving view receives ticked lines, § 8).
- A host that supports MCP Apps shows the table; every other client sees no change, except the
  `resources` capability and the tool's `_meta` in `tools/list` (`tests/integration/records/`).
- An ext-apps update that changes the bundle's shape fails the unit tests.
- The owner checks after a release that the view renders in Claude for his connector, and decides
  whether the further views are worth their maintenance.

## External facts, checked on 2026-12-16

- npm: `@modelcontextprotocol/ext-apps` 2.1.0 (2026-10-27), peer `@modelcontextprotocol/server` and
  `client` `^2.0.0`; its README: wire protocol unchanged between 1.x and 2.x; specification 2026-01-26
  stable.
- Claude's documentation: <https://claude.com/docs/connectors/building/mcp-apps/getting-started.md>,
  `quickstart.md`, `troubleshooting.md` (`ui.domain` validation; results over about 150,000 characters
  are not handed to the view), `design-guidelines.md`, `transparent-theming.md`, `display-modes.md`
  (without `availableDisplayModes`, Claude offers inline and full screen).
- Differences from what #355's report expected: Claude's quickstart now pairs a 1.x SDK with the 1.x
  MCP SDK; this server is on the 2.x line, so it uses ext-apps 2.x.
- Re-checked for #359 the same day: ext-apps 2.1.0 is still the newest release (npm's `latest`
  tag still names 2.0.4); Claude's quickstart still uses ext-apps 1.7.5 and `callServerTool`; its
  design guidelines list "confirming or executing a prepared action, such as … Save" among what a
  view does itself, which is what the shortage view's **Add** is. No difference that changes § 1–5.
- Re-checked for #360 the same day: ext-apps 2.1.0 is still the newest release. The design
  guidelines name **"Mark complete"** among the prepared actions a view executes itself, and say a
  view starts again from its HTML when it loads again, so anything to keep is stored on the server —
  why a tick is recorded by a tool (§ 7). They advise visible controls over menus, so the pick list
  view's filter is a pair of buttons, not a select. No difference that changes § 1–6.
- Re-checked for #356 on 2026-12-18: ext-apps **2.2.0** was released on 2026-12-16 (npm's `latest`
  tag now names it); this server stays on the pinned 2.1.0, whose bundle the unit tests check, and
  moving to 2.2.0 is a dependency update of its own (its release notes were not read for this
  view). The receiving view uses only what the other views use (`callServerTool`, `openLink`, the
  tool result). No difference that changes § 1–7.
