# Public API and MCP

[ADR 0030](../decisions/0030-public-api-and-mcp.md), amended by
[ADR 0032](../decisions/0032-mcp-sdk-v2-and-workspace-scope.md), is the design: REST + JSON under
`/api/v1` with an OpenAPI 3.1 document generated from zod schemas, and MCP over Streamable HTTP at
`/api/mcp` inside the app, both over **one service layer** shared with the server actions, both
authenticated by a bearer credential with a workspace scope and a permission set (effective rights =
its set ∩ the user's roles in the workspace of the call; [`connected-apps.md`](connected-apps.md)).
An area's REST endpoints and MCP tools are delivered together. Read ADR 0030's *What is exposed* list
before exposing an operation: demo reset, scheduled workspace deletion, sign-up/in/out and
DigiKey/TME credentials are never exposed.

**A new operation** is § *Operation schemas*, then the seven steps of § *REST endpoints and MCP tools*.

## Rules for any change here

- **Authentication stays in front of the SDK.** The app reads the bearer token and resolves the
  actor; a request without a valid token gets the 401 and its challenge before the SDK sees it. Never
  rely on an SDK entry point, transport or option to authenticate.
- **No `Host` or `Origin` allow-list on `/api/mcp`, on one condition**: the endpoint authenticates
  only an explicit bearer token, reads no cookie, serves nothing without a token and sends no CORS
  headers. A change that breaks any of these adds `Origin` validation in the same change (ADR 0032
  § 5).
- **Tool dispatch, the error shape and the OAuth authorization server stay the app's own code**
  (ADR 0032 § 4): tools run through `executeOperation`, not through the SDK's own validation.
- **The workspace never becomes part of an operation's input**: the adapter picks it — MCP from the
  optional `workspace` argument it adds to a tool, REST from the `OSO-Workspace` header — and
  resolves the actor before the operation runs. Every call acts in exactly one workspace.
- **A connection's scope is a boundary** (#348, #349): no operation reads or changes a workspace the
  connection does not reach, and an unreachable workspace is *not found*, like one that does not
  exist. One set of rules serves connected apps and API tokens
  (`src/server/access-control/workspaceScope.ts`).
- **An operation acts in a workspace or for the user** (#348): `implementOperation` for the first,
  `implementUserOperation` (a `UserActor`, `actor.ts`) for `whoami`, the user's workspaces, display
  preferences, feedback, the token and connected-app lists and the `admin_…` tools. A new operation
  picks its kind by whether it has a workspace to act in. Only the first kind gets the `workspace`
  argument (`workspaceArgument.ts`, taken out before `executeOperation`) or header (`rest.ts`); a REST
  endpoint of the second is marked `actsFor: "user"` in `restEndpoints.ts`, and an integration test
  checks the mark against the implementation.
- **A 401 is about the credential, never about a workspace** (#586): an MCP client answers a 401 by
  dropping the connection and asking for a new sign-in. A valid credential whose workspaces are all
  archived or left reaches none: `whoami`, the tool list and the workspace list work, and
  `resolveCallActor` (`src/server/api/callWorkspace.ts`, both adapters) refuses each call that needs a
  workspace with `workspace-archived`, `workspace-deletion-scheduled` (these two only for a workspace
  of the scope that the user is a member of) or `workspace-not-found`.
- **Asking the user during a call** (#357, [ADR 0044](../decisions/0044-mcp-elicitation.md),
  `src/server/mcp/elicitation.ts`): a client that declares elicitation is asked for a missing exchange
  rate, for the location of a received part line without one, and to confirm a tool in
  `CONFIRMED_TOOLS`; every other client gets the plain result. A new tool that deletes something or
  ends it for good goes on that list, and `tests/integration/mcp-elicitation.test.ts` calls it. One
  that does so to several records at once lists them all in its question and ties the answer to them
  (`confirmPartDeletion`, #687, ADR 0044 point 6). A new situation that asks is a product decision for the owner, never a thread's.

### How `/api/mcp` serves two protocol generations

`src/server/mcp/server.ts` (#345, #346), on the SDK's second generation (`@modelcontextprotocol/server`;
`…/client` in the tests). The endpoint is stateless: one server per POST, bound to that request's
actor, built by `createMcpServer`. After the method check (405) and authentication (401), the SDK's
`isLegacyRequest` routes: a 2026-07-28 request (the `_meta` envelope) to a module-level
`createMcpHandler(factory, { legacy: 'reject' })`, which receives the actor and the offered tools in
`authInfo.extra`; a 2025-era request to the stateless `WebStandardStreamableHTTPServerTransport` with
`enableJsonResponse`, because the SDK's own fallback would answer with an event stream instead of one
plain JSON body. The body is read before that, by `requestBody.ts` (#644): at most 8 MiB, and at most
2 calls over 4 MiB held at once. `tools/list` carries `cacheScope: 'private'` on 2026-07-28 (`cacheHints`), as does
`server/discover` by default; `subscriptions/listen` is acknowledged and closed at once, because the
server declares no `listChanged`. What a client sees on the wire is recorded
([`testing.md`](testing.md) § *Integration tests*).

## Operation schemas

Every operation the API and MCP expose is defined **once**, with zod (#272), in a pure module next to
its domain code (`src/server/<area>/<area>Operations.ts`; no `server-only`, no Prisma, so unit tests
can load it). `defineOperation` (`src/server/api/operations.ts`) takes:

- `name` — the MCP tool name: snake_case, verb first (`list_units`, `receive_purchase_order`);
  stable once released (ADR 0030), so a replacement is a new name;
- `description` — one sentence an agent can act on;
- `permission` — the permission key the operation needs, checked on the actor;
- `input` — a `z.object` of what the caller sends, **never the workspace**; list operations spread
  `listPageInputShape` and return `listPageOutputSchema(item)` (`src/server/api/listSchemas.ts`);
- `output` — what the operation returns;
- `maxTextLength` — only where files travel as text (`send_feedback`).

A list or a text that needs no limit of its own gets none in its schema: before the schema is read,
`parseOperationInput` refuses a list or record of more than 5,000 entries and a text of more than 20,000
characters (`inputBounds.ts`), so the limit is not repeated in every tool's description. What costs more
than its input is long has a limit in the domain (`src/lib/designators.ts`, `src/lib/buildSize.ts`).

Every field carries `.describe()`. Schemas stay within what JSON Schema can say — no transforms or
refinements whose meaning the generated schema would lose. From the definition:

- `parseOperationInput(operation, raw)` validates input and returns the data or the shared
  `OperationError` — `{ code: "invalid-input", message, issues: [{ path, code, message }] }` — the one
  error shape REST and MCP both return; other failures use the same shape with the domain's
  kebab-case error code;
- `getOperationJsonSchemas(operation)` gives the input and output JSON Schemas (draft 2020-12, the
  dialect of OpenAPI 3.1 and of MCP tool definitions), via zod 4's native `z.toJSONSchema`.

The server action for the same operation validates its input through the same schema, so the UI, REST
and MCP accept the same shapes (worked example: `listUnitsOperation` and `getUnitsPageForWorkspace`):
`parseActionInput(operation, raw)` (`src/server/api/actionInput.ts`, #280) does it in one line and
throws the `invalid-input` code as the actions' domain errors are thrown. An action whose fields are
named differently from the operation's (`locationId` for `id`) maps them in the call; the schema strips
the workspace slug.

`permission` is `null` only for an operation any authenticated actor may call — `whoami`,
`send_feedback` and the reporter's own `…_my_feedback` — and for the instance administrator's `admin_…` operations (#324), whose
implementations check the administrator themselves. Everything else names a key.

## REST endpoints and MCP tools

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
   **A file is the body, not JSON** (#911): `restFileUpload` takes one as the request, its other input in the query
   string, and `restFileDownload` answers with one. Their entries say `file: "request"` or `"response"`, and their operations,
   which have the tool's name, are kept out of `*Operations.ts` (`equipmentFileEndpoints.ts`), where a name stands once. The
   address of a download goes into `ALL_BUT_FILES` of `next.config.mjs`.
   A database constraint error is turned into the domain's code by `withDomainErrors`
   (`src/server/api/domainErrors.ts`, #278), never left as an `internal-error`.
3. **MCP**: `defineMcpTool(title, implementation, behavior)` appended to `mcpTools`
   (`src/server/mcp/tools.ts`). `behavior` is explicit — `{ readOnly: true }`, or
   `{ readOnly: false, destructive, idempotent? }` — and becomes the tool's annotations; a delete or
   overwrite is `destructive: true`, and a tool that reaches outside the app (the supplier lookup)
   adds `openWorld: true`.
   **The tool list has a size budget** (#347), so a shape several tools return (a purchase order, a
   build, a part, …) is described in full at one place of one tool and referred to by name everywhere
   else, in that tool too (`describedBy` and `at`, `src/server/mcp/sharedShapes.ts`). A new tool that returns such a shape gets the
   reference by itself; a new large shape returned by two tools is added to the list when
   `mcpToolListBudget.test.ts` reports it, and a smaller one may be when the list needs the room. Do
   not try `$ref`s instead: MCP allows only a schema's own `$defs`, and those made the list larger.
   What a tool returns is still checked against the full zod schema, and REST's OpenAPI is untouched.
   A client checks it against the shortened one, so shortening may only leave things out, never say
   something else (#773, `mcpToolOutputSchemas.test.ts`).
   **Every description is paid for in every conversation**, so write what the schema does not say
   (#691): not the enum's values, the `format`, a numeric bound or a `pattern` again, nor what the
   field's name says (`"From list_attributes."` on `attributeId`, not "The attribute's id, from …").
   A description that only repeats the field's name (`"Build id."` on `buildId`) stays in zod and is
   left out of `tools/list` (`src/server/mcp/nameEchoes.ts`), and a nullable plain value is written there
   as `"type": [..., "null"]` (`nullableTypes.ts`, #787) and `minLength: 1` is left out (`server.ts`, #788; the server still refuses an
   empty text). An object of a result that always has all its fields has no `required` list there
   (`requiredFields.ts`, #892): the server's instructions say how to read that, one with a field that may be
   missing keeps its list, and one whose every field may be missing says so in its description ("any field
   may be missing"). All of this needs nothing else in the operation. **Say a thing once in a tool**: what
   the argument's description says (that null clears it, its default, its example) is not in the tool's
   description as well. Never shorten away an error code, a
   condition or where a value comes from.
   **A list tool's page is 15 items over MCP when the call names no `pageSize`** (`listPageSize.ts`),
   50 over REST and in the app: a model reads it, and Claude Code moves a text result over 50,000
   characters to a file.
   **A tool that changes a purchase order answers its summary**, not the order (#793): it is registered
   with `answerOrderSummary(implementation)` (`src/server/mcp/orderSummaryAnswers.ts`), which replaces
   the whole order in the operation's output and result by what `list_purchase_orders` gives. The
   operation and REST keep the whole order. Register a new tool that changes an order the same way.
4. **Integration tests** for the area's endpoints and tools.
5. **User guide**: add the area's row — or its endpoints and tools to an existing row — to the
   table under *What is available* in `docs/user-guide/api-and-mcp.md` (#287), with REST paths
   relative to `/api/v1`.
6. **Coverage** (#276, #352): every exported function of a `"use server"` module has an entry in
   `src/server/mcp/coverage.ts` — `{ tool }` (the MCP tool doing the same thing), or `{ excluded }`
   with the reason, **citing the owner and a date** ("the owner, YYYY-MM-DD"): a gap left by a
   thread's own reading is not an exclusion. `{ pending: "#NNN" }` names the open issue that will add
   the tool. Server actions are declared in modules, never inline.
7. **Pages** (#353): every `page.tsx` under `src/app` has an entry in `pageCoverage` (same file) —
   `{ tools: [...] }` naming the MCP tools that return what it shows, `{ excluded }` citing the owner,
   `{ showsNoData }` for a page that only redirects, or `{ pending: "#NNN" }`. When a page starts
   showing something new, add the tool that returns it to its entry.

`tests/unit/mcpCoverage.test.ts` fails on an action or page without an entry and on an entry without
its action or page; `tests/integration/api-mcp.test.ts` on a named tool the registry does not offer.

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
/ `invalid-json` / `invalid-…` / `missing-…` / `…-required`, 413 `body-too-large` (over 4 MiB) and `file-too-large` (over the installation's limit), 502 `…-request-failed` (a supplier did not answer, #285), 409 any other domain code, 500
`internal-error` for anything that is not a domain code (its message is logged, never sent). MCP
returns the same object as a tool error (`isError`, JSON text). Both authenticate **only** a
`Authorization: Bearer` token (`bearer.ts`) through `resolveWorkspaceActor`; cookies are never read.
