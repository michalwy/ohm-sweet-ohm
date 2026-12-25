# Isolation tests: what a new tool, action, route or table must add

Two suites prove that no request reaches another workspace, and both fail CI until something new has
its entry: § *Adding a path* and the list at the end of § *Row-level security*. What
[`testing.md`](testing.md) says about the integration tests holds for them.

## Workspace isolation

**`workspace-isolation.serial.ts` proves that nothing a person can call reaches a workspace they do
not belong to** (#551). It runs in `pnpm test:integration` (so in CI's `Integration tests`) and
fails CI both when a call crosses workspaces and when a path has no isolation test.

It is a **serial suite**: files named `*.serial.ts` run after all `*.test.ts` files, one at a time
(a second step of `scripts/test-integration.sh` and of CI's `Integration tests` job). The `*.test.ts`
files run in parallel, and a suite that creates records of every kind — feedback reports among them
— made a parallel file that counts across the whole database (feedback needing attention) fail. Give
a new suite that suffix only for that reason; to run it alone: `pnpm exec tsx --tsconfig
tests/integration/tsconfig.json --test tests/integration/workspace-isolation.serial.ts` with this
worktree's `DATABASE_URL` (`pnpm test:db:up`).

**What it does.** `isolation/fixture.ts` signs up two people and gives each a workspace of their own
(A and B) from the "parts and orders" preset, plus a record of every kind a probe can name:
attributes and options, prices, exchange rates, designs, BOM lines, builds (allocating, started, one
unit received), purchase orders and costs, shopping lists, matchings, stock entries, feedback,
an API token and a connected app scoped to that one workspace; workspace B also gets the supplier
rows a test cannot create through a call. The first person then calls **everything** with
workspace A's credentials — an API token and a connected app over MCP, the API token over REST
(`OSO-Workspace` header), and the browser session for server actions — and each probe runs:

- with **every identifier from workspace B**, and, when it names more than one, once per identifier
  with only that one from B (the way to attach B's part to A's order); a probe that names no
  identifier runs once in A;
- once more **naming workspace B** itself (MCP `workspace` argument, REST header, the action's
  workspace slug) with A's identifiers, which must be refused (`workspace-not-found` over MCP and
  REST).

An answer — result or error — must contain no identifier of B (every row id of B, its slug, its
owner, the fixture's marker values); a refusal must be a not-found or permission-denied kind, or a
code the probe lists with its reason (`REFERENCE_REFUSALS` covers "invalid category/unit/parent…",
which is how a foreign reference is refused). An `invalid-input` or `internal-error` in A means the
probe is broken, not that isolation holds. Afterwards **every row of workspace B is exactly as
before** (`isolation/snapshot.ts` reads all tables with a `workspaceId`, their child tables and B's
user row), and no row of A holds an identifier of B.

**Completeness checks** (in the same file, under `completeness`):

| Check | Fails when |
| --- | --- |
| every MCP tool has probes | a tool (member or admin) has no entry in `isolation/operationProbes.ts` (REST endpoints map to tools, so they are covered with them) |
| every server action has probes | an export of a `"use server"` module (the scanner shared with `mcpCoverage.test.ts`) has no entry in `isolation/actionProbes.ts`, or its exclusion has no reason, or an entry is stale |
| every route handler | a `route.ts` under `src/app/api` is neither a REST endpoint nor listed in `ROUTES_OUTSIDE_THE_REST_API` with a reason |
| the row comparison covers every table | a table has no `workspaceId`, is not a known child table (`CHILD_TABLES`) and is not in `TABLES_WITHOUT_WORKSPACE_ROWS` with a reason |
| B has a row in every compared table | the fixture leaves a compared table empty for B (only `EMPTY_TABLES_OF_B` may be, with the reason) |

**By design across workspaces.** What a member may see beyond their workspace is stated on the
probe (`byDesign`) and tested as such: their own user, workspaces, preferences, tokens, connected
apps and feedback (`whoami`, `list_workspaces`, `list_my_feedback`…); published exchange rates,
which are instance-wide, while a manual rate stays the workspace's own (`get_exchange_rate`, checked
against B's different rate for the same day); supplier credentials, which are each workspace's own
(`get_supplier_integrations` shows A's none although B has both); and the instance administrator's
tools, which reach every workspace and are refused to a member.

**Adding a path.** A new tool, endpoint, action, route or table fails the completeness check above
until it gets an entry:

- **an MCP tool or REST endpoint** — add `name: probe(({ id, fresh }) => ({ … }))` to
  `operationProbes.ts`: the input of a valid call, with every identifier through `id("…")` and every
  new name through `fresh("…")`. Need a record the fixture lacks? Create it in
  `createIsolationSide` and add its key to `WorkspaceIds`. A tool that acts for the user or the
  instance gets `byDesign("what it may see", …)`; a refusal code other than not-found or
  permission-denied is listed in the probe's `refusals` with the reason. An operation that answers one
  result per id it was sent says why in `notFoundResults` (`delete_parts`, #687): the id of a bare
  `part-not-found` result is then not taken for a leak, and everything else in the answer still is;
- **a server action** — add `name: probe(module.action, ({ id }, workspaceSlug) => [ … ])` to
  `actionProbes.ts` under its file (`userProbe` for one that names no workspace). Set
  `notInOwnWorkspace` for one that would destroy the fixture when run in A (archive, reset), and
  `otherWorkspace` for one that is meant to accept B's slug; an export that is no action at all (sign
  in, sign out) gets `{ excluded: "reason" }`;
- **a route handler outside `/api/v1`** — list it in `ROUTES_OUTSIDE_THE_REST_API` with why it names
  no workspace or which suite covers it;
- **a table** — give it a `workspaceId`; a child table without one goes in `CHILD_TABLES` with its
  parent key, a table with no workspace rows in `TABLES_WITHOUT_WORKSPACE_ROWS` with the reason. Then
  give workspace B a row in it in the fixture.

The suite takes about 35 seconds. It and the database's policies (§ *Row-level security*) are two
nets under the same code: with `workspaceId` dropped from the `where` of one mutation (for example
`updateUnit` in `src/server/units/unitMutations.ts`) the suite stays green, because the database
refuses the write. To see the suite itself catch that leak, open the second net too: run it with
`OSO_APP_DATABASE_URL` set to the test database's `DATABASE_URL`, so that the app connects as the
tables' owner, and the server-action sweep and the row comparison fail.

## Row-level security

**`row-security.serial.ts` asks the database itself** (#554, ADR 0047): it connects with the app's
restricted role and plain SQL, no app code in between, and checks for **every** protected table
that a session acting for no workspace reads nothing and cannot insert, update or delete; that a
session acting for workspace A sees A's rows only and cannot write B's or move a row to B; each
named way through (`user_scope`, `workspace_directory`, `workspace_address`, `retention_sweep`, `workspace_invitation`) one
by one, with what it shows and that it cannot write; and what the role may not do at all (create,
alter, drop, `TRUNCATE`, change a policy, write the migration history, bypass row security). It also
runs the app's handles against each other: hundreds of single operations and shared read
transactions (`readWorkspace`) for two workspaces at once, on fewer connections than there are
reads. `connection-pool.test.ts` covers the layer under them, a connection that sends `BEGIN`
together with the scope (#579): the scope is set before the first query, is gone after the
transaction, and nothing held back reaches the connection's next user.

Its **coverage check** reads the catalog and fails when a table is in none of its lists, when a
listed table has no row-level security or no `workspace_scope` policy, and when the database holds a
policy the file does not name. So:

- **a new table with a workspace's data** enables row-level security and creates its
  `workspace_scope` policy **in the migration that creates the table** (copy the form from
  `prisma/migrations/20261218180000_row_level_security`: the equality on `workspaceId`, or the
  `EXISTS` on the parent for a child table), and is added to `WORKSPACE_TABLES` or `CHILD_TABLES`
  in that file; the isolation fixture gives both workspaces a row (*Adding a path* above);
- **a new table of the instance's own** goes in `INSTANCE_TABLES` with its reason, in ADR 0047's
  table, and in the `InstanceModel` type of `src/server/db/prisma.ts`;
- **a new way through** (a read that is not one workspace's) is a named read-only policy with its
  own test and its row in ADR 0047, never a wider existing one. First try to restructure the read
  so that it needs none.

`database-roles.serial.ts` covers the roles on a server that several installations share: it
creates a second installation in its own database with an ordinary migration role and differently
named roles, runs `pnpm migrate` there, checks that neither installation's roles can connect to the
other's database, and runs this file and the isolation suite inside it; then the manual route (a
migration role that may not create roles) and an update from the previous schema (the policies and
the role arrive, the owner's connection keeps working, no row changes). It creates and drops
databases and roles named `oso_bench_…`, `oso_manual_…` and `oso_update_…` on the test server, and
takes about two minutes.

To see the direct test catch a hole, drop one policy as the owner
(`DROP POLICY workspace_scope ON "Unit"`) or create a table with a `workspaceId` and no policy: the
coverage check and that table's tests fail.
