import { readFileSync } from "node:fs";
import path from "node:path";

import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";

import type { McpAppView } from "./views";

/**
 * The HTML document of an MCP App view (#355, ADR 0033): one self-contained page, so the view
 * loads nothing from anywhere and needs no address of the instance.
 *
 * The page carries the shared styles (`runtime.css`) and, in order, as inline module scripts
 * (which run in document order):
 *
 * 1. the MCP Apps SDK's browser client — `@modelcontextprotocol/ext-apps`' prebuilt
 *    `app-with-deps` bundle, read from the installed package, so it is always the version
 *    `package.json` pins. The bundle is an ES module ending in one `export { … }` statement; that
 *    statement is replaced by an assignment of the names the runtime needs to
 *    `globalThis.OsoMcpApps`, because one inline module cannot import from another;
 * 2. the shared runtime, `runtime.js` (`globalThis.OsoMcpView`): the host connection, the theme,
 *    tool calls with the caller's workspace, links, the table;
 * 3. the view's own script.
 *
 * Files are read from `src/server/mcp/apps/` and `node_modules` under the working directory, as
 * the plugin's skills are (`pluginArchive.ts`): the container image ships both.
 */

export const MCP_APP_MIME_TYPE = RESOURCE_MIME_TYPE;

/** The SDK names the runtime uses. Missing from the bundle → the document cannot be built. */
export const SDK_EXPORTS = [
  "App",
  "applyDocumentTheme",
  "applyHostFonts",
  "applyHostStyleVariables"
] as const;

const APPS_DIRECTORY = path.join(process.cwd(), "src", "server", "mcp", "apps");
const SDK_BUNDLE = path.join(
  process.cwd(),
  "node_modules",
  "@modelcontextprotocol",
  "ext-apps",
  "dist",
  "src",
  "app-with-deps.js"
);

/**
 * The resource's `_meta.ui` (MCP Apps specification 2026-01-26, Claude's documentation as read on
 * 2026-12-16):
 *
 * - `prefersBorder: false`: the view paints no background and blends into the conversation.
 * - `csp.resourceDomains`: only the host's own font origin, so the host's `@font-face` rules
 *   (`applyHostFonts`) can load. Everything else the view needs is inline.
 * - No `domain`: the view needs no stable sandbox origin (it runs no sign-in of its own), and in
 *   Claude a `domain` that does not match the connector's exact address stops the view from
 *   rendering.
 */
export const MCP_APP_RESOURCE_META = {
  ui: {
    prefersBorder: false,
    csp: { resourceDomains: ["https://assets.claude.ai"] }
  }
} as const;

/**
 * The SDK bundle with its trailing `export { local as Exported, … }` replaced by a frozen
 * `globalThis.OsoMcpApps` holding the names in `SDK_EXPORTS`. Throws when the bundle no longer has
 * that shape, so an SDK update that changes it fails the tests, not the view in a conversation.
 */
export function exposeSdkBundle(source: string, names: readonly string[] = SDK_EXPORTS): string {
  const match = /export\s*\{([^{}]*)\}\s*;?\s*$/.exec(source);

  if (!match) {
    throw new Error("The MCP Apps SDK bundle does not end in one export statement.");
  }

  const body = source.slice(0, match.index);

  if (/(^|[;\s}])(import|export)\s*[{*"'\w]/.test(body.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""'))) {
    throw new Error("The MCP Apps SDK bundle has import or export statements besides its last one.");
  }

  const locals = new Map<string, string>();

  for (const entry of match[1].split(",")) {
    const parts = entry.trim().split(/\s+as\s+/);

    if (parts[0]) {
      locals.set(parts[1] ?? parts[0], parts[0]);
    }
  }

  const fields = names.map((name) => {
    const local = locals.get(name);

    if (!local) {
      throw new Error(`The MCP Apps SDK bundle does not export ${name}.`);
    }

    return `${name}:${local}`;
  });

  return `${body}\nglobalThis.OsoMcpApps=Object.freeze({${fields.join(",")}});\n`;
}

/** Script text safe to inline in a `<script>` element: it can neither close it nor open a comment. */
export function inlineScript(source: string): string {
  return source.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
}

const fileCache = new Map<string, string>();

function readCached(file: string) {
  let content = fileCache.get(file);

  if (content === undefined) {
    content = readFileSync(file, "utf8");
    fileCache.set(file, content);
  }

  return content;
}

let sdkCache: string | undefined;

function exposedSdk() {
  sdkCache ??= exposeSdkBundle(readCached(SDK_BUNDLE));
  return sdkCache;
}

/** The complete HTML of a view, as `resources/read` returns it. */
export function renderMcpAppView(view: McpAppView): string {
  const styles = readCached(path.join(APPS_DIRECTORY, "runtime.css"));
  const runtime = readCached(path.join(APPS_DIRECTORY, "runtime.js"));
  const script = readCached(path.join(APPS_DIRECTORY, view.script));

  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="color-scheme" content="light dark">',
    `<title>${escapeHtml(view.title)}</title>`,
    `<style>${styles.replace(/<\/(style)/gi, "<\\/$1")}</style>`,
    "</head>",
    '<body><div id="root"></div>',
    `<script type="module">${inlineScript(exposedSdk())}</script>`,
    `<script type="module">${inlineScript(runtime)}</script>`,
    `<script type="module">${inlineScript(script)}</script>`,
    "</body>",
    "</html>",
    ""
  ].join("\n");
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);
}
