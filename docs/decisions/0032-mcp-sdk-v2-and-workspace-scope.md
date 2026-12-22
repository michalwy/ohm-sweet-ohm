# ADR 0032 — MCP on SDK v2, protocol revision 2026-07-28 and workspace-scoped access

**Status:** Accepted
**Date:** 2026-12-16
**Amends:** [ADR 0030](0030-public-api-and-mcp.md), [ADR 0031](0031-oauth-for-the-mcp-connector.md)

Decided by the owner on 2026-12-16 in the project conversation, recorded in the milestone *MCP: SDK
v2, workspace scope and extensions* (#344–#358) and written down here by #344. A statement marked
**(the owner, 2026-12-16)** is his decision. A statement marked **(reading)** is this ADR's own: the
most reasonable way to carry a decision out where the owner did not speak. An issue that builds a
reading may refine it, with the reason in its pull request and this ADR updated in the same change.

This ADR decides; it builds nothing. Until the issue named beside a decision has merged, the code
and the user guide still describe what ADR 0030 and ADR 0031 say.

## Context

Three things ADR 0030 and ADR 0031 fixed no longer hold up:

- **The SDK.** The MCP server is built on the official TypeScript SDK, but on its first generation,
  `@modelcontextprotocol/sdk` 1.x. That line implements the specification up to revision
  2025-11-25 and is in maintenance: its README promises "bug fixes and security updates for at
  least six months after the v2 release (2026-07-27)", so nothing is promised past the end of
  January 2027. The second generation is published under other package names, so the dependency
  updater never proposes the move.
- **The protocol.** Revision 2026-07-28 is implemented only by the second generation. It removes
  the `initialize` handshake and protocol-level sessions, adds `server/discover`, and is what the
  rest of the milestone needs: skills served by the connector (#351), interactive views (#355) and
  asking the user for a missing value (#357).
- **One grant, one workspace.** A personal API token and a connected app each reach exactly one
  workspace (ADR 0030, ADR 0031), so a user with several workspaces needs one connection per
  workspace, and a workspace created through a connection cannot be entered by it.

What is *not* in question: REST and MCP as two adapters over one service layer, zod operation
schemas, bearer-only authentication, the stateless endpoint, the app's own OAuth authorization
server, stable tool names. This ADR keeps all of them.

## Decision

### 1. The SDK: second generation, in two steps

- **The server stays on the official SDK and moves to its current generation** (the owner,
  2026-12-16): `@modelcontextprotocol/server` replaces `@modelcontextprotocol/sdk`.
  `@modelcontextprotocol/client` becomes a development dependency, for the integration tests that
  drive the server as a client. Both at their latest stable version when adopted, pinned exactly and
  kept current by Renovate, as ADR 0030 § *Libraries* says of every dependency.
- **No other SDK package is adopted** (reading). The framework adapters
  (`@modelcontextprotocol/node`, `/express`, `/hono`, `/fastify`) wrap Node's request and response
  objects; a Next.js route handler already receives a web-standard `Request`, which the SDK's HTTP
  entry takes as it is. `@modelcontextprotocol/server-legacy` is a frozen copy of the first
  generation's SSE transport and authorization-server helpers, deprecated on publication; the app
  uses neither (§ 4).
- **Why now.** The move costs the same later and buys nothing by waiting: the maintenance promise
  for 1.x runs out within weeks of this decision, every later issue of the milestone depends on
  revision 2026-07-28, and the second generation's requirements are already met (Node.js 20 or
  later, zod 4.2 or later).
- **Two steps, so that each can be checked on its own.**
  1. **#345 — packages only.** Nothing a client can see changes: tool names, descriptions,
     schemas, annotations, results, errors and the 401 challenge. A recorded `tools/list` answer,
     for a member and for an instance administrator, is taken before the change and must pass
     unchanged after it. The server keeps serving exactly the revisions it serves today.
     *Built 2026-12-16 by #345*: `@modelcontextprotocol/server` 2.5.0 and, for the tests,
     `@modelcontextprotocol/client` 2.5.0, moved with the SDK's codemod (`v1-to-v2`). The record
     (`tests/integration/records/`, taken on 1.32.2) also holds `initialize`, the unknown-tool error
     and the revisions served; all pass unchanged. One difference needed code: the first
     generation's `McpError` prefixed its message with `MCP error <code>: `, its successor
     `ProtocolError` does not, so the unknown-tool error writes the prefix itself.
  2. **#346 — the protocol** (§ 2).

### 2. Protocol revisions served

- **`/api/mcp` serves revision 2026-07-28 and keeps serving clients of the 2025-era revisions**
  (through 2025-11-25), on the same address, through the SDK's HTTP entry `createMcpHandler` with
  its default `legacy: 'stateless'` (#346). One factory builds the server for both generations, so
  the two cannot offer different tools. A client that opens with `initialize` is served as today;
  a client that sends the per-request envelope of 2026-07-28, or probes with `server/discover`, is
  served the new revision. Nothing is asked of existing clients.
- **Still stateless** (ADR 0030; the owner's "no sessions and no server-to-client stream",
  restated in #346). Revision 2026-07-28 has no sessions at all, so the design ADR 0030 chose for
  the single app process is now simply the protocol's. The server declares no `listChanged`
  capability and publishes no change notifications, so no client has a reason to hold a stream
  open; `GET` and `DELETE` keep answering 405.
- **How a response is framed is the SDK's choice, and this amends ADR 0030**, which said every POST
  "is answered as plain JSON". Under `createMcpHandler` the answer to a 2025-era POST is framed by
  the SDK's stateless fallback, which may send the single response as an event stream that ends with
  it; an answer on 2026-07-28 is a JSON body unless the handler emits a message before its result.
  Both are valid Streamable HTTP and every conforming client accepts both. What ADR 0030 decided and
  this ADR keeps is *no session and no stream that outlives a request*, not a content type
  (reading). If the framing proves a problem in practice, #346 may keep the present JSON-only
  wiring for 2025-era requests behind the SDK's `isLegacyRequest` predicate; that is the same
  decision.
- *Built 2026-12-16 by #346*, with that variant: `isLegacyRequest` routes each authenticated request.
  A 2026-07-28 request goes to `createMcpHandler` with `legacy: 'reject'`, whose factory receives the
  app's actor in `authInfo` (§ 5); a 2025-era request goes to the stateless JSON-only transport of
  before. So a 2025-era client sees exactly what it saw before #346 — every answer one plain JSON
  body — apart from the server's version, and the one thing that changed for it is a request that
  names 2026-07-28 in its header without the envelope: it now gets the new revision's `-32602`
  instead of "unsupported protocol version" (the wire record shows both). The reason is risk, not a
  defect found: connected clients (the claude.ai connector among them) keep the framing they were
  tested with, and the variant is the SDK's documented composition, its predicate being the entry's
  own classification. On 2026-07-28 answers are plain JSON too, since no handler emits a message
  before its result, except the acknowledgement of a `subscriptions/listen` below. `server/discover` carries the SDK's default cache scope, also `private`. A
  `subscriptions/listen` is acknowledged and closed at once, in one short event stream, the server
  declaring no `listChanged`, so no stream outlives its request in either generation.
- **The server reports the app's real version** in its identity, in place of the constant `"1"`.
- **The tool list is private to its caller.** An instance administrator is offered the `admin_…`
  tools and nobody else is (#324). The specification allows a tool list to "vary by the
  authorization presented on the request", and requires cacheable results to carry a cache scope;
  the list is marked `private`, so no shared cache may store it, and is returned in the registry's
  order every time.
- **What the new revision makes possible is decided where it is built**, not here: the `extensions`
  capability for skills (#351) and interactive views (#355), and multi-round-trip requests for
  asking the user (#357). Sampling, roots and protocol logging are deprecated by the revision and
  are never adopted.

### 3. Workspace scope

#### The owner's decisions (2026-12-16)

- **One connection, several workspaces; one workspace per call.** In the owner's words
  (translated): "When a tool is called it should operate on one workspace only. What I meant is
  that, when adding the connector, I can choose which workspaces it has access to, so that I do not
  have to create a separate connection for each of them. But the operations the connector performs
  are always in the context of some workspace." So the workspaces are chosen when access is
  granted; every tool call acts in exactly one of them; a tool takes an optional `workspace`
  argument that may be left out when the connection reaches exactly one workspace. No tool works
  across workspaces.
- **"All workspaces" is an option when granting access, and it includes workspaces created later**
  (the owner: "Yes").
- **One access level for the whole grant** — read-only or read-write — **further limited by the
  user's role in each workspace** (the owner: "Agreed").
- **Personal API tokens get the same scope in a second step, and in REST a request header names the
  workspace** (the owner: "Ok").
- **Production data exists, so no migration of this milestone drops or rewrites anything** (the
  owner: "Ok"). **Authentication and authorization changes are approved** for #348 and #349,
  including their migrations, which only add data, and for #358 (the owner: "Agreed"). The approval
  a merge needs is the one recorded in each of those issues, not this paragraph.

#### The model

- **A grant's scope is a set of the user's workspaces, or all of them.** "All" is not a list taken
  at consent: it means every workspace the user is a member of *when a call is made*, so a
  workspace created or joined later is reached at once and one the user has left is not (#348).
- **The scope is chosen on the consent screen**, with the access level, and shown in Settings →
  Connected apps. It lives on the grant, in the app's database; it is not encoded in the token or in
  an OAuth scope string, so changing a grant takes effect on the next call (reading).
  *Amended 2026-12-18 by [ADR 0045](0045-identity-sources.md) § 7: in local mode. In external
  identity mode the app holds no grant, so the scope and the access level travel in the provider's
  access token, which lives an hour at most; everything else in this section applies to such a
  token unchanged (#555).*
- **Every workspace tool takes an optional `workspace`: the workspace's slug or id** (#348).
  - The connection reaches exactly one workspace: the argument may be left out. A connection made
    before #348 is such a connection and keeps working with no change on the client's side.
  - The connection reaches several: a call without the argument fails with an error that lists the
    workspaces the connection reaches.
  - The argument names a workspace the connection does not reach: the call is refused exactly as
    for a workspace that does not exist. A caller cannot tell the two apart, which is the rule
    ADR 0030's adapters already follow for a record of another workspace.
  - The argument is honoured even when it could have been left out, and must then name that one
    workspace (reading).
- **Permissions are computed per call, in the workspace of the call**: the grant's access level
  intersected with the user's roles there, through the same `resolveMemberActor` every caller
  already goes through. `admin` is never granted. A read-write grant therefore writes only where
  the user's role writes, and a role lost in one workspace is lost there on the next call.
- **`whoami` and `list_workspaces` describe the connection**: which workspaces it reaches and the
  permissions it holds in each (#348).
- **Tool names do not change and no tool is added for this** (ADR 0030 § *Versioning*): an optional
  argument and additional output fields are additive.
- **Personal API tokens follow in #349 with the same model**: a token's scope is a set of
  workspaces or all; its permission set stays one set for the whole token, intersected with the
  user's roles in the workspace of the call. Over MCP a token uses the `workspace` argument. Over
  REST a request header names the workspace, optional when the token reaches exactly one; without
  it a token that reaches several is refused with the list. The header's name is #349's choice.
  OAuth access tokens still open only `/api/mcp` (ADR 0031).
- **Existing grants and tokens keep working unchanged.** The migrations of #348 and #349 add the
  new structures and fill them from the existing rows; the existing workspace column of a grant and
  of a token stays in place, and no token value or hash changes. Removing a column would be its own
  issue with its own decision.

#### Readings this ADR adds

These follow from the decisions above but were not put to the owner. #348 and #349 build them
unless the owner decides otherwise in those issues first.

- **The workspace is still never part of an operation's own input.** ADR 0030 has one definition
  per operation and an actor that carries the workspace; that stays. The adapters choose the
  workspace before the operation runs: the MCP adapter adds `workspace` to each workspace tool's
  input schema and resolves the actor from it, and the REST adapter reads the header. Server
  actions, operation schemas and domain functions do not learn about scope, so the UI, REST and MCP
  still cannot drift apart.
- **The order of checks on a call**: the credential (shape, hash, expiry, revocation); the
  workspace of the call, from the argument or the single reachable one; that workspace is in the
  scope; the user's membership and roles there; the operation's permission. A workspace named by
  the argument that does not exist, is outside the scope, or is one the user is no longer a member
  of is the same *not found*.
- **The scope is a boundary, not a default.** A call never reads or changes a workspace outside the
  connection's scope. Today's implementation of #286 lets a token act for its user on *any*
  workspace they belong to in three tools; under this ADR `archive_workspace` and
  `restore_workspace` accept only a workspace the connection reaches, and `list_workspaces` lists
  only those. For a connection made before #348 this narrows what those three tools answer; every
  other tool behaves as before. The owner decided that a token may archive and restore (2026-11-24,
  #286), not that it may do so outside its workspace, which was #286's reading.
- **Tools that act for the user rather than in a workspace take no `workspace` argument**:
  `whoami`, `list_workspaces`, `create_workspace`, the display preferences, the administrator's
  `admin_…` tools, and those § 6 adds (sending feedback, the token and connected-app lists). With
  no workspace there is no role to intersect with, so they are checked against the connection's own
  access level or permission set. Each is something the app lets every signed-in user do — or, for
  the `admin_…` tools, something whose implementation checks the instance administrator itself
  (#324) — so a connection still never does more than its user.
- **`create_workspace` through a connection with a chosen list does not add the new workspace to
  the list**: the user chose which workspaces the app reaches. Through an "all" connection the new
  workspace is reached at once.

Left to #348, as its issue says: how the scope of an existing connection is changed (approving
again replaces the grant, as ADR 0031 has it), and what an archived workspace inside the scope does
to a call.

*Built 2026-12-16 by #348*, for connected apps (personal API tokens follow in #349):

- **Storage.** A grant carries `allWorkspaces` and, when that is false, a row per chosen workspace
  (`OAuthGrantWorkspace`). The migration adds both and fills the rows from each grant's own
  workspace column, which stays; it drops and rewrites nothing, and no token changes. That column
  now holds one workspace of the scope — the first chosen, or for "all" one the user belonged to
  when approving — and, because its foreign key still deletes the grant with the workspace, a grant
  whose scope reaches another workspace is moved to it before a workspace is deleted.
- **The consent screen** offers *Chosen workspaces* (ticked, the first one ticked by default) or
  *All workspaces*, with one access level. Every chosen workspace must be an active one of the user's.
- **Changing the scope** is approving again, which replaces the grant and ends its earlier tokens
  (ADR 0031, unchanged).
- **An archived workspace inside the scope** is not reached until it is restored: a call naming it
  is *not found*, it does not count when the argument is left out, and `whoami` leaves it out.
  `list_workspaces` with `includeArchived` lists it with no permissions, and `restore_workspace`
  restores it, both because it is in the scope.
  *Amended 2026-12-22 (#586)*: a call that names it, or names none while the connection reaches no
  active workspace, is refused as `workspace-archived`, or `workspace-deletion-scheduled` once its
  deletion is scheduled (409 over REST), so the caller learns why. Only a workspace of the scope that
  the user is still a member of is told apart this way; any other stays *not found*.
- **A connection whose scope reaches no active workspace** (all of them archived or left) is
  answered 401, as a one-workspace grant whose workspace was archived or left always was.
  *Superseded 2026-12-22 (#586)*: the credential is valid, so it is accepted. The connection reaches
  no workspace, `whoami` says so, and each call that needs one is refused with the reason. An MCP
  client takes a 401 for the end of the connection and asks for a new sign-in, which cannot help. A
  401 now means only that the credential itself is not valid.
- **Operations that act for the user** are marked as such in their implementation
  (`implementUserOperation`); the MCP adapter offers every other tool the `workspace` argument and
  resolves the caller in that workspace per call, before the operation's own checks. For a connected
  app those operations are checked against the grant's own access preset. A personal API token, and
  every REST call, still runs them with the permissions held in the token's workspace, and still
  lists, archives and restores every workspace of its user, until #349.
- **What a caller is told.** `whoami` adds `allWorkspaces` and `workspaces` (each with its
  permissions); its `workspace` is null when the connection reaches several. `list_workspaces` adds
  `permissions` per workspace, and `isTokenWorkspace` means "a call without the argument acts here".
  `list_connected_apps` adds `allWorkspaces` and `workspaces`; its `workspace` is null unless the app
  was given exactly one.

*Built 2026-12-16 by #349*, for personal API tokens, with the rules of #348 now shared by both
credentials (`src/server/access-control/workspaceScope.ts`):

- **Storage.** A token carries `allWorkspaces` and, when that is false, a row per chosen workspace
  (`ApiTokenWorkspace`). The migration adds both and fills the rows from each token's own workspace
  column, which stays — one workspace of the scope, moved to another before that workspace is
  deleted, as a grant's is. It drops and rewrites nothing, and no token value or hash changes.
- **Settings → API tokens** offers *Chosen workspaces* (the current one ticked) or *All
  workspaces*, and shows each token's scope. A token's scope is never changed: a new token is made.
- **REST: the `OSO-Workspace` header** names the workspace of a request, by slug or id (the
  thread's choice of name, which the issue left to it). It may be left out when the token reaches
  exactly one workspace; with several, the request is refused with `400 workspace-required`
  listing them; a workspace outside the scope is `404 workspace-not-found`, like one that does not
  exist; an empty header is `400 invalid-input`. Endpoints that act for the user (`/me`,
  `/workspaces`, display preferences) take no header; they are marked `actsFor: "user"` and the
  OpenAPI document describes the header on every other endpoint.
- **MCP** takes the `workspace` argument exactly as for a connected app.
- **The scope is a boundary for tokens too**: `list_workspaces` (and `GET /workspaces`) lists only
  the scope, and archiving and restoring reach only it. For a token made before #349 this narrows
  those three operations to its one workspace, as § 3 *Readings* foresaw; every other operation
  behaves as before.
- **Operations that act for the user** are checked against the token's own permission set, as a
  grant's are against its preset, no longer against the set intersected with the roles of the
  token's one workspace. Each is something the app lets every signed-in user do, or checks the
  instance administrator itself.
- **A token whose scope reaches no active workspace** is refused with 401, as a token whose one
  workspace was archived or left always was. *Superseded 2026-12-22 (#586)*, as for a connected app
  above.

### 4. What stays the app's own code

The SDK is used for what it is for: JSON-RPC, protocol negotiation and the Streamable HTTP
transport. Three things beside and above it stay the app's, deliberately.

- **Tool dispatch over the operation registry.** The server is the SDK's low-level `Server` with
  the app's own `tools/list` and `tools/call` handlers over `mcpTools`, not the high-level
  `McpServer.registerTool`. `executeOperation` already does, in a fixed order, what a tool call
  needs — permission, input validation, the call, the check of the result against the output
  schema — and REST goes through the very same function. Registering tools with the SDK would have
  it validate input and build errors itself, in its own shapes, and the two adapters would diverge.
  `createMcpHandler` accepts a low-level `Server`, so nothing forces the change. #345 or #346 may
  still adopt `registerTool` if the recorded tool list and every error test pass unchanged; that is
  a refactoring, not a new decision.
- **One error shape shared with REST.** `{ code, message, issues?, details? }` (ADR 0030, #272) is
  what a tool error carries and what a REST error carries. Protocol-level failures — an unknown
  tool, a malformed request, an unsupported revision — are the SDK's, in the protocol's own error
  codes.
- **The OAuth authorization server** (ADR 0031). The second generation of the SDK offers none: its
  only authorization-server code is the frozen copy in `server-legacy`, published as deprecated
  with the advice to use a dedicated OAuth server. ADR 0031's reasons for owning the flow — consent
  is always asked, every credential is hashed, refresh tokens rotate, a grant knows its workspaces —
  stand, and the last of them now matters more.

The JSON Schemas of a tool also stay the app's: zod's own `z.toJSONSchema` over the operation
schemas (ADR 0030). Keeping the serialized tool list within a size budget is #347.

### 5. Request checks the SDK's HTTP entry leaves to the app

`createMcpHandler` is documented as "deliberately validation-free" in two respects, and the app
answers each differently.

- **It verifies no token.** Authentication stays in front of the SDK, as today: the app reads the
  `Authorization: Bearer` header, resolves the actor, and answers a missing, unknown, revoked or
  expired token with the documented 401 and its `WWW-Authenticate` challenge *before the SDK sees
  the request*, in both generations of the protocol. Only then is the handler called, with the
  resolved actor, and the factory builds a server whose tools all run as that actor. The SDK never
  derives identity from the request.
- **It validates neither `Host` nor `Origin`, and the app adds no allow-list for them.** The
  specification asks servers to validate `Origin` to prevent DNS rebinding, and the SDK ships
  helpers for it. That attack, and cross-site request forgery with it, works by making a victim's
  browser send a request that carries authority the attacker does not hold: an ambient credential,
  or a network position. This endpoint grants nothing to either. It authenticates **only** an
  explicit bearer token, which no browser attaches on its own and an attacker's page does not have;
  it never reads a cookie; it sends no CORS headers, so a browser does not let a page on another
  origin send it that header at all; and the 401 it gives an unauthenticated request discloses only
  the address of the public metadata, built from the configured public URL and never from the
  request's `Host`. An allow-list would therefore stop no request that is not already refused, while
  it would have to be configured correctly on every self-hosted instance to avoid refusing real
  clients.

  This holds only while all of that is true. **A change that makes `/api/mcp` accept a cookie
  session, serve anything without a token, or send CORS headers must add `Origin` validation in the
  same change** and amend this ADR.

What the SDK's entry does check itself, and the app relies on: the method (405 for anything but
POST), the content type (415), what the client accepts (406), the size of the body (413, 4 MiB by
default), the agreement of the 2026-07-28 request headers with the body, and the protocol revision.
There is still no rate limiting (ADR 0030).

### 6. What is exposed and what is not

- **MCP is to cover everything the app can do** (the owner, 2026-12-16), and to be available **as a
  connector and as a plugin**, with access authorized for **specific workspaces or all of them**
  (§ 3).
- **These stay out of the API and MCP** (the owner, 2026-12-16, confirming 2026-11-24):
  - signing up, in and out;
  - DigiKey and TME credentials, which are never readable or settable;
  - resetting a workspace to demo data;
  - deleting a workspace.
- **These are added** (the owner, 2026-12-16; #352):
  - sending feedback;
  - the list of API tokens, with revoking one;
  - the list of connected apps, with disconnecting one;
  - whether a supplier integration is set up — a yes or no per supplier, never a credential value.
- **A token can never create a token** (the owner: "Agreed"). No API or MCP call issues a personal
  API token, whichever credential makes the call; creating one stays an act of the signed-in user in
  the app.
- **The plugin is generated by each instance and offered for download**; there is no public
  directory listing (the owner: "Ok"; #350). Every instance has its own address, which therefore
  never appears in this repository.
- **MCP Apps start with one pilot**: a read-only table of parts and stock (the owner: "Ok"; #355).
  Further views are written only after the owner has tried it (#356). *Built by #355:*
  [ADR 0033](0033-mcp-app-views.md) records how views are served; the owner has since asked for
  three more views on the same plumbing (#356, #359, #360).

The coverage check that keeps this true sees server actions only; #353 extends it to what a page
shows.

## Rejected

By the owner, 2026-12-16:

- **A tool that switches the "current" workspace of a connection.** It needs state kept between
  calls, which is a session, and revision 2026-07-28 removes sessions from the protocol.
- **One connector address per workspace.** The owner does not want one connection per workspace,
  and an address per workspace has no "all".
- **A public directory listing** for the connector or the plugin. Every instance has its own
  address.

## Alternatives considered

- **Staying on SDK 1.x.** It keeps working, but its fixes are promised only into January 2027 and it
  will never serve 2026-07-28, which the rest of the milestone needs.
- **Serving only 2026-07-28** (`legacy: 'reject'`). It would cut off every client that has not
  moved, for no gain: the fallback is stateless and costs no state to keep.
- **A home-made protocol implementation.** Ruled out by the owner: the SDK is used.
- **`McpServer.registerTool` for every tool.** See § 4: it trades the error shape shared with REST
  for fewer lines.
- **The workspace in each operation's input schema.** It would put scope into more than a hundred
  definitions and into REST bodies, and make the workspace something an implementation could forget
  to check; in the adapter it is resolved once, before any operation runs.
- **Workspaces as OAuth scope strings.** A scope string is fixed when the token is issued, so "all,
  including later ones" could not be expressed, and a changed grant would wait for the token to
  expire.
- **An `Origin` allow-list on `/api/mcp`.** See § 5: no request it would refuse is accepted today,
  and it adds a setting every operator must get right.

## Consequences

- ADR 0030's *Libraries* entry for the SDK, its "answered as plain JSON", and its "each bound to
  one workspace" are superseded by §§ 1–3; ADR 0031's "a grant is bound to one workspace" and its
  rejection of "tools that take a workspace" are superseded by § 3. Each of those ADRs says so where
  the statement stands. Everything else in both stays in force.
- Two generations of the protocol are served and tested side by side (#346) until the SDK drops the
  fallback or the owner decides to.
- A credential now reaches more than before: an "all workspaces" grant reaches workspaces that did
  not exist when it was approved. Its safety rests on what it rested on before — hashing,
  revocation, short-lived access tokens, the access level and the intersection with the user's roles
  in the workspace of each call — and on the consent screen saying plainly what "all" means.
- Workspace isolation moves from "the credential has one workspace" to a check made on every call.
  The integration tests of #348 and #349 are the proof: a workspace outside the scope is not found,
  whichever tool or endpoint names it.
- Three workspace tools answer less than today for a one-workspace connection (§ 3, *Readings*).
- Authentication stays in front of the SDK, so a new SDK entry point, transport or option is never
  a way around it — and never something the app may rely on for it.

## External facts, checked on 2026-12-16

They move quickly; an issue that builds on one re-checks it and records any difference in its pull
request.

- npm: `@modelcontextprotocol/sdk` 1.32.2 (2026-10-23) is the latest of the first generation;
  `@modelcontextprotocol/server` and `@modelcontextprotocol/client` are at 2.5.0 (2026-12-08), need
  Node.js 20 or later and depend on zod `^4.2.0`; `@modelcontextprotocol/server-legacy` is published
  as deprecated.
- The SDK's README, migration guide (`docs/migration/upgrade-to-v2.md`) and
  `docs/migration/support-2026-07-28.md`, and the documentation of `createMcpHandler` in the
  published package: the maintenance promise for 1.x; that serving 2026-07-28 is always an explicit
  opt-in; `legacy: 'stateless'` as the default; the factory receiving the caller's `authInfo` and
  accepting a low-level `Server`; no token verification and no `Host` or `Origin` validation in the
  entry.
- The MCP specification, revision 2026-07-28: its changelog (sessions and `initialize` removed,
  `server/discover`, cache fields, multi-round-trip requests, the deprecations), the tools page (a
  tool list may vary by authorization, never per connection) and the Streamable HTTP page (the
  `Origin` requirement).
- Claude's connector documentation: Claude registers through dynamic client registration or a
  client metadata document, always sends S256 PKCE, and finds the authorization server from the
  401's `resource_metadata`; a connector that serves skills answers `server/discover` with
  2026-07-28 and keeps answering `initialize` for the earlier revisions.
