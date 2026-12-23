# Testing

## Which suite, when

A suite runs when it could see the change. A documentation-only change runs none. The report — and
the PR body — says which suites ran, which did not, and why.

| Command | Covers | Required when |
| --- | --- | --- |
| `pnpm lint` | ESLint over the repository, minus the ignores in `eslint.config.mjs` | any change to source files. Fix every error; warnings may stay. |
| `pnpm typecheck` | Prisma codegen, `next typegen`, `tsc --noEmit` | any change to TypeScript or the Prisma schema |
| `pnpm test:unit` | `tsx --test tests/unit/**/*.test.ts` — pure logic | changes to logic those tests reach |
| `pnpm test:integration` | server-side tests against a real PostgreSQL | any change to server-side mutations, domain logic, or concurrency-sensitive code |

CI runs the same suites as `Static checks`, `Unit tests` and `Integration tests` on every pull
request, and on `main` when the tree there has not been tested yet.

### One test per tree

**A tree that a green run has tested is not tested again** (#606,
[ADR 0048](../decisions/0048-test-a-tree-once-check-the-image-that-is-published.md)). A git *tree* is
the content of all files; two commits with the same tree hold the same code.

- Every CI run keeps an artifact `tested-tree-<tree>`, named after what it checked out. For a pull
  request that is its merge with `main` at that moment, so it equals what a merge puts on `main` as
  long as `main` has not moved since.
- On a push to `main` the job `Tested tree` looks for a green run with the tree that landed, in which
  every suite ran (`scripts/ci/tested-tree.sh`). It finds one: the suites are skipped. It finds none,
  or cannot look: they run. A pull request always runs them.
- A pull request from a fork does not count, nor does a run started by hand.
- A release asks the same question ([`release-versioning.md`](release-versioning.md) § *The release
  gate*).

A suite that depends on something outside the tree (the day, a service) is therefore not repeated by
the merge. That is a defect of the suite: *A result that depends on where it runs is a defect*, below.

## Unit tests

Unit tests must not import Prisma or any server infrastructure — pure logic only.

## Integration tests

- They live in `tests/integration/` as `*.test.ts` (run in parallel) or, rarely, `*.serial.ts` (run
  after them, one at a time; see *Workspace isolation*), use `node:test` (not `@playwright/test`),
  and run against the isolated PostgreSQL service in `docker-compose.e2e.yml` — never the
  development database.
- `pnpm test:integration` (`scripts/test-integration.sh`) starts this worktree's own container, runs
  the migration step (`pnpm migrate`: pending migrations, the job queue's tables, the app's
  restricted database role), and runs the tests. It does **not** reset or re-seed the database; the
  next run from the same worktree reuses the container (data on tmpfs).
- **Two database clients** (#554, ADR 0047). The code under test connects as an installation's app
  does: with the restricted role, through the scoped handles of `src/server/db/prisma.ts`, so the
  database's policies bind every call a test makes into the app. A test's own reads and writes
  (fixtures, assertions across workspaces) use `import { prisma } from "./ownerPrisma"`, a plain
  client on the migration role, which the policies do not bind. Never import the app's `prisma`
  into a test to build a fixture: it shows no workspace rows, and its type does not offer them.
- `tests/integration/tsconfig.json` with its `server-only` shim is required — do not remove it.
- Add or update integration coverage when changing inventory mutations, concurrency-sensitive logic,
  or other server-side domain rules.
- **Several copies** (#550, ADR 0046): `replicas.test.ts` builds the app once into `.next-e2e`
  (about a minute) and starts production web processes and worker copies
  (`fixtures/worker-copy.ts`) as separate processes against the test database: shared limits, the
  ready address before and after `pnpm migrate`, a request finished while its copy stops, no job lost
  or done twice. Limits are counted in the database, so a test file that sends feedback calls
  `setRateLimitNamespace` once to keep its counts to itself, as they were when they lived in memory.
- **The MCP wire record** (#345): `mcp-wire-record.test.ts` compares what `/api/mcp` answers on the
  wire — the complete `tools/list` for a member and for an instance administrator, `initialize`, the
  unknown-tool error, the protocol revisions served and, on revision 2026-07-28 (#346),
  `server/discover` and a `tools/list` that must be the member's record plus only the cache fields
  that revision adds — with the JSON files in
  `tests/integration/records/`. A change meant to alter what an MCP client sees (a tool, a
  description, a schema, a revision) rewrites them in the same pull request with
  `OSO_UPDATE_MCP_RECORD=1` set for that test file, and the diff of those files shows the change; a
  change not meant to alter it leaves them alone and must pass. One tool sits on one line, so the
  diff names the tools touched. Two pull requests that both change the record conflict there: the
  second rebases and regenerates.
- **The MCP tool list has a size budget** (#347): `tests/unit/mcpToolListBudget.test.ts` reads that
  record and fails when the whole list (member and administrator tools) passes its budget, or when
  a schema of 1,000 characters or more is written out by two tools. The fix is to describe the
  shape once, in `src/server/mcp/sharedShapes.ts` (`mcpSharedShapes.test.ts` checks that a
  reference changes nothing else), not to raise the budget. `mcp-result-size.test.ts` checks that
  the page `list_parts` gives an MCP call by default fits Claude's tool result limits.
- **Performance is asserted by counting queries, never by timing** (#380). A test file that imports
  `tests/integration/queryCounter.ts` **first** runs the app's Prisma client with query events and
  gets `countQueries(fn)`, which counts statements and round trips to the database;
  `page-round-trips.test.ts` (#579) holds the reads of each page to a number of round trips and
  checks that none grows with the number of categories and parts; `build-query-counts.test.ts` checks that opening a build, creating one
  and analysing a shortage send as many statements with 12 candidate parts as with 2;
  `build-large.test.ts` (#379) that starting a build and assembling a unit send as many with 600
  designators of 100 parts as with 60 of 10, and prints the times for a 6,000 designator-unit start
  and a 600-designator unit.

### Workspace isolation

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
  permission-denied is listed in the probe's `refusals` with the reason;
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

### Row-level security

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

### Parallel worktrees

**Every worktree gets its own database, so sessions run the suite at the same time without waiting
for each other** (#243). Before, the compose file published host port 5433 under Compose's default
project name (the directory's basename): a second worktree's container failed with `Bind for
0.0.0.0:5433 failed: port is already allocated` — reproduced 2026-11-24 with two worktrees — and two
worktrees with the same basename would have shared one database. Now the script:

- names the Compose project `oso-it-<cksum of the worktree's absolute path>`, so each worktree has
  its own container, and the same worktree always finds its own again;
- lets Docker pick the host port (`127.0.0.1:0`) and reads it back with `docker compose port`, then
  exports that `DATABASE_URL` for `pnpm migrate` and the tests. It prints the project and the
  address on its first line.

Nothing to set up: run `pnpm test:integration` from any worktree. Also:

- `pnpm test:db:up` starts this worktree's database and prints its `DATABASE_URL` — for running a
  single test file by hand with that variable set. On a fresh container run `pnpm migrate` with it
  first: the tests connect with the app's role, which that step creates.
- `pnpm test:db:down` stops and removes this worktree's database. *(Local-only.)* Run it when your
  task is merged; never stop another worktree's `oso-it-*` container.
- `OSO_TEST_DB_PORT=5433 pnpm test:integration` pins the host port, if you need a fixed one; two
  worktrees cannot pin the same port.
- Two runs from **one** worktree at once still share its database; that is not supported.
- A container left by the old setup (`<directory>-db-e2e-1` on port 5433) is no longer used and can
  be removed by its owner.
- CI does not use the script: its `Integration tests` job has its own Postgres service on 5433 and
  sets `DATABASE_URL` for the whole workflow.
- **CI pulls from Docker Hub as a logged-in user** (#398): Docker Hub rate-limits anonymous pulls
  from the runners' shared addresses, which turned `main` red on 2026-12-16. The repository secrets
  `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` (a read-only personal access token, owned by the
  owner) give the Postgres service container its `credentials`, and every job that sets up Docker
  Buildx or starts a database image runs `docker/login-action` first, so BuildKit's own image and the Dockerfile's base image
  are pulled authenticated. Without the secrets (a pull request from a fork) the login steps are
  skipped, but `Integration tests` cannot start: GitHub rejects empty service `credentials`. This
  repository takes no fork pull requests. Any new job that pulls from Docker Hub gets the same login.

## Migrations

Database schema changes are product decisions. Never run `prisma migrate dev`, `prisma migrate reset`
or `prisma db push` — locally they touch the owner's development database. Generate only the migration SQL:
`pnpm exec prisma migrate dev --create-only --name <name>`. The migration is applied the next time
the user runs the stack. Do not try to fix migration checksum drift by resetting a database.

The schema and the migrations must describe the same database (#304). To check, migrate this
worktree's test database and diff it against the schema; it must print `No difference detected.`:

```bash
export DATABASE_URL=$(pnpm -s test:db:up | tail -1)   # this worktree's database, never the dev one
pnpm exec prisma migrate deploy
pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
```

A generated migration that contains statements you did not ask for is drift: fix it in its own
issue, not by deleting the lines silently. Hand-written SQL must use the names and types Prisma
derives from the schema — or the schema must say what the SQL does (for example `@db.Decimal`
without precision for an unconstrained `NUMERIC`), never the other way round.

**A table for a workspace's data gets its row-level security policy in the migration that creates
it** (#554, ADR 0047; § *Row-level security* above). Prisma does not write it: add the `ALTER TABLE
… ENABLE ROW LEVEL SECURITY` and `CREATE POLICY workspace_scope …` lines by hand. Policies are not
part of the Prisma schema, so the drift check above does not see them; the direct database test
does. **No migration creates, names or grants to a role**: roles are the installation's, and the
migration step gives the app's role its rights on new tables (default privileges).

**A column of text people write that the app sorts by or searches names its collation** in the
migration that creates it, also by hand ([`architecture.md`](architecture.md) § *Lists at scale*, #584).

### Expand first, contract later

An installation should update without a stop: the new version starts beside the running one and takes
over, and going back to the previous version stays possible (the owner, 2026-12-18, #549). For a moment
old and new code use the same database, so **every schema change must also work with the code of the
release before it** ([`release-versioning.md`](release-versioning.md) says what that release is).

- **Expand first.** In the release where code starts to use a new shape, a migration only **adds**: a
  table, a column that is nullable or has a default, an index, a looser constraint.
- **Contract later.** Dropping or renaming a table or a column, tightening a constraint, or changing a
  column's meaning happens in a **later release**, once no released code uses the old shape. A rename
  is add, copy, switch, and drop in a later release.
- **A pull request with a migration says in its description why the code of the latest release still
  works against the new schema.**

This rule is in addition to the guardrail on migrations that drop or rewrite data
([`merge-checklist.md`](merge-checklist.md) § 2), which stays as it is.

## End-to-end tests

Browser-level e2e testing is paused, and its scripts are gone from `package.json`. Do not add e2e
test files until the e2e infrastructure is rebuilt (tracked in the backlog, #110 onward).

## Browser verification — only when the owner asks

Not part of the definition of done; see `collaboration.md` § *No browser verification* for the
decision and its reason. A cloud thread cannot show the owner a running stack, so this applies to a
local session. When the owner has explicitly asked for a browser check:

- start the dev server in webpack mode, for example `pnpm exec next dev --webpack -p 3002` — Turbopack
  has repeatedly produced unstable dev-server failures here;
- stop any server you started before finishing the turn. The owner tests through Docker Compose; do not
  leave servers running for him.

## Generated and ignored files

`next-env.d.ts` is generated by Next.js and deliberately ignored, because `next dev` and
`next typegen` rewrite it differently.

## A result that depends on where it runs is a defect

Fixed 2026-09-08, and recorded because the shape recurs: `pnpm lint` used to report **93 errors
locally and zero in CI**, all of them in `site/dist/**` and `site/.astro/**` — the Astro site's build
output, gitignored, and never built by CI. The lint rule was unrunnable as written on any machine
where the site had been built, and CI structurally could not reveal it. `eslint.config.mjs` now
ignores both paths; the site's own sources are still linted. A divergence between your result and
CI's is a defect in the check, not something to work around.
