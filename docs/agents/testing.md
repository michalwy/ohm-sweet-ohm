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

**No job holds a machine only to wait for another job or run.** What comes next is a job of its own
with `needs`, which GitHub starts when the one before has ended. Short retries are fine when the job
itself ends them after about a minute, for each thing it asks for. Waiting for what the job itself
starts, tests or publishes, such as a container or a database, is work and not meant.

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
  after them, one at a time; see [`isolation-tests.md`](isolation-tests.md)), use `node:test` (not `@playwright/test`),
  and run against the isolated PostgreSQL service in `docker-compose.e2e.yml` — never the
  development database.
- **No integration test depends on the time of day.** A file that asks the app for "today" more than once
  (an exchange rate saved for today, then used) imports `tests/integration/middayClock.ts`, which starts its
  clock at noon; a run that crosses midnight UTC otherwise asks for the next day (#883).
- `pnpm test:integration` (`scripts/test-integration.sh`) starts this worktree's own container, runs
  the migration step (`pnpm migrate`: pending migrations, the job queue's tables, the app's
  restricted database role, the stored supplier credentials), and runs the tests. It does **not** reset or re-seed the database; the
  next run from the same worktree reuses the container (data on tmpfs).
- **Made-up currency codes come from `uniqueCurrency()`** (`tests/integration/currencyCodes.ts`, #821), never
  from random letters: provider rates are cached for every workspace and stay in a reused database.
- **Two database clients** (#554, ADR 0047). The code under test connects as an installation's app
  does: with the restricted role, through the scoped handles of `src/server/db/prisma.ts`, so the
  database's policies bind every call a test makes into the app. A test's own reads and writes
  (fixtures, assertions across workspaces) use `import { prisma } from "./ownerPrisma"`, a plain
  client on the migration role, which the policies do not bind. Never import the app's `prisma`
  into a test to build a fixture: it shows no workspace rows, and its type does not offer them.
- `tests/integration/tsconfig.json` with its `server-only` shim is required — do not remove it.
- Add or update integration coverage when changing inventory mutations, concurrency-sensitive logic,
  or other server-side domain rules.
- **A new tool, endpoint, server action, route or table with a workspace's data needs its entry in the
  isolation suites**, or CI fails: [`isolation-tests.md`](isolation-tests.md).
- **Several copies** (#550, ADR 0046): `replicas.test.ts` builds the app once into `.next-e2e`
  (about a minute) and starts production web processes and worker copies
  (`fixtures/worker-copy.ts`) as separate processes against the test database: shared limits, the
  ready address before and after `pnpm migrate`, a request finished while its copy stops, no job lost
  or done twice. Limits are counted in the database, so a test file that sends feedback calls
  `setRateLimitNamespace` once to keep its counts to itself.
- **A page from before an update** (#676): the same file pins the id of one server action and calls it and
  an unknown one on a production copy.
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
  reference changes nothing else), not to raise the budget. `mcpToolOutputSchemas.test.ts` (#773)
  checks on the same record that no shortened output schema is stricter than the operation's own, so
  that a client never refuses a result the app considers valid. `mcp-result-size.test.ts` checks that
  the page `list_parts` gives an MCP call by default fits Claude's tool result limits.
- **Performance is asserted by counting queries, never by timing** (#380). A test file that imports
  `tests/integration/queryCounter.ts` **first** runs the app's Prisma client with query events and
  gets `countQueries(fn)`, which counts statements and round trips to the database;
  `page-round-trips.test.ts` (#579) holds the reads of each page to a number of round trips and
  checks that none grows with the number of categories and parts; `build-query-counts.test.ts` checks that opening a build, creating one
  and analysing a shortage send as many statements with 12 candidate parts as with 2;
  `build-large.test.ts` (#379) that starting a build and assembling a unit send as many with 600
  designators of 100 parts as with 60 of 10, and prints the times for a 6,000 designator-unit start
  and a 600-designator unit; `purchase-order-receive-batches.test.ts` (#799) that receiving 60 items
  sends as many as receiving 6.

### Parallel worktrees

**Every worktree gets its own database, so sessions run the suite at the same time** (#243).
`pnpm test:integration` names the Compose project `oso-it-<cksum of the worktree's absolute path>`, lets
Docker pick the host port, exports that `DATABASE_URL`, and prints the project and the address on its
first line. Nothing to set up. Also:

- `pnpm test:db:up` starts this worktree's database and prints its `DATABASE_URL` — for running a
  single test file by hand with that variable set. On a fresh container run `pnpm migrate` with it
  first: the tests connect with the app's role, which that step creates.
- `pnpm test:db:down` stops and removes this worktree's database. *(Local-only.)* Run it when your
  task is merged; never stop another worktree's `oso-it-*` container.
- `OSO_TEST_DB_PORT=5433 pnpm test:integration` pins the host port, if you need a fixed one; two
  worktrees cannot pin the same port.
- Two runs from **one** worktree at once still share its database; that is not supported.
- CI does not use the script: its `Integration tests` job has its own Postgres service on 5433 and
  sets `DATABASE_URL` for the whole workflow.
- **CI pulls from Docker Hub as a logged-in user** (#398), because anonymous pulls are rate-limited: the
  repository secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` (read-only, the owner's) give the Postgres
  service container its `credentials`, and every job that sets up Docker Buildx or starts a database image
  runs `docker/login-action` first. **Any new job that pulls from Docker Hub gets the same login.**
  Without the secrets (a pull request from a fork, which this repository does not take) `Integration
  tests` cannot start.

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
it** (#554, ADR 0047; [`isolation-tests.md`](isolation-tests.md) § *Row-level security*). Prisma does not write it: add the `ALTER TABLE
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

Not part of the definition of done ([`collaboration.md`](collaboration.md) § *No browser verification*).
A cloud thread cannot show the owner a running stack, so this applies to a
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
