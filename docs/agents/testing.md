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
request and every push to `main` or a `v*` tag.

## Unit tests

Unit tests must not import Prisma or any server infrastructure — pure logic only.

## Integration tests

- They live in `tests/integration/`, use `node:test` (not `@playwright/test`), and run against the
  isolated PostgreSQL service in `docker-compose.e2e.yml` — never the development database.
- `pnpm test:integration` (`scripts/test-integration.sh`) starts this worktree's own container, applies
  pending migrations, and runs the tests. It does **not** reset or re-seed the database; the next run
  from the same worktree reuses the container (data on tmpfs).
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
  gets `countQueries(fn)`; `build-query-counts.test.ts` checks that opening a build, creating one
  and analysing a shortage send as many statements with 12 candidate parts as with 2;
  `build-large.test.ts` (#379) that starting a build and assembling a unit send as many with 600
  designators of 100 parts as with 60 of 10, and prints the times for a 6,000 designator-unit start
  and a 600-designator unit.

### Parallel worktrees

**Every worktree gets its own database, so sessions run the suite at the same time without waiting
for each other** (#243). Before, the compose file published host port 5433 under Compose's default
project name (the directory's basename): a second worktree's container failed with `Bind for
0.0.0.0:5433 failed: port is already allocated` — reproduced 2026-11-24 with two worktrees — and two
worktrees with the same basename would have shared one database. Now the script:

- names the Compose project `oso-it-<cksum of the worktree's absolute path>`, so each worktree has
  its own container, and the same worktree always finds its own again;
- lets Docker pick the host port (`127.0.0.1:0`) and reads it back with `docker compose port`, then
  exports that `DATABASE_URL` for `prisma migrate deploy` and the tests. It prints the project and
  the address on its first line.

Nothing to set up: run `pnpm test:integration` from any worktree. Also:

- `pnpm test:db:up` starts this worktree's database and prints its `DATABASE_URL` — for running a
  single test file by hand with that variable set.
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
  Buildx runs `docker/login-action` first, so BuildKit's own image and the Dockerfile's base image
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
