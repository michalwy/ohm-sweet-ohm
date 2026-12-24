# Branch protection and CI gates

## The ruleset

`main` is protected by a repository ruleset (adopted 2026-09-07). It requires a pull request with
**0 approvals**, allows **rebase merges only**, requires **linear history**, blocks force-push and
branch deletion, and requires these status checks to be green on the pull request's head:

- `Static checks`
- `Unit tests`
- `Integration tests`
- `Closing reference check` — required since 2026-09-18 (see below)

**There are no bypass actors, including the repository owner.** This was chosen knowingly: a gate its
own author can step around does not gate anything, and the whole flow in `collaboration.md` depends
on there being a real moment before merge. Adding or removing a required context is a ruleset change
and therefore the user's call.

### The version tags

A second ruleset, `version tags`, covers every `v*` tag (the owner, 2026-12-23, #588): nobody can move,
delete or force-push one, and nobody can bypass that. Creating a tag stays allowed, because the release
workflow does it. Why a tag is permanent, and what a failed release does instead of deleting it:
[`release-versioning.md`](release-versioning.md) § *Version tags are permanent*.

### Why the branch need not be up to date with `main`

The ruleset required it (`strict_required_status_checks_policy: true`) until the owner turned it off
on 2026-11-24 (#256, [ADR 0029](../decisions/0029-no-up-to-date-branch-requirement.md)). With three
threads in parallel, every merge put every other open pull request behind `main`, and each then had
to rebase and wait for a full CI run (~17 minutes) again before it could merge. Now a pull request's
required checks are green against the `main` it was cut from, and two pull requests that are each
green can still break `main` together. What catches that instead:

- **CI looks at every push to `main`** and runs every suite unless a green run has already tested
  exactly the tree that landed ([`testing.md`](testing.md) § *One test per tree*); the thread that
  merged reads that run ([`merge-checklist.md`](merge-checklist.md) § 5), and a red `main` is fixed
  forward in its own issue.
  CI cancels an in-progress run on the same ref, so when merges land in quick succession only the
  latest commit's run completes — it covers the earlier ones, since it contains them.
- **A release is made only from a tested tree**: the release workflow refuses a red `main` and runs
  every suite itself when no green run has had that tree
  ([`release-versioning.md`](release-versioning.md) § *The release gate*), so a combination nobody
  checked is never published.

A conflict still has to be rebased away: GitHub cannot rebase-merge a branch that conflicts.

### Why the other jobs are not required

Some *cannot* be required, because they do not run on every pull request, and a required check whose
job never runs blocks that pull request forever: the jobs of `Release`, `Container image` and
`Dependency audit` (no pull request starts them), `renovate/stability-days` (Renovate pull requests
only), and the `Site` workflow jobs (pushes to `main` only).

**No pull request builds the container image** (the owner, 2026-12-23, #606; until then
`Container image build check`, #317, did). Its author decides whether a change to the `Dockerfile` or to
how the app starts needs it, and runs `Container image` by hand on the branch
([`deployment.md`](deployment.md)); every release builds and starts the image before it publishes it.

`Tested tree` runs on every pull request and is not required on purpose: the suites run whatever it
says there, also when it fails.

**A required check must never be skipped on a pull request**: GitHub takes a skipped one for a green
one, and the newest result on a commit counts, a run started by hand included. The suites' `if:` in
`ci.yml` can be false only after a push to `main`, and `tests/unit/release-workflow.test.ts` holds that.

`Ruleset drift (advisory)` *could* run on every pull request and deliberately is not required — see
the drift check below.

### Why `Closing reference check` is required

It was advisory until 2026-09-18 and was made required by the user when this repository adopted its
current working model. It runs on every pull request, Renovate's included, so it cannot strand one;
and the mistake it catches — a closing keyword that makes GitHub close an issue at merge time, before
anyone verified the work — is one that every convention outside this repository teaches, so it has to
be enforced rather than remembered. Pull requests whose last CI run predates the job (it was added
2026-09-07) have no result for it and need a fresh push (a rebase) before they can merge.

**It is a workflow of its own**, `closing-references.yml`, started by pull requests only (the owner,
2026-12-24, #612). Until then it was a job of `ci.yml`, which can also be started by hand on any branch.
Such a run has no pull request to read, so it skipped the job, and that newer, skipped result could cover
a red one: the pull request could then merge with a closing keyword in it. Now a run by hand has no job
of that name and leaves the result as it was.

## The artifacts and the drift check

The rulesets are checked in at `.github/rulesets/main.json` and `.github/rulesets/version-tags.json`, and
`scripts/check-ruleset-drift.sh` exits 1 with a diff when one of them and GitHub disagree
(`main --write` or `version-tags --write` adopts the live state of that one). The gate lives
in GitHub's settings, where a change is unversioned, unreviewed, and leaves no trace in git — the
artifact is what makes a change to the gate reviewable. It also catches parameters GitHub sets on its
own: creating this ruleset silently added `require_extra_approval_for_unattributed_changes: true`,
which with 0 required approvals in a solo repository is a deadlock, since an author cannot approve
their own pull request.

The check finds the gate by **what it gates, not what it is called**: every ruleset whose target is a
branch and whose conditions cover the default branch, and for the version tags every ruleset whose
target is a tag, whatever its pattern. What gates a branch is the union of every
ruleset matching it, so selecting by name would make the artifact's completeness depend on a string —
an organisation ruleset called anything else would change no field, produce no diff, and simply never
be mentioned. **A second match is drift**, whatever it claims to target, because it can add
requirements or bypass actors this repository never reviewed. Nothing can inherit here today only
because the account owner is a `User` rather than an organisation; that is a fact about the account,
not about the check, and it expires the day this repository moves.

**A red drift check is legitimate for exactly one window**: between a deliberate change to the
ruleset and the commit that updates the artifact to match. Outside that window a red check means
either someone changed the gate without recording it, or GitHub changed it by itself. Changing the
ruleset is therefore not finished until the artifact lands — and whoever changes the platform state
owns finding every place that describes it, not only this file.

### When it runs, and why it is never required

The check runs **daily on a schedule** (`.github/workflows/ruleset-drift.yml`) and **advisory on pull
requests** that touch an artifact, the workflow or the script. The schedule has fired daily since
2026-09-08.

It is **never a required context**, and that is a decision rather than an omission: the event it
exists to catch — GitHub writing to the ruleset unasked — produces no pull request, so only the
schedule can see it; and as a required context the legitimately-red window above would freeze every
unrelated pull request, with no bypass for anyone.

### The credential

The ruleset's `bypass_actors` field is invisible to `GITHUB_TOKEN`: without administration read,
GitHub returns a reduced view in which it is missing. "No bypass for anyone" is the property the check
most needs to watch, so a caller that cannot see it **fails** — the check never passes on a partial
comparison.

- CI reads the ruleset with the **`RULESET_READ_TOKEN`** secret: a personal access token with
  administration read, created by the user on 2026-09-08. **It does not expire** (confirmed by the
  user, 2026-09-18). Only the user can rotate or replace it. Nothing else in the repository records
  that it exists, which is why this paragraph does.
- The script prints the token's expiry on every run. `CREDENTIAL: no expiry reported` means "does not
  expire **or** GitHub discloses none" — the header alone cannot tell those apart; the user's
  confirmation above is what settles it.
- `GH_TOKEN` falls back to `github.token` on purpose. If the secret is deleted, the run still reaches
  the comparison, finds `bypass_actors` missing, and fails with a message about coverage — rather than
  dying on an authentication error that says nothing. An **expired or revoked** token behaves
  differently again: a non-empty secret the API rejects, so the run fails at the fetch.
- There used to be an `--allow-unverifiable` flag for declaring the field unverifiable, for a project
  that did not yet have the credential. Once the token existed nothing passed it, and it was removed
  on 2026-09-18 rather than kept as an unexercised path.

## Renovate inside the gate

Renovate opens pull requests inside the same gate and has no bypass, so its automerge (dev-tooling
patch/minor only, `renovate.json`) fires only on green required checks, and `automergeStrategy` is
`rebase` because the repository allows no other merge method. Everything else Renovate opens waits for
the Monday dependency-review thread (`dependency-review.md`), and Renovate rebases those pull requests
only when they conflict with `main`. Watching it is part of every backlog review (`backlog-review.md`).
