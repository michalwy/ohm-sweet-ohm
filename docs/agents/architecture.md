# Architecture and domain model

The rules below are the working summary; the ADRs in `docs/decisions/` carry the decisions and
`docs/architecture/overview.md` the overall picture. When a rule here and an ADR disagree, the ADR is
the decision — fix this file.

## Stack

- TypeScript throughout application code.
- Next.js App Router conventions, with Next.js, React and TypeScript as the frontend direction unless
  a future ADR documents a reason to migrate (ADR 0002).
- Use the SPA-like workspace interaction model (ADR 0010): the App Router is the route/auth shell;
  prefer client-side queries and mutations for rich workspace lists, dialogs, inline editing and
  repeated list actions once those screens need responsive behavior. The stack for it is TanStack
  Query and TanStack Table; when adding or upgrading them, check the latest stable npm versions and do
  not pin older ones without a documented compatibility reason.
- Add browser interactivity with focused client components; do not make the whole app client-rendered
  by default.
- Prefer established React ecosystem libraries for complex tables, dialogs, forms, validation and
  accessible UI primitives when those needs become concrete.
- Keep domain logic out of UI components as the app grows, and prefer explicit module boundaries
  under `src/`.

## Access control and workspaces

- Workspace-scoped access control (ADR 0005): users are global, workspace data carries `workspaceId`,
  roles belong to workspaces, and the `admin` permission is a wildcard in authorization logic.
- Treat new domain resources as workspace-scoped by default: add `workspaceId` and scope server-side
  queries and mutations to the current workspace unless an explicit product decision says the
  resource is global.
- Keep authorization checks in server-side application/domain code, never in UI components. Protect
  every workspace-scoped server-side read and mutation with the appropriate permission; if no suitable
  permission exists, introduce an explicit permission key for that resource/action before exposing
  the behavior.
- **Authorize against the workspace actor** (ADR 0030, #271). `resolveWorkspaceActor`
  (`src/server/auth/currentActor.ts`) is the one entry point that says who is acting, in which
  workspace, with which permissions — from a Better Auth session plus a workspace slug, or from an
  API token that reaches one workspace — and returns a `WorkspaceActor`
  (`src/server/access-control/actor.ts`). Its permissions are the user's roles for a session, and the
  token's set intersected with those roles for a token (`effectivePermissions.ts`). Every server
  action, and every REST endpoint and MCP tool after it, resolves the actor and checks the permission
  of the operation on it (`getAuthorizedSessionActor`, `requireActorPermission`,
  `actorHasPermission`) **before** calling a domain function; never read the session directly for
  authorization. Archived workspaces resolve to no actor unless the caller manages the workspace's
  own lifecycle (`allowArchived`). The `{ userId, workspaceId }` checks inside domain functions
  (`authorizeWorkspacePermission`, `hasWorkspacePermission`) are role-only defence in depth: they
  cannot see a token's narrower set, so they never replace the actor check.
- **The database enforces the workspace boundary too** (#554, ADR 0047): every table with a
  workspace's data has row-level security, and the app connects with a role the policies bind. So
  there is no client that "just queries" — every query goes through a handle of
  `src/server/db/prisma.ts` that says who it acts for:
  - `workspaceDb(workspaceId)` for anything in a workspace, once the actor is resolved (the only
    handle that can write a workspace's rows). A domain function that takes a transaction client
    keeps taking one: pass the handle, or the `tx` of `workspaceDb(id).$transaction(…)`.
  - `userDb(userId)` for a person's own memberships and the workspaces behind them, before a
    workspace is chosen. Roles and permissions are the workspace's rows: read them acting for the
    workspace (`loadMembership` in `actor.ts` does both in one transaction).
  - `instanceTaskDb(task)` for the few named reads across workspaces; each is a policy in the
    database and a row in ADR 0047. Do not widen one; add a task only when the read cannot be
    restructured (act for one workspace at a time, read as the person, let a unique index decide).
  - `prisma` for the instance's own tables (accounts, sessions, tokens, settings, feedback). It
    sees **no workspace rows**, also through a relation or a raw query: a `select` that follows a
    relation from an instance table into a workspace table (`feedbackReport.workspace`,
    `apiTokenWorkspace.workspace`) comes back null or empty there, and the types do not say so —
    read it through the handle that may see it.

  Keep the `workspaceId` filter in every query: the policy is the safety net, and the planner uses
  the filter. A new table gets its policy in the migration that creates it (`testing.md` §
  *Row-level security*).
- **A page waits for round trips to the database, so make few of them** (#579, ADR 0047 § 4). Each
  operation made straight on a handle is a transaction of its own:
  - reads that follow one another go into one `readWorkspace(workspaceId, async (db) => …)`, and the
    functions they call take that `db` (`getPartCategories(workspaceId, db)`), falling back to
    `workspaceDb(workspaceId)` when called alone;
  - the permission check goes in first (`authorizeWorkspacePermission({ …, db })`);
  - no `Promise.all` inside (one connection answers one query at a time) and no other handle inside
    (it would wait for a second connection while holding one); reads that need nothing from each
    other run as groups side by side (`getPartFormData` in `partFormData.ts`);
  - never a query per category, part or line: read them together and match in memory
    (`getEffectiveAttributesByCategoryId`);
  - a page uses the context it has resolved, not a server action, which resolves it again.

  It is for reads only; the database refuses a write in it. `page-round-trips.test.ts` counts.
- **A `"use server"` module exports only server actions.** Next.js publishes every exported async
  function of such a module as an action the browser can call directly, past any authorization its
  caller performs. An internal helper that a server action calls — one that takes a transaction or a
  `workspaceId` the caller has already authorized — lives in a module without the directive,
  marked `import "server-only"` (#291: `learnSupplierMatching` moved from
  `src/server/integrations/matching.ts` to `matchingLearning.ts`, its pure key helpers to
  `matchingKeys.ts`; #295: `updatePartValueSortNumber` moved from `createPart.ts` to
  `src/server/parts/partValueSort.ts`). `tests/unit/serverActionModules.test.ts` fails when a
  `"use server"` module exports a function that takes a transaction client.
- Authentication is Better Auth (ADR 0006); do not reintroduce development current-user shortcuts.
- **Identity sources (ADR 0045):** an installation is *local* (today's accounts, the default) or
  *external* (one OpenID Connect provider, chosen by `OSO_IDENTITY_SOURCE`). Read ADR 0045 before
  touching sign-in, registration, sessions, workspace creation, the OAuth server, API tokens or the
  instance administrator: each of them has a rule for external mode there. **Ask
  `isExternalIdentity()` / `getExternalIdentityConfig()` (`src/server/auth/identitySource.ts`), the
  one place that answers it**; never read the variable elsewhere. #552 built sign-in, admission
  (`admission.ts`), sign-out and what external mode switches off; #553 the workspace creation grant
  (`workspaceGrant.ts`, `grantedWorkspace.ts`; the provider's keys in `providerKeys.ts`); #58
  invitations as a ground (`hasPendingInvitationForEmail`, accepted on arrival; ADR 0045 § "As built
  by #58"); #555 the provider's access tokens (`providerAccessTokens.ts`, `providerTokenPolicy.ts`;
  ADR 0045 § "As built by #555"). The external-mode suites are
  `tests/integration/external-identity.test.ts` and `provider-access-tokens.test.ts` against the test
  issuer `tests/integration/testIssuer.ts`;
  each sets the environment before it loads the app, since the source is read once per process.
- Registration is closed by default (#323): `src/server/auth/registration.ts` is the one place that
  answers it (config default `OSO_AUTH_ALLOW_SIGN_UP=1` to open; the first account on an empty
  instance is always allowed; the admin panel's runtime setting, `InstanceSettings.registrationOpen`
  (#324), overrides the default when set). Enforced in a Better Auth
  `databaseHooks.user.create.before` hook, so the sign-up API refuses too, not only the page.
  **Sign-up invitations (#439)** (`signUpInvitations.ts`, `SignUpInvitation`, token stored as
  SHA-256 only) are the one exception: the sign-up server action claims the invitation atomically
  and runs `signUpEmail` inside `runWithInvitation` (an `AsyncLocalStorage`), which the hook lets
  through; a failed sign-up releases the claim. The HTTP sign-up API never runs inside it.
- **Instance administration (#324)** lives in `src/server/admin/`. The instance administrator is
  not a workspace role: `isInstanceAdmin` (`instanceAdmin.ts`) answers it — a user with
  `User.isInstanceAdmin`, or, while no account carries the flag, the oldest account
  (`instanceAdminPolicy.ts`; there is no UI to set the flag yet). Every admin page
  (`src/app/admin/`, `notFound()` otherwise), server action (`adminActionCore.ts`) and admin MCP tool
  checks it server-side before doing anything. The admin MCP tools (`adminMcpTools` in `tools.ts`)
  are listed only to an administrator, and each implementation checks again
  (`requireInstanceAdminActor`), plus `workspace:write` on the token for a tool that changes
  anything; their operations have `permission: null` because no workspace key describes them. No
  REST endpoints. Deletion is immediate and reuses `deleteWorkspaceRows`
  (`src/server/workspaces/deletionMutations.ts`), the scheduled deletion's own row order; "the
  user's data" is the workspaces they **solely own** (owner role, no other owner). Storage is
  measured in PostgreSQL (`adminStorage.ts`): row bytes per workspace across every table with
  `workspaceId` plus the listed child tables — a new child table without `workspaceId` must be added
  to `CHILD_TABLES` to be counted.
- **Admin workspaces and memberships (#437, #438)** — `adminWorkspaces.ts`. The panel reaches any
  workspace's lifecycle and members, never its contents. Archive / restore / permanent deletion reuse
  the workspace's own lifecycle (`archiveMutations.ts`, `enqueueWorkspaceDeletion` with trigger
  `manual`), with the same rules as a workspace administrator: delete only when archived, restore
  only while no deletion is scheduled; no second soft-delete. Attach / set roles / detach act on
  `WorkspaceMember` with the workspace's own roles, refuse an archived workspace, and keep at least
  one member whose roles hold `admin` (detaching the last member included). This is the instance
  administrator's tool, not workspace member management (#58).
- **Workspace members and invitations (#58)** — `src/server/members/`. `workspaceMembers.ts` holds
  the rules for the workspace's own administrators: list, invite, cancel, set roles, remove, each in
  one transaction that locks the workspace row first, so two changes cannot both leave it without an
  administrator (`last-administrator`). `members:write` is enough for ordinary roles; giving or
  taking a role that holds `admin`, or changing or removing a member who holds one, also needs the
  acting user's own administrative role (`workspace-requires-admin`). Roles are named, never by id.
  `workspaceInvitations.ts` is the invitee's side: the link (local mode; only its SHA-256 is stored,
  `/join/<token>`, sign-up with a `join` field even when registration is closed), the picker's
  accept and decline, admission and acceptance on arrival in external mode (`admission.ts`, the
  session hook in `auth.ts`). Finding an invitation before its invitee is a member is the way
  through `workspace-invitation` (ADR 0047); accepting writes acting for the workspace. The app sends
  no email (the owner, 2026-12-18).
- **Stock integrity report (#422; a workspace's since #547)** — `getStockIntegrityReport`
  (`src/server/inventory/stockIntegrity.ts`, page `/w/<slug>/settings/stock-integrity`) recomputes every stored quantity from its source in SQL and lists
  only the differences: `Part.currentStock`, `onOrderQty`, `plannedQty`, `allocatedQty`,
  `reservedQty`, `inProductionQty`, `PartLocationStock.quantity`, plus negative stored location
  balances and draft/ordered orders whose items are all received; since #462 also stored numbers
  that are NaN (the tables and columns are listed in `NUMBER_COLUMNS`: a new stored decimal column
  belongs there), locations holding less than started builds reserve there, and started builds'
  reservations without a location. Its file comment holds the
  definition of each quantity; **a change to what a mutation adds to or takes from one of these
  quantities (a new order status, partial build receipts, fractional reservations…) changes that
  definition too, in the same task**, or the report lists every row of the new kind as drift.
  It reads one workspace's rows only, and only for that workspace's administrators, as its settings
  are (the owner, 2026-12-18, #547: it left the instance administration panel): the settings page
  (session `admin`), `GET /inventory/stock-integrity` and the MCP tool `get_stock_integrity_report`
  (token `workspace:read` and the user's administrative role, `workspace-requires-admin`). Read-only;
  a repair would rewrite data and needs the owner's decision.
- **In-app feedback (#325)** lives in `src/server/feedback/`. `FeedbackReport` is instance-wide, not
  a workspace resource (it carries an optional `workspaceId` for context, `SetNull`, and is counted
  in that workspace's storage figure): anyone may create one through `submitFeedbackAction`, signed
  in or not, and only an instance administrator reads or changes one (admin pages, `updateFeedbackAs`
  in `adminActionCore.ts`, the `admin_…_feedback` tools). The reporter is the session's user — the
  browser cannot name another — and the workspace is kept only when that user is a member of it.
  The browser's context is validated and bounded in `feedbackPolicy.ts` (a bad field is dropped, not
  refused), the page's query values that may carry credentials are redacted before storing, and the
  app version is the server's own. A fixed-window in-memory limit (5 per 10 minutes per account, or
  per forwarded client address when anonymous) keeps the anonymous entry point from flooding the
  table; it is per process, which is enough for the single-container deployment. The
  `send_feedback` MCP tool (#352) sends one as the actor's user from the actor's workspace, with no
  page or browser context; `submitFeedback` stores `context.source = "mcp"` for it, set by the
  server only (a `source` the browser sends is dropped). The triage
  persona is [`feedback-triage.md`](feedback-triage.md).
- **In-app feedback is a setting of the installation (#546)**, `OSO_FEEDBACK_ENABLED=1`, off by
  default, read from the environment at each call (`feedbackSetting.ts`; not an admin-panel setting,
  not asked by the installer). Off: every domain function that sends, reads or changes a report
  throws `feedback-disabled` (`requireFeedbackEnabled`), `POST /api/feedback` answers 404, the
  feedback pages are not found, the MCP server offers no feedback tool (`isFeedbackTool` in
  `tools.ts`; a triage token gets none), a triage token cannot be created, and the screens show
  `ReportIssueLink` (the project's GitHub new-issue page, nothing pre-filled) instead of the dialog
  and *My feedback*. Stored reports are never touched. Tests that need it on set it at the top of
  their file; `feedback-setting.test.ts` covers the off state against the recorded tool lists.
- Registration and routing (ADR 0007): sign-up creates only a global user; sign-in returns users to
  their last accessible workspace when remembered; users choose or create workspaces at
  `/workspaces`; workspace URLs use `/w/[workspaceSlug]/...`, and the bare `/w/[workspaceSlug]`
  redirects a member to the parts list (#582); slug resolution must still authorize by internal
  `workspaceId`.
- Archived workspaces (ADR 0016): workspaces have an `archivedAt` timestamp;
  `getCurrentUserWorkspaces()` returns only active ones; the shared layout at
  `src/app/w/[workspaceSlug]/layout.tsx` redirects archived workspace URLs to
  `/workspaces?notice=workspace-archived`; only admins may archive or restore, from Settings →
  General, the workspace picker or the API (#286); a workspace whose deletion is scheduled is not
  restored.

## Public API and MCP

[ADR 0030](../decisions/0030-public-api-and-mcp.md) is the design: REST + JSON under `/api/v1`
with an OpenAPI 3.1 document generated from zod schemas, and MCP over Streamable HTTP at `/api/mcp`
inside the app, both over **one service layer** shared with the server actions, both authenticated
by per-user personal access tokens bound to one workspace and a permission set (effective rights =
the token's set ∩ the user's roles). Each area issue delivers its REST endpoints and its MCP tools
together. Read the ADR's *What is exposed* list before exposing an operation: demo reset, scheduled
workspace deletion, sign-up/in/out and DigiKey/TME credentials are never exposed.

### What ADR 0032 changes, and when

[ADR 0032](../decisions/0032-mcp-sdk-v2-and-workspace-scope.md) (the owner, 2026-12-16) amends ADR
0030 and ADR 0031. **It is decided, not all built yet**: the rest of this section describes the code
as it is, and each row below stops being true when its issue merges — that issue updates this file.
Built so far: the SDK's second generation, `@modelcontextprotocol/server`
(`@modelcontextprotocol/client` in the tests), with nothing a client sees changed (#345); and
revision 2026-07-28 beside the 2025-era revisions on the same address (#346).

**How `/api/mcp` serves two generations** (#346, `src/server/mcp/server.ts`): the method check (405)
and authentication (401) come first, in the app. Then the SDK's own predicate, `isLegacyRequest`,
routes the request: a 2026-07-28 request (the `_meta` envelope) goes to a module-level
`createMcpHandler(factory, { legacy: 'reject' })`, which receives the authenticated actor and the
offered tools in `authInfo.extra`; a 2025-era request goes to the stateless
`WebStandardStreamableHTTPServerTransport` with `enableJsonResponse`, exactly as before, so 2025
clients still get one plain JSON body (the SDK's own fallback would answer them as an event stream).
Both legs build their server with `createMcpServer`. `tools/list` carries `cacheScope: 'private'`
on 2026-07-28 (`cacheHints`); `server/discover` gets the SDK's default, which is also private. A
`subscriptions/listen` is acknowledged and closed at once, because the server declares no
`listChanged`.

| Today | Decided | Built by |
| --- | --- | --- |
| ~~A connected app's grant reaches one workspace; no tool takes a workspace~~ *Built* | A grant reaches a chosen set of workspaces or all of them; every call acts in exactly one, named by an optional `workspace` argument | #348 (done) |
| ~~A personal API token reaches one workspace~~ *Built* | The same scope as a grant; REST names the workspace in the `OSO-Workspace` request header | #349 (done) |

**Asking the user during a call** (#357, [ADR 0044](../decisions/0044-mcp-elicitation.md),
`src/server/mcp/elicitation.ts`): a 2026-07-28 client that declares elicitation is asked for a
missing exchange rate, for the location of a received part line without one, and to confirm a tool
in `CONFIRMED_TOOLS`; every other client gets today's result. A new tool that deletes something or
ends it for good goes on that list, and `tests/integration/mcp-elicitation.test.ts` calls it. A new
situation that asks is a product decision for the owner, never a thread's.

Rules of ADR 0032 that bind any change to this area from now on:

- **Authentication stays in front of the SDK.** The bearer token is read and the actor resolved by
  the app, and a request without a valid token gets the 401 and its challenge before the SDK sees
  it. Never rely on an SDK entry point, transport or option to authenticate.
- **No `Host` or `Origin` allow-list on `/api/mcp`, on one condition**: the endpoint authenticates
  only an explicit bearer token, reads no cookie, serves nothing without a token and sends no CORS
  headers. A change that breaks any of these adds `Origin` validation in the same change (ADR 0032
  § 5).
- **Tool dispatch, the error shape and the OAuth authorization server stay the app's own code**
  (ADR 0032 § 4): tools run through `executeOperation`, not through the SDK's own validation.
- **The workspace never becomes part of an operation's input**, also once a connection reaches
  several: the adapter picks the workspace — MCP from the `workspace` argument it adds to a tool,
  REST from the header — and resolves the actor before the operation runs.
- **A connection's scope is a boundary** (the ADR's reading): no new operation reads or changes a
  workspace the connection does not reach, and an unreachable workspace is *not found*, like one
  that does not exist. #348 built it for connected apps and #349 for personal API tokens, with one
  set of rules for both (`src/server/access-control/workspaceScope.ts`).
- **An operation acts in a workspace or for the user** (#348): `implementOperation` for the first,
  `implementUserOperation` (a `UserActor`, `actor.ts`) for `whoami`, the user's workspaces,
  display preferences, feedback, the token and connected-app lists and the `admin_…` tools. The
  MCP adapter adds the `workspace` argument to the first kind only (`workspaceArgument.ts`), takes it
  out before `executeOperation`, and resolves the caller there per call; the REST adapter reads the
  `OSO-Workspace` header for the first kind only (`rest.ts`, #349). A new operation picks its kind by
  whether it has a workspace to act in; a new REST endpoint for the second kind is marked
  `actsFor: "user"` in `restEndpoints.ts` (the OpenAPI document then describes no header, and an
  integration test checks the mark against the implementation).

- **A 401 is about the credential, never about a workspace** (#586). A valid credential whose
  workspaces are all archived or left is a connection that reaches none: `whoami`, the tool list and
  the workspace list work, and `resolveCallActor` (`src/server/api/callWorkspace.ts`, both adapters)
  refuses each call that needs a workspace with `workspace-archived`,
  `workspace-deletion-scheduled` or `workspace-not-found`. An MCP client answers a 401 by dropping
  the connection and asking for a new sign-in. The first two are told only of a workspace of the
  scope that the user is a member of.

### Personal API tokens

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

### Connected apps (OAuth, #322)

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

### Claude plugin (#350)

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

### MCP App views (#355, #356, #359, #360)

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

### Operation schemas

Every operation the API and MCP expose is defined **once**, with zod (#272), in a pure module next to
its domain code (`src/server/<area>/<area>Operations.ts`; no `server-only`, no Prisma, so unit tests
can load it). `defineOperation` (`src/server/api/operations.ts`) takes:

- `name` — the MCP tool name: snake_case, verb first (`list_units`, `receive_purchase_order`);
  stable once released (ADR 0030), so a replacement is a new name;
- `description` — one sentence an agent can act on;
- `permission` — the permission key the operation needs, checked on the actor;
- `input` — a `z.object` of what the caller sends, **never the workspace** (it comes from the actor,
  and still will when a connection reaches several workspaces: ADR 0032);
  list operations spread `listPageInputShape` and return `listPageOutputSchema(item)`
  (`src/server/api/listSchemas.ts`);
- `output` — what the operation returns.

Every field carries `.describe()`. Schemas stay within what JSON Schema can say — no transforms or
refinements whose meaning the generated schema would lose. From the definition:

- `parseOperationInput(operation, raw)` validates input and returns the data or the shared
  `OperationError` — `{ code: "invalid-input", message, issues: [{ path, code, message }] }` — the one
  error shape REST and MCP both return; other failures use the same shape with the domain's
  kebab-case error code;
- `getOperationJsonSchemas(operation)` gives the input and output JSON Schemas (draft 2020-12, the
  dialect of OpenAPI 3.1 and of MCP tool definitions), via zod 4's native `z.toJSONSchema`.

The server action for the same operation validates its input through the same schema (worked
example: `listUnitsOperation` and `getUnitsPageForWorkspace`), so the UI, REST and MCP accept the same
shapes. Each area issue converts its own operations; `parseActionInput(operation, raw)`
(`src/server/api/actionInput.ts`, #280) does it in one line and throws the `invalid-input` code as
the actions' domain errors are thrown. An action whose fields are named differently from the
operation's (`locationId` for `id`) maps them in the call; the schema strips the workspace slug.

`permission` is `null` only for an operation any authenticated actor may call — `whoami`, which
describes the caller — and for the instance administrator's `admin_…` operations (#324), whose
implementations check the administrator themselves. Everything else names a key.

### REST endpoints and MCP tools

An area exposes an operation in seven steps (#274, #275, #276, #287, #353):

1. **Implement it**: `implementOperation(operation, (actor, input) => …)` in a `server-only` module
   (`src/server/<area>/<area>Api.ts`; example `workspaceApi.ts`). The function scopes every read and
   write to `actor.workspace.id` and calls the same domain functions as the server action; it throws
   the domain's kebab-case error codes. Never check the permission there: `executeOperation`
   (`src/server/api/execute.ts`) does it, then validates the input, runs the function, and checks the
   result against the output schema (a mismatch is a 500, never a half-checked answer). The one
   exception is a second permission beyond the operation's own, which the function checks with
   `actorHasPermission` and throws as `permission-denied` (#283: `add_shortage_to_shopping_list`
   is `shopping-lists:write` and also reads the shortage, `designs:read`).
2. **REST**: a route file under `src/app/api/v1/<path>/route.ts` exporting
   `GET = restOperation(implementation)` (or `POST`, `PATCH`, `DELETE`), and an entry in
   `restEndpoints` (`src/server/api/restEndpoints.ts`), from which the OpenAPI document is built; a
   unit test checks every entry has its route file. `GET` input comes from the query string
   (`queryInput.ts` converts numbers and booleans where the schema expects them, and repeated keys
   for arrays); other methods take a JSON body. List endpoints are `GET` with
   `listPageInputShape` / `listPageOutputSchema`: `?cursor=<nextCursor>&pageSize=<n>`. A record is
   addressed by a path parameter (#279): the entry's path is `/organizations/{id}`, the route file
   `src/app/api/v1/organizations/[id]/route.ts`, and `restOperation` merges the route's params into
   the input (they win over a query or body field of the same name), so `id` stays an ordinary
   field of the operation's input — the MCP tool takes it as an argument — while the OpenAPI
   document describes it as a path parameter and leaves it out of the body. Updates are `PATCH`
   with every field but the id optional: an omitted field keeps its value, `null` clears it.
   A record the UI's dialog saves as a whole, and whose stored form cannot be turned back into
   the input (a BOM line's matchers keep parsed values, not what was typed), is replaced with
   `PUT` instead, every omitted field cleared (#283: `PUT /bom-lines/{lineItemId}`).
   Next.js needs one slug name per directory level, so a sub-resource of another area's record
   uses that area's segment name (#281: `GET /parts/{id}/shopping-lists` lives under
   `src/app/api/v1/parts/[id]/`, beside the parts area's own `[id]` route); a batch variant of a
   create is a static `…/batch` segment beside the dynamic one.
   A database constraint error is turned into the domain's code by `withDomainErrors`
   (`src/server/api/domainErrors.ts`, #278), never left as an `internal-error`.
3. **MCP**: `defineMcpTool(title, implementation, behavior)` appended to `mcpTools`
   (`src/server/mcp/tools.ts`). `behavior` is explicit — `{ readOnly: true }`, or
   `{ readOnly: false, destructive, idempotent? }` — and becomes the tool's annotations (the title is
   the tool's own `title`, not repeated there, and `idempotentHint` is written only when true; #513); a delete or
   overwrite is `destructive: true`. A tool that reaches outside the app (the supplier lookup, #285)
   adds `openWorld: true`.
   **A tool's output schema is not always written out in full** (#347,
   `src/server/mcp/sharedShapes.ts`): a shape several tools return (a purchase order, a build, a
   part, …) is described in full by one tool, `describedBy`, and in every other tool's output schema
   it is an object whose description names that tool. MCP allows a schema to `$ref` only its own
   `$defs` and forbids fetching any other `$ref`, so no schema can point at another tool's; local
   `$defs` were measured and made the list larger. Nothing a tool returns changes: the service
   still checks its result against the full zod schema, and REST's OpenAPI is untouched. A new tool
   that returns such a shape gets the reference by itself; a new large shape returned by two tools
   is added to the list when `mcpToolListBudget.test.ts` reports it; a smaller shape that several
   tools write out may be added too, when the list needs the room (#509). Output schemas also leave
   out zod's `"additionalProperties": false` (`withoutClosedObjects` in `server.ts`, #509): it told
   a client nothing it needed, and the result is still checked against the full zod schema.
   **A list tool's page is 15
   items over MCP when the call names no `pageSize`** (`listPageSize.ts`), 50 over REST and in the
   app: a page is read by a model, and Claude Code moves a text result over 50,000 characters to a
   file.
4. **Integration tests** for the area's endpoints and tools.
5. **User guide**: add the area's row — or its endpoints and tools to an existing row — to the
   table under *What is available* in `docs/user-guide/api-and-mcp.md` (#287), with REST paths
   relative to `/api/v1`.
6. **Coverage** (#276): every exported function of a `"use server"` module has an entry in
   `src/server/mcp/coverage.ts` — `{ tool }` (the MCP tool doing the same thing), `{ excluded }` with
   a reason (the owner's exclusions of #79, or a UI-only helper no agent needs), or, until its area
   issue lands, `{ pending: "#NNN" }`. **A new server action needs an MCP tool or an exclusion
   entry**: `tests/unit/mcpCoverage.test.ts` fails on an action without an entry and on an entry
   without an action, and `tests/integration/api-mcp.test.ts` on a `tool` the registry does not
   offer. An area issue replaces its `pending` entries; the milestone is complete when none is left.
   Server actions are declared in modules, never inline (the check reports an inline `"use server"`).
   **An exclusion cites the owner and a date** ("the owner, YYYY-MM-DD"): a gap left by a thread's
   own reading is not an exclusion, and the check fails on it (#352).
7. **Pages** (#353): what a page shows without an action escapes step 6, so every `page.tsx` under
   `src/app` also has an entry in `pageCoverage` (same file) — `{ tools: [...] }` naming the MCP
   tools that return what it shows, `{ excluded }` citing the owner (sign-in, sign-up, the OAuth
   consent screen), `{ showsNoData }` for a page that only redirects, or `{ pending: "#NNN" }` naming
   the open issue that adds its tools (never a silent gap). **A new page needs an entry**:
   `tests/unit/mcpCoverage.test.ts` fails on a page without one and on an entry whose page is gone,
   and `tests/integration/api-mcp.test.ts` on a named tool the registry does not offer. When a page
   starts showing something new, add the tool that returns it to its entry.

**Record links** (#354): a record schema is declared with `linkedRecord(kind, z.object({…}))`
(`src/server/api/recordLinks.ts`), which adds a `url` field; `executeOperation` fills it for every
such record anywhere in an output (lists, nested results) from the actor's workspace slug and
`BETTER_AUTH_URL`, so a service function never returns it (`WithoutRecordUrl`). The kinds are the
ones the UI can already open or highlight by address (`entity-links.tsx`): part, purchase order,
shopping list, build, location. A new kind needs its page to read a `selected…Id` search param first.

Errors are one shape everywhere, `{ code, message, issues?, details? }` — `details` carries the
facts a caller needs to recover, from an error object's `details` (#282: `exchange-rate-unavailable`
names `from`, `to`, `date`): REST answers
`{ "error": … }` with the status from `errorStatus.ts` — 401 `unauthorized` (missing, malformed,
unknown, revoked or expired token), 403 `permission-denied`, 404
`…-not-found` (a record of another workspace is *not found*, never *forbidden*), 400 `invalid-input`
/ `invalid-json` / `invalid-…` / `missing-…` / `…-required`, 502 `…-request-failed` (a supplier did not answer, #285), 409 any other domain code, 500
`internal-error` for anything that is not a domain code (its message is logged, never sent). MCP
returns the same object as a tool error (`isError`, JSON text). Both authenticate **only** a
`Authorization: Bearer` token (`bearer.ts`) through `resolveWorkspaceActor`; cookies are never read.
The MCP endpoint is stateless (ADR 0030): one SDK `Server` and transport per POST, bound to that
request's actor, from the SDK's second generation, `@modelcontextprotocol/server` (#345). It stays
stateless under ADR 0032; what changes next is that the SDK's own HTTP entry builds the per-request
server, for two generations of the protocol (#346) — see *What ADR 0032 changes, and when* above.
What a client sees on the wire is recorded (`tests/integration/records/`, `testing.md`).

## Parts, organizations, categories, locations

- Manufacturers are workspace-scoped organizations with a `manufacturer` role, not a
  manufacturer-only table (ADR 0009). Do not infer supplier, buyer, purchase or pricing behavior from
  this model.
- Category attributes (ADR 0011): attributes are workspace-scoped dictionary records; category
  attachments/overrides define defaults, sort order and `isPrimary`; a category's `valueAttributeId`
  controls the parts-list Value column; all attributes are optional.
- A part form's effective attribute set is the primary category's attributes plus the secondary
  category's, deduplicated by attribute id. When an attribute appears in both, the primary category's
  configuration always wins. The parts-list Value column comes only from the primary category's
  effective `valueAttributeId`.
- Part attribute values survive category changes. Removing a local attribute attachment or changing a
  part's primary or secondary category must not delete existing `PartAttributeValue` records; if the
  attribute becomes effective for that part again, reuse the saved value.
- When a local category attribute attachment overrides an inherited one, detaching the local
  attachment reveals the inherited effective attribute instead of removing that attribute from the
  category.
- Per-location stock (ADR 0034, #378): `PartLocationStock` is derived from `InventoryEntry` and never
  edited on its own. Whatever writes an `InventoryEntry` calls `applyMovementToLocationStock` in the
  same transaction (`applyMovementsToLocationStock` for a batch, #379); read balances with
  `getPartLocationBalancesWithDb`, never by summing the history.
- Archived parts (#410): a part with stock or any `InventoryEntry` is never deleted, only archived
  (`Part.isArchived`); the database enforces it (both tables RESTRICT the part). A new part list,
  search or picker reads through `getPartsListPage`, whose archived filter hides archived parts by
  default; a by-id read (pinned part, `get_part`, a link) still returns one. Archiving changes no
  stock, history or record that refers to the part.
- Archived locations (ADR 0013): a location can be archived only when stock is zero for every part;
  archived locations stay visible in stock read views and cannot be used in new stock movements.
- Default locations (#37, #39): a part's own `defaultLocationId` wins; a part with none falls back to
  the workspace's `Workspace.defaultLocationId` (Settings → Inventory). Both must name a non-archived
  location of the same workspace when set, and a location that either names cannot be deleted
  (`location-in-use`). Pickers resolve the preselection with `resolvePreselectedLocationId`
  (`src/lib/defaultLocation.ts`): the receive-order dialog and a build's output location.
- Build mutations (ADR 0021, #371): a new one runs in `runBuildTransaction` and calls
  `lockBuildOrThrow` before it reads the build's state or rows, then locks parts; never check a
  build's state outside its transaction. Refusals are thrown as `BuildActionError`; anything that is
  not a domain code is logged and returned as the action's fixed `…-failed` code, never as its text
  (#379).
- Work that grows with a build is written in batches (#379): starting a build and assembling rows
  send a number of statements that grows with neither the designators nor the parts — the
  assignment rows in one `createMany`, the issues through `issueQuantitiesWithinTx` (one `ISSUE` per
  designator, of the row's quantity, ADR 0024, ADR 0036), part counters through `groupByAmount` (one `updateMany` per distinct
  quantity). A new build or stock path does not loop a statement over rows or parts.
  `tests/integration/build-large.test.ts` counts the statements. The few transactions whose work
  still grows with the input (starting, assembling, receiving an order) take
  `LARGE_TRANSACTION_OPTIONS` (30 s) instead of Prisma's 5 s.
- Numbers taken as input (#456): every quantity, price, amount, rate and count a domain function
  takes is read with `parseDecimalInput` (`src/server/numbers.ts`) or `readPlainDecimal`
  (`src/lib/plainDecimal.ts`), never with `new Prisma.Decimal(text)` alone — decimal.js takes `NaN`,
  `Infinity`, `1e3` and `0x10`, and `NaN` passes every comparison with zero. Only a plain decimal
  of at most 15 integer digits is accepted, rounded to the scale it is stored with before the sign and
  zero checks. A domain function that hands a computed `Decimal` to another one as a string uses
  `toFixed()`, never `toString()`, which writes `1e-8` for small values.
- Server actions return a thrown domain code as it is and anything else as `internal-error`, logged
  on the server (`toActionErrorCode`, `src/server/actionErrors.ts`, #379), as the API does; never
  `error.message` of an unknown error.

## Lists at scale

Large workspace lists are expected to outgrow client-side full loading. Prefer cursor-backed endless
scrolling for parts and future large lists, built on shared list primitives rather than per-screen
endless-scroll code (see `ui.md`).

**Text people write names its sorting rule** (#584). A column without a collation follows the locale
its database was created with: with `C`, a search that ignores case only does so for `a`–`z` and
`Ł` sorts after `Z`; the PostgreSQL image our Compose files use sorts the same way. So every column
that the app sorts by, pages through or searches with `mode: "insensitive"`, and that holds text
people write (a name, a label, a description, a note), has the ICU root collation `und-x-icu`
(migration `20261222190000_text_collation`).

- **A new such column gets it in the migration that adds it**, by hand, as
  `"name" TEXT COLLATE "und-x-icu" NOT NULL`: the Prisma schema cannot say it, the drift check does
  not see it, and a generated migration that changes the column's type would drop it.
  `tests/integration/text-collation.test.ts` lists the columns and fails when one loses the rule;
  add the new one there.
- **Not** on ids, keys, slugs, email addresses, codes and the `normalized…` columns: those are
  compared exactly, or normalized by the app, and never shown in their order.
- It is the root collation, not one language's: a letter with a mark sorts next to its base letter
  (`La`, `Ła`, `Lz`), which is what the client's `localeCompare(…, "en")` does too. A list sorted
  half in the database and half in code stays in one order.
- It is deterministic: two values are equal only when they are identical, so unique constraints and
  the `name = cursor` half of a page's condition mean what they meant.
- Names sorted on the server in code use `localeCompare(…, "en")`, never a bare `.sort()`.

Work done per request must not grow with the number of parts a line could use (#380). BOM matching
resolves every line of a request at once (`findMatchingPartsForSpecs`): identical specs once, the
candidates narrowed in SQL by every matcher the database can evaluate exactly as `evaluateMatcher`
does, and `evaluateMatcher` still deciding. Per-location balances for many parts come from one
grouped query (`getLocationBalancesForParts`, `getLocationAvailableBalancesForParts`). Opening a
build, creating one and the shortage analysis use them; a new caller in a loop over parts or lines
should too.
