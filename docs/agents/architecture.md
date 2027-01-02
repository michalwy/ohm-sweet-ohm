# Architecture: the rules for every server-side change

The working summary; the ADRs in `docs/decisions/` carry the decisions. When a rule here and an ADR
disagree, the ADR is the decision: fix this file. Read the file for the area as well:

| Area | File |
| --- | --- |
| Sign-in, registration, instance administration, workspace members, in-app feedback | [`accounts.md`](accounts.md) |
| An operation of the REST API or an MCP tool, their schemas and errors, MCP coverage of a page or action | [`api-and-mcp.md`](api-and-mcp.md) |
| API tokens, connected apps (OAuth), the Claude plugin and skills, MCP App views | [`connected-apps.md`](connected-apps.md) |
| Parts, categories, locations, stock, builds, the stock integrity report | [`inventory.md`](inventory.md) |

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
  the filter. A new table gets its policy in the migration that creates it
  (`isolation-tests.md` § *Row-level security*).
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
- **A transaction waits up to 30 s for a free connection** (#915), not Prisma's 2 s: requests that
  queue behind one another, as movements of one part do on its row lock, are not refused for it. It
  is set once on the client (`prisma.ts`); how long a transaction may run is a separate limit.
- **A `"use server"` module exports only server actions.** Next.js publishes every exported async
  function of such a module as an action the browser can call directly, past any authorization its
  caller performs. An internal helper that a server action calls — one that takes a transaction or a
  `workspaceId` the caller has already authorized — lives in a module without the directive,
  marked `import "server-only"` (#291, #295; examples:
  `matchingLearning.ts`, `partValueSort.ts`). `tests/unit/serverActionModules.test.ts` fails when a
  `"use server"` module exports a function that takes a transaction client.
- Authentication is Better Auth (ADR 0006); do not reintroduce development current-user shortcuts.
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

## Background jobs

- **A new job needs a class**: who waits for it (`interactive`, `soon`, `background`, `housekeeping`;
  ADR 0017 § *Priorities*). Add its kind to `JOB_KINDS` with a default in `DEFAULT_JOB_CLASS`
  (`src/server/jobs/jobClasses.ts`), and pass `sendJob` another class when somebody else waits for
  this one job. Queue and schedule only through `src/server/jobs/jobQueue.ts`.
- Priority only orders waiting jobs. Cut long `background` and `housekeeping` work into short pieces,
  or give it a queue of its own, so that it takes no place a higher job needs.
- Where the result depends on the order of two jobs about one subject, their order wins over the
  class.
- **The worker never loads the sign-in library** (`better-auth`, `src/server/auth/auth.ts`), through
  any module: with an external provider it asks the provider for its discovery document as it loads
  (#619). Keep what needs a session in a module of its own (`instanceAdminSession.ts`);
  `worker-sign-in-library.serial.ts` fails otherwise.

## Files

What people add to a record goes through `src/server/files/storedFiles.ts` (#910, ADR 0057), never into the database:

- **The record owns the rights**: pass `storeFile`, `openStoredFile` and `deleteStoredFile` the permission that the record asks for.
  Connect the file to the record in `storeFile`'s `attach`, inside its transaction.
- **Deleting the `StoredFile` row is deleting the file**: the worker takes its objects out of the store. So a record that goes has to
  take its `StoredFile` rows with it; a cascade from the file to the record's own link is the wrong way round.
- A route hands the request over with `fileOfRequest` and answers with `fileResponse`; its address is left out of the
  headers of `next.config.mjs`, as that of feedback files is.
- **A page has addresses of its own**, for the session, under `/api/workspaces/` (`equipmentFileRoutes.ts`, #897): `src/proxy.ts` leaves
  out `/api/`, and Next.js cuts a body off at 10 MB wherever the proxy looks. An upload asks for a header of ours, so that no other site
  can send one. The isolation suite tries no such route by itself: its own test does (`equipment-files.serial.ts`).
- Offer nothing about files where `keepsFiles()` is false, and never touch a store but through `FileStore`.
- `tests/integration/stored-files.test.ts` runs everything with both kinds of store; `tests/support/pictures.ts` makes pictures with hidden data.

## An open page outlives a release

People keep pages open over an update, and an action keeps its id over it (#676, ADR 0051), so **a server
action is called by pages of the release before**:

- **A new field in an action's input is optional, and what it stands for stays as it is when it is
  missing**: not cleared, not set to a default. In a form, ask `formData.has("…")` first
  (`getPartFormFields` in `createPart.ts`).
- **Any other change to an input, or to what a field means, gives the action a new name.** The old call is
  then refused before anything runs. `tests/unit/serverActionInputs.test.ts` fails on such a change and
  says how to write its record again after one that is fine. It cannot see a changed meaning: that is yours.
- A field an open page reads from an answer stays for one release after the new code stopped using it.
- **An action whose answer is shown only once (a token, a link) takes the page's build and refuses another one before
  it makes anything** (`isPageOfThisBuild`, `src/lib/pageBuild.ts`; #688): after a save that marks pages as changed or
  writes a cookie, a page of another build loads again in full, and the answer is gone. What shows it is
  under `data-shown-once`, so the page does not renew itself meanwhile. `tests/integration/shown-once.test.ts` has them all.
- **A save that marks pages as changed or calls `router.refresh()`, on a page where another part can show such a value or hold
  typed text, asks `usePageRenewal().holdsBackSave(form)` first** and is not done when it says so (#700).
- **A server action writes no cookie, unless it leaves the page: not itself, not through the sign-in library, not through
  `src/proxy.ts`.** Next.js takes one for a change of the page: it draws the page anew after every read, and loads an old one in
  full. Read the session with `getCurrentSession` or `readSession`, which never renew it; the page has it renewed (#702).
- **A save goes through `useMutation`**, which brings the page up to date after it, or calls `router.refresh()` itself.
  A read that brings something the page's own data does not know (a part's value of an attribute created since) asks
  `usePageRenewal().foundNewerData()` (#768).
- No inline server actions: the key behind the ids is public (`next.config.mjs`).
- **A route handler reads the body of a request through `src/server/boundedBody.ts`** (`/api/mcp` through
  `mcp/requestBody.ts`), also when a library reads it in the end: Next.js limits a server action's body (1 MB), a handler
  sets its own limit. At most 64 KB where people who are not signed in are answered too, 4 MiB in the REST API.
  A file for the file store is the one thing read otherwise: `fileOfRequest` and `storeFile` take it as it comes (below).
- **Every answer carries the headers of `next.config.mjs`** (#843): shown in no frame, taken for the type it declares, no
  page's address to other sites. **They replace what a route handler sets itself**: a route with a stricter policy of its own is
  left out of their `source` and has a test over HTTP (`tests/integration/replicas.test.ts`), since calling the handler
  alone does not show it.

In the browser, `useQuery` and `useMutation` bring the rest: repeated reads, a notice for a failed save that
has no `onError`, a page that renews itself (`src/app/page-renewal.ts`). A call outside them catches its
error and hands it to `usePageRenewal().saveFailed`. A fault without a known cause says `requestFailedText`,
never "database".

## Input numbers and action errors

- Server actions return a thrown domain code as it is and anything else as `internal-error`, logged
  on the server (`toActionErrorCode`, `src/server/actionErrors.ts`, #379), as the API does; never
  `error.message` of an unknown error.
- A failed query's error is logged as it is, so it carries no value of the call or of a row (#646):
  `withoutCallValues` (`src/server/db/valueFreeErrors.ts`) takes them out where the error leaves the
  client, and keeps the class, the codes, the operation, the names of constraints and the stack. A text
  is kept only for a code listed there as naming objects alone. A log line of ours names a row by its
  id, never by what somebody typed. A second database client goes through the same function.
- Numbers taken as input (#456): every quantity, price, amount, rate and count a domain function
  takes is read with `parseDecimalInput` (`src/server/numbers.ts`) or `readPlainDecimal`
  (`src/lib/plainDecimal.ts`), never with `new Prisma.Decimal(text)` alone — decimal.js takes `NaN`,
  `Infinity`, `1e3` and `0x10`, and `NaN` passes every comparison with zero. Only a plain decimal
  of at most 15 integer digits and 200 characters is accepted, rounded to the scale it is stored with before the sign and
  zero checks. A domain function that hands a computed `Decimal` to another one as a string uses
  `toFixed()`, never `toString()`, which writes `1e-8` for small values.

## Copies in the browser

The browser keeps what it has read, for 30 seconds without asking again and for five minutes at all, so that
filters and opened details do not read everything each time. When a copy is not shown again is decided in one
place, `src/app/list-copies.ts` (#776):

- **After any save that goes through `useMutation`** everything read before it goes, and what is on the screen is
  marked as old. So a save has only what its *own page* shows at that moment read again (`invalidateQueries`), also
  a count or an analysis made from what it changed. Other pages need nothing from it.
- **A list that the server draws into its page is read with `useListPages`** (`src/app/use-list-pages.ts`), never with
  `initialData` by hand: the query library ignores `initialData` where it has a copy, and takes it for any filter it
  is given with. The page passes the *plain* first page, or nothing when it could not be read, never an empty list.
- A read that asks DigiKey or TME carries `meta: SUPPLIER_ANSWER`, or each save would have it asked again.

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
