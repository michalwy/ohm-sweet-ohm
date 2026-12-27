# Working on a pull request

How to do what [`AGENTS.md`](../../AGENTS.md) asks of every task. Its rules are not repeated here. Why
they are as they are: [`collaboration-rationale.md`](collaboration-rationale.md), read only when you are
about to change one or one looks wrong.

## The kinds of session

| Session | What it does |
| --- | --- |
| **Project conversation** | The single router, in Polish with the owner: writes the issues ([`backlog-manager.md`](backlog-manager.md)) and starts the threads ([`backlog-review.md`](backlog-review.md)). |
| **Task thread** | Holds one issue, or several that share a file or are small and related, end to end. Each keeps its own `Refs #NNN`, its own check against its *Done when*, and its own closing comment. |
| **Release thread** | Cuts a release on the owner's explicit word. No issue, no branch, no commit. → [`release-versioning.md`](release-versioning.md) |
| **Local session** *(local-only)* | Started by the owner on his machine; the same rules plus § *Worktrees*. |

The only traffic is router → thread (the brief, later an event on that thread's own work) and thread →
router (its replies). A change that adds messages between threads, a lead session, or a thread that
waits for another rebuilds the retired lead/worker model: stop and take it to the owner. If a thread is
gone before its pull request merges, the project conversation starts a new one on the same pull request.

A cloud thread is a fresh clone in its own VM with Docker. It loads only `CLAUDE.md`,
`.claude/CLAUDE.md` and `.claude/rules/`, not `.claude/agents/`, commands, skills, hooks, settings or
`.mcp.json`. It pushes only to the branch the platform gave it, and is reclaimed when idle.

## GitHub from a cloud thread

```bash
R=repos/michalwy/ohm-sweet-ohm
gh api $R/issues/<n> --jq '"\(.state)  \(.title)\n\n\(.body)"'                    # an issue
gh api --paginate $R/issues/<n>/comments --jq '.[] | "--- \(.user.login) \(.created_at)\n\(.body)"'
gh api $R/pulls -f title='<title>' -f head='<branch>' -f base=main -f body="$(cat pr.md)"   # open a PR
gh api -X PATCH $R/pulls/<n> -f body="$(cat pr.md)"                                  # edit its body
scripts/ci/wait-for-checks.sh <n>                                                   # CI's result in one line; how to wait: merge-checklist.md § 1
```

`/issues` lists pull requests too: filter with `select(.pull_request | not)`.

## Starting a task

```bash
git fetch origin main
git checkout -b task/<issue>-<slug> origin/main     # a cloud thread: git checkout -B <its branch> origin/main
pnpm install
pnpm prisma:generate
```

- **Each step alone, its own exit status read**: no `&&`, no pipe. `pnpm prisma:generate` runs
  unconditionally: a stale client compiles and passes.
- Before the cut, read with `git show origin/main:<path>`. A release thread only fetches. A task with no
  issue (rare: the owner asked directly) uses `task/<slug>`.
- **Check the issue's *Depends on*.** An open dependency is a reason to report back, not to guess.
- **Before a change to the Prisma schema, permissions, workspace scoping, authentication, routing
  conventions or a pattern an ADR describes, think as an architect first**: read the ADR, and write or
  update it in the same pull request. A meaningful UI flow is likewise designed before it is built. None
  of that invents product behavior.

## The pull request

- **The body** says what changed and why; lists what was verified and how, including the suites that did
  not run and why; references each issue as `Refs #NNN` (so does every commit, in its body or as `(#NNN)`
  in the title); carries **Decisions taken without the owner** (or "None", never left out) and, before the
  merge, the **Guardrail checklist** ([`merge-checklist.md`](merge-checklist.md) § 2).
- **Never push broken or unverified work.**
- **A closing keyword** is as wrong in prose that quotes the mistake. The `Closing reference check` runs
  on pushes, **not when the body is edited**: after an edit check the text yourself
  ([`merge-checklist.md`](merge-checklist.md) § 1). `scripts/check-closing-references.sh` checks the
  commits locally.
- Renovate's pull requests are not an issue thread's: [`dependency-review.md`](dependency-review.md).

### When `main` turns red

The thread that merged reads `main`'s run ([`merge-checklist.md`](merge-checklist.md) § 5) and reports a
red one to the project conversation at once, which tells the owner. It is fixed forward in an issue of
its own; nobody reverts or patches `main` around the gate, and no release is made from it.

## Verification, not trust

- **Break it on purpose once it is green** (on a throwaway branch or a scratch copy): would this have
  failed if the code were wrong? Hash the file before and after a control's edit: an unchanged hash means
  inconclusive, not pass.
- **When you change a control because it missed something, prove the old one missed it.** Exercise every
  branch of a control, under each credential and trigger, before relying on it.
- **Never adjust data to make a broken check or renderer look right.**
- **Sweeping for a claim**: run the crude expression first and account for its count, then narrow; sweep
  in words as well as symbols; `git grep -E` silently drops `\b` and `\s`, so use `-P` or `-F`; check the
  scope of a search before stating its conclusion about the whole tree; re-run the count after your edit.
- **Report what you measured, not what you remember.**

## If the machine is broken, report it and stop

A broken `pnpm` or `docker` is reported, not worked around, but first tell it apart from a defect in this
repository: run the same command on a known-good input, and check that the CI job actually ran rather
than being skipped green. Say how you told them apart. A cloud thread whose Docker daemon is gone, or
whose Node is the wrong version, follows [`cloud-environment.md`](cloud-environment.md)
§ *Running the suites in a thread*.

## No browser verification

Verification is the test suites, even when the harness suggests a browser (decided 2026-09-07,
re-confirmed 2026-09-18 and 2026-11-23). When the owner has asked for a browser check:
[`testing.md`](testing.md) § *Browser verification*.

## Worktrees *(local-only)*

A local session works in its own git worktree; the main checkout stays the owner's. Stage only your own
task's paths, never `git add -A`. The stash stack is shared by every worktree: never bare `git stash` or
`git stash pop`. Before removing a worktree, resolve its path to the session whose working directory it
is, and remove it only if that session is finished: a stale look is no evidence.

## Plans, memory and these documents

- A plan is optional and for its author only: numbered steps, each with a **Done when**, under
  `.claude/plans/` (gitignored), in English. The durable record is the pull request, the closing comment
  and the topic file.
- Keep in memory only what the repository cannot hold, as a pointer, not a copy. When your change retires
  a claim, sweep the memory for it in the same session.
- **After editing a rule, do a contradiction pass over every whole file it touches**, not over the
  section: a new rule usually collides with an old one that shares no vocabulary with it.
- **Keep these documents short: every thread pays for them.** State a rule once, in the file its reader
  opens, and link to it from elsewhere. Say what is true now; history goes to the ADR, the issue or
  [`collaboration-rationale.md`](collaboration-rationale.md). Split a topic file that has grown past
  about 15 KB by what a task touches.
