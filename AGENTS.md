# Agent Instructions

**OhmSweetOhm** (OSO, package `ohm-sweet-ohm`) is a web app for managing a home electronics workshop:
desktop browsers only, English first, more languages later. A part is a real purchasable electronic
part, identified by its manufacturer organization and catalog number, unique within a workspace by
that pair. The project is intentionally vibe-coded: preserve product intent, invent no requirements.

It is worked through a **Claude Code Project** (#247): the owner talks to one **project conversation**,
which writes the issues and starts one **cloud thread** per ready issue. If you are a thread, the issue
is your whole brief: **its body plus its comments**, which diverge silently, so read both.

**This file holds every rule that applies to every task, once.** The topic files hold the rest: read
the ones your change touches before you change it, and no others. A long document (an ADR, the overview,
a user guide page) is read by section: `grep -n '^#' <file>`, then that range.

## Rules

**Deciding**

- **You ask the owner nothing.** An undecided point gets the most reasonable reading, recorded in the
  pull request under **Decisions taken without the owner**, and work carries on. **A domain rule is
  never yours to settle** — inventory rules, labels, part states, suppliers, purchase orders, storage
  hierarchy, import formats, pricing: the owner decides those in the project conversation before the
  issue is written. Stop at what the issue settles and say so in your reply.
- Do only what the issue asks. Small, reversible changes; preserve existing user changes; do not
  rewrite unrelated files. A framework, library or major pattern needs an ADR in `docs/decisions/`.
- One thread owns its issues end to end. **Threads do not talk to each other**, and none starts and
  then waits for another. Findings and backlog ideas go in your reply, never into new issues or a local
  `TODO.md`: GitHub Issues are the backlog, and the project conversation writes them.
- **Hard guardrails.** A pull request that does one of these, or goes beyond its issue, is **not merged
  unless the issue records the owner's decision to do it**; report it instead: removes, skips or weakens
  tests or checks; touches secrets, the deploy or CI triggers, or the ruleset; adds a migration that
  drops or rewrites data; changes what is sent to DigiKey or TME.
- **No thread deploys**, and none can reach the owner's instance. A release is a deploy, cut only on the
  owner's explicit word in the project conversation. Hosting is managed outside this **public**
  repository: it holds no infrastructure details, and an infrastructure change you need is reported to
  the project conversation, never made or described here.

**Working**

- **Start from a fresh `main`**, before reading anything in the tree: `git fetch origin main`, cut the
  branch, `pnpm install`, `pnpm prisma:generate`, each alone, each exit status read
  ([`collaboration.md`](docs/agents/collaboration.md) § *Starting a task*). More than one session runs at
  once: treat `main` as moving underneath you.
- **GraphQL is blocked in a cloud thread**: `gh issue`, `gh pr`, `gh run`, `gh release` and auto-merge
  fail. Use `gh api` (REST) or the built-in GitHub tools.
- **Run the suites that could see the change** and say which ran, which did not, and why. A
  documentation-only change runs none. `pnpm lint` for any source change (errors fixed, warnings may
  stay); `pnpm typecheck` for TypeScript or schema changes; `pnpm test:unit` for pure logic;
  `pnpm test:integration` after any change to server-side mutations or domain logic. No e2e test files:
  that suite is paused. If required tooling is missing, report it and stop.
- **Do not start a dev server or drive a browser** unless the owner asks. What only a person can see is
  checked by the owner later, locally or on the live instance after a release; the pull request says so
  and what to look at.
- **Docs change with the code, in the same task.** User-visible behavior → `docs/user-guide/` (add a
  page when a topic fits none). Behavior, data model, setup or architecture → every affected doc
  (`README.md`, `docs/product/brief.md`, `docs/architecture/overview.md`, the ADRs). Check at the end that
  they match what was built.
- New project knowledge goes in the matching topic file, never only in a session's memory; this file
  changes only for a rule that applies to every task. If the tree contradicts a memory you were given,
  say so in your report.
- User-facing copy is English, structured so it can be localized. Keep the project runnable locally and
  deployable to cloud infrastructure; favor boring, well-supported tools; keep no dependency on
  an old major version without a documented reason.

**Delivering**

- **All GitHub content is in English.** Conventional Commits for commit and pull request titles; issues
  referenced as `Refs #NNN`, **never with a closing keyword** (`close`, `fix`, `resolve` in any form) in
  front of the reference, anywhere: the required `Closing reference check` fails the pull request.
- **Once verified, commit, push and open the pull request without asking**, on `task/<issue>-<slug>` or,
  in a cloud thread, the branch the platform gave it. A commit is pushed in the same breath.
- `main` takes pull requests only: rebase merge, linear history, required checks, no bypass for anyone.
  A branch that is merely behind `main` merges as it is; one that conflicts is rebased (never merged),
  then re-verified. `--force-with-lease`, never bare `--force`.
- **You merge your own pull request** — there are no reviewer threads, and the owner does not review.
  Wait for CI **with as few returns as possible, never by checking turn after turn**: how is § 1 of
  [`merge-checklist.md`](docs/agents/merge-checklist.md). Then follow the rest of it: guardrail
  checklist recorded in the pull request, merge, read `main`'s run, close the issue by hand. A red `main` goes to the project
  conversation at once and is fixed forward in its own issue.
- **Your final reply is at most 5 lines**: the result, the link, a question if there is one. Details go
  in the pull request.

## Invariants

- New domain resources are workspace-scoped: they carry `workspaceId`, and every server-side read and
  mutation is scoped to the current workspace and permission-checked in server-side domain code, never
  in UI components. → `architecture.md`, ADR 0005
- Authentication is Better Auth; no development current-user shortcuts. Slug resolution authorizes by
  internal `workspaceId`. → ADR 0006, ADR 0007
- Database schema changes are product decisions. Migrations are generated with
  `pnpm exec prisma migrate dev --create-only --name <name>`; never run `prisma migrate dev`,
  `prisma migrate reset` or `prisma db push`. A schema change works with the code of the release before
  it: expand first (only add), contract in a later release. → `testing.md` § *Migrations*
- Part attribute values survive category changes. → `inventory.md`
- Dialogs are built on `src/app/dialog-shell.tsx`, and nothing inside one uses React `autoFocus`: it
  freezes the browser. No mobile layouts. → `ui.md`
- The version is the git tag; there is no version-bump commit. → `release-versioning.md`

## Topic map

All in [`docs/agents/`](docs/agents/).

| Touching… | Read |
| --- | --- |
| Any pull request: commands, starting, the pull request body, verification habits | [`collaboration.md`](docs/agents/collaboration.md) |
| Merging it and closing the issue | [`merge-checklist.md`](docs/agents/merge-checklist.md) |
| Server-side code: access control, database handles, lists at scale, the stack | [`architecture.md`](docs/agents/architecture.md) |
| … sign-in, registration, administration, members, in-app feedback | [`accounts.md`](docs/agents/accounts.md) |
| … a REST endpoint, an MCP tool, a new server action or page (coverage) | [`api-and-mcp.md`](docs/agents/api-and-mcp.md) |
| … API tokens, connected apps (OAuth), the Claude plugin and skills, MCP App views | [`connected-apps.md`](docs/agents/connected-apps.md) |
| … parts, categories, locations, stock, builds | [`inventory.md`](docs/agents/inventory.md) |
| DigiKey and TME | [`integrations.md`](docs/agents/integrations.md) |
| Logging an unexpected error, a background job, a new page (telemetry) | [`telemetry.md`](docs/agents/telemetry.md) |
| UI, dialogs, lists | [`ui.md`](docs/agents/ui.md) |
| Test suites, migrations | [`testing.md`](docs/agents/testing.md) |
| … a new tool, action, route or table with a workspace's data | [`isolation-tests.md`](docs/agents/isolation-tests.md) |
| Docker Compose, self-hosted deployment, the container image | [`deployment.md`](docs/agents/deployment.md) |
| A thread's VM: a wrong Node version, no Docker, the setup script | [`cloud-environment.md`](docs/agents/cloud-environment.md) |
| The rulesets, required checks, the drift check | [`branch-protection.md`](docs/agents/branch-protection.md) |
| Cutting a release | [`release-versioning.md`](docs/agents/release-versioning.md) |
| The Monday review of Renovate's pull requests | [`dependency-review.md`](docs/agents/dependency-review.md) |
| Triaging in-app feedback | [`feedback-triage.md`](docs/agents/feedback-triage.md) |
| The project conversation: writing issues; starting threads | [`backlog-manager.md`](docs/agents/backlog-manager.md); [`backlog-review.md`](docs/agents/backlog-review.md) |
| Changing one of these rules: why they are as they are | [`collaboration-rationale.md`](docs/agents/collaboration-rationale.md) |
| The Project's standing instructions | [`project-instructions.md`](docs/project-instructions.md) |
