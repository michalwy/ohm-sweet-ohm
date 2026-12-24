# API tokens, connected apps, the plugin and MCP App views

The rules of [`architecture.md`](architecture.md) and [`api-and-mcp.md`](api-and-mcp.md) come first;
these are the area's own.

## Personal API tokens

`src/server/api-tokens/` (#273). `verifyApiToken` checks only the token — shape, SHA-256 hash,
expiry — and reads its scope; the workspace checks (scope, membership, archived workspace,
intersection with the roles in the workspace of the call) are `apiTokenAccess.ts`'s
(`resolveApiTokenConnection`), through the rules shared with connected apps (`workspaceScope.ts`)
and the same `resolveMemberActor` sessions use, so there is one place that says what a member may
do. Rules:

- **A token's scope** (#349, ADR 0032 § 3): chosen workspaces (`ApiTokenWorkspace`) or all of them
  (`allWorkspaces`, read at each call). The pre-#349 column `ApiToken.workspaceId` stays and holds
  one workspace of the scope; `moveApiTokensOffWorkspace` moves it before a workspace is deleted, as
  for grants. A token whose scope reaches no active workspace is still valid (#586, above).
  Operations that act for the user are checked against the token's own permission set, as a grant's preset is.
  `resolveTokenActor` resolves only a token that reaches exactly one workspace.

- **The value exists once**, in `createApiToken`'s answer; nothing reads it back, and no listing or
  log carries it or its hash.
- **`admin` is never a token permission**: presets and custom sets hold named keys only;
  a token never reaches an archived workspace, whatever `allowArchived` says.
  The `admin`-gated workspace operations the owner opened to the API (#286: settings, starter
  dictionaries, create, archive, restore — never demo reset or deletion) take the token's
  `workspace:write` **and** the user's `admin` role in the workspace acted on, read from the roles
  by `requireUserWorkspaceAdmin` (`src/server/workspaces/workspaceLifecycle.ts`); archive and
  restore act on a workspace of the user by id — only one the token reaches: #348 narrowed that
  for connected apps (the owner, 2026-12-16) and #349 for tokens, so archive, restore and the
  workspace list reach only the scope.
- **Presets are stored by name** (`read-only`, `read-write`) and resolved on use
  (`apiTokenPermissions.ts`), so a permission key added for a new area reaches existing tokens of
  that preset; a custom set is stored as keys.
- **Token management**: the actions in `apiTokenActions.ts` act for the signed-in user. Since #352
  (ADR 0032) MCP lists the user's tokens and revokes one (`list_api_tokens`, `revoke_api_token`;
  `workspace:read` / `workspace:write`, so a read-only connection cannot revoke), never returning a
  value; **creating a token stays session-only for good** — a token can never create a token (the
  owner, 2026-12-16).

## Connected apps (OAuth, #322)

`src/server/oauth/`, [ADR 0031](../decisions/0031-oauth-for-the-mcp-connector.md). The app is the
OAuth 2.1 authorization server for its MCP server, so a claude.ai custom connector connects with a
sign-in instead of a pasted token. Rules:

- **A grant is an API token the user never sees**, with the `read-only` or `read-write` preset and a
  **workspace scope** (#348, ADR 0032 § 3): chosen workspaces (`OAuthGrantWorkspace`) or all of
  them (`allWorkspaces`, read at each call), picked on the consent screen. `resolveOAuthConnection`
  checks the token; `connectedAppAccess.ts` lists the active workspaces of the scope and resolves
  the caller in the one a call names through the same `resolveMemberActor` (preset ∩ roles there).
  `OAuthGrant.workspaceId` is the pre-#348 column, kept by decision: it holds one workspace of the scope and is moved off a workspace before that is
  deleted (`moveOAuthGrantsOffWorkspace`), else its cascade would delete the whole grant. MCP picks
  the token kind by its prefix (`osoat_`); **REST never accepts an OAuth token**.
- **Consent is always asked**, and its answer (`POST /api/oauth/authorize`) must come from the app's
  own origin; `decideAuthorization` re-validates the whole request — never trust the form.
- **PKCE S256 always; exact redirect URIs (an `http` loopback one on any port, #358); single-use
  codes; rotating refresh tokens**; every credential stored as a SHA-256 hash. Do not relax one of
  these to fit a client without an ADR.
- **Client ID Metadata Documents** (#358, ADR 0031 § *Client ID Metadata Documents*): a URL-shaped
  `client_id` is fetched (`clientMetadataFetch.ts`; the rules are pure in `clientMetadataValues.ts`)
  only for a signed-in user on the consent screen and stored as an `OAuthClient` (`clientId` = the
  URL, `none`) only when approved. **Every fetch of an address a client supplies goes through
  `loadClientMetadata`** — resolve, refuse any special-use address, connect to the checked address,
  no redirects, 5 KB, 5 s. Tests stand in for `clientMetadataNetwork`; never add a loopback
  exception to reach a local test server.
- **The public URL is `BETTER_AUTH_URL`** (`getOAuthBaseUrl`); metadata and redirects are built from
  it, never from the request's `Host`.
- Connected apps are managed by their user: in Settings (`connectedAppActions.ts`), and since #352
  over MCP (`list_connected_apps`, `disconnect_connected_app`, `connectedAppApi.ts`; disconnecting
  is `workspace:write`, so a read-only connection cannot). No OAuth credential is ever returned.

## Claude plugin (#350)

`src/server/plugin/`, downloaded from `GET /api/plugin` (signed-in users) on **Settings → Connected
apps**. Each instance generates its own plugin; there is no public directory. Rules:

- **Nothing instance-specific is committed.** The connector entry (`.mcp.json`) and the README take
  the address from `getOAuthBaseUrl()` at download time; `tests/unit/pluginArchive.test.ts` fails on
  any address in the plugin's sources.
- **No secret in the plugin**: everyone who installs it receives its files; signing in is the OAuth
  flow above.
- **Skills** are `src/server/plugin/skills/<name>/SKILL.md` (front matter `name` = folder,
  `description` = when to use it). They **restate the user guide** and define no rule of their own;
  where the guide does not settle a step, leave it out. A skill names MCP tools as snake_case in
  backticks, and only tools: `tests/integration/plugin.test.ts` checks every such name against the
  registry, so renaming a tool means updating the skills that name it.
- The plugin's `name` (`ohm-sweet-ohm`) is its permanent identity; its version is the app's release
  version (`0.0.0-dev` for a dev build). The archive is written by a small ZIP writer
  (`zip.ts`, `node:zlib`), not a dependency.
- **The same skills are served over MCP** (#351, `src/server/mcp/skills.ts`): the server declares
  the Skills extension (`io.modelcontextprotocol/skills`, beta) and the SDK's `SkillCatalog` serves
  the same folder as `skill://<name>/SKILL.md` (`skills/list`, `skills/get`, `resources/read`), loaded
  once per process with `strict`, so a skill that breaks the extension's frontmatter rules fails the
  tests. Keep front matter to plain `name` and `description` (no YAML that retypes a value, no
  `---` inside a value). The extension attaches to an SDK `McpServer`, which is why
  `createMcpServer` builds one while still answering `tools/*` with its own low-level handlers.
  If clients drop the extension, the plugin stays the supported way and this module can go.

## MCP App views (#355, #356, #359, #360)

[ADR 0033](../decisions/0033-mcp-app-views.md); `src/server/mcp/apps/`. A view is an interactive page
a host that supports MCP Apps renders in the conversation for a tool's result. Rules:

- **To add one**: an entry in `views.ts` (its `ui://ohm-sweet-ohm/<name>` address is stable once
  released), a script next to it built on the shared runtime `runtime.js` (`OsoMcpView`: `connect`,
  `renderTable`, `sortRows`, `filterRows`, `resultError`), and `defineMcpTool(…, { view })` on its
  tool. `parts-table.js` is the read-only example, `design-shortage.js` (#359) the one that writes. The server writes the tool's `_meta.ui` and serves the page
  through `resources/list` and `resources/read` (`server.ts`).
- **A view never changes its tool's result**, and every client gets the `_meta` pointer (a
  stateless 2025-era server cannot tell which client renders views).
- **The page is self-contained** (`viewDocument.ts`): the shared CSS, the SDK's prebuilt browser
  bundle from `node_modules` (its trailing `export` turned into `globalThis.OsoMcpApps`), the
  runtime and the view's script, all inline. No CDN, no build step, no instance address, no
  `ui.domain`; the only CSP entry is the host's font origin. `tests/unit/mcpAppViews.test.ts`
  fails when an `@modelcontextprotocol/ext-apps` update changes the bundle's shape.
- **Read-only unless the issue decides otherwise**: a view loads more only by calling tools through
  the host, as the caller and in the call's `workspace` (`connect().callTool` keeps it). A view that
  changes data needs its own decision in its issue, and changes it only through an existing tool:
  the shortage view (#359) adds to a shopping list with `add_shopping_list_items`, the pick list
  view (#360) assembles a ticked designator with `assemble_build_designator`, and the receiving
  view (#356) receives ticked purchase order lines with `receive_purchase_order_items`, nothing else.
- `mcpAppViews` lists views in the order their tools come in `tools.ts`: `resources/list` answers
  them in that order, and the integration test compares the two.
- View scripts are plain browser JavaScript (module scripts, no imports), linted but not
  type-checked; keep pure logic in `runtime.js`, or in a frozen `globalThis.Oso<View>` object the
  view defines before its page part, which starts only `if (globalThis.document)` — the unit and
  integration tests run both in a `vm` context (`design-shortage.js` does this).
