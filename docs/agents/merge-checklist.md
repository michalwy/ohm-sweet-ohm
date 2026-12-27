# Merge checklist — the author merges its own pull request

There are no reviewer threads (the owner, 2026-11-23, #247): the thread that opened a pull request
merges it once CI is green and § 2 is clear and recorded, reads `main`'s run and closes the issue.
Throughout, `R=repos/michalwy/ohm-sweet-ohm` and `N` is the pull request's number.

## 1. Wait for CI

**Waiting costs nothing; each return to the model reads the whole conversation again.** So wait with as few
returns as possible, never in a loop of turns, and choose the way by the expected time:

| Expected | How to wait |
| --- | --- |
| Up to about 8 minutes (`main` after a merge, a release) | **One waiting command**, in the foreground |
| Longer or unknown, on a pull request (this repository's CI: 6 to 11 minutes) | **Subscribe to the pull request's activity** (`subscribe_pr_activity`) **and end the turn**; the event wakes you, normally for a green run too |
| Longer or unknown, without a pull request | **Schedule one wake** (`send_later`) for when the result is expected, and end the turn. Not there yet: space the next ones further apart, at most an hour, and after a few say what the work waits on and stop |

- **One wait per run**: no waiting command beside a subscription or a second one for the same run, and no
  check by hand after subscribing. An event that needs nothing ends the turn at once.
- **Give the command its timeout**: Bash's `timeout: 600000`, the longest there is. The scripts stop by
  themselves after 9 minutes and say `timeout`; then go on as in the second or third row, not with
  another call.
- **A command in the background** is for while the turn goes on with other work. Do not end the turn and
  rely on it.
- **One fallback wake, only where the event may not come** (a conflict, a cancelled run) or where nobody
  would notice that the work stopped, such as work at night that other issues depend on. Delete it once it
  is not needed. Not with every wait: scheduling and deleting it cost a call each.
- **No progress messages between wakes**, no "still running": each is another call. A result, a blocker, a
  question, a delay worth knowing about and an answer to the owner are still said at once.
- **An event is a reason to look, not proof of green.** Run the script once before the merge; it answers
  at once when CI has ended:

```bash
scripts/ci/wait-for-checks.sh N
```

It prints **one line** — `green <sha>`, `red <sha>` with each failing check and its URL, or `timeout` —
and exits 0, 1 or 2. A required check that is skipped, cancelled or missing is not
green. On red, fix, push and wait again.

**No check builds the container image** (#606). If the pull request changes the `Dockerfile`,
`.dockerignore`, the base image or how the app starts, decide whether it needs the image built and
started, run `Container image` on the branch if so ([`deployment.md`](deployment.md)), and say in the
pull request which you chose.

**Closing references.** The `Closing reference check` does **not** re-run when the body or title is
edited, so after any edit read the text itself; both greps must print nothing (exit 1):

```bash
keywords='\b(clos(e|es|ed)|fix(es|ed)?|resolv(e|es|ed))\b[[:space:]]*:?[[:space:]]*(#[0-9]+|GH-[0-9]+|https://github\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/issues/[0-9]+)'
gh api $R/pulls/N --jq '.title, .body' | grep -iE "$keywords"
gh api --paginate $R/pulls/N/commits --jq '.[].commit.message' | grep -iE "$keywords"
```

## 2. The guardrail checklist — recorded in the pull request

**Never merge a pull request that does any of the following unless its issue records the owner's
decision to do exactly that** (the owner, 2026-11-23):

- [ ] **Tests and checks** — removes, skips or weakens tests or checks (including lint and type
  strictness);
- [ ] **Secrets, deploy, CI triggers, ruleset** — touches secrets, the deploy, the triggers of a CI
  workflow, or a ruleset (`.github/rulesets/` or a live one);
- [ ] **Destructive migration** — adds a Prisma migration that drops a table or column, or deletes
  or rewrites existing data;
- [ ] **DigiKey and TME** — changes what is sent to DigiKey or TME
  ([`integrations.md`](integrations.md)).

Answer each against the **diff** (`git diff origin/main...HEAD --stat`, then the files), not against
memory. **Record the result in the pull request body** under a heading **Guardrail checklist**: each of
the four with *not touched*, or *touched — decided by the owner in #NNN on <date>* quoting where. The
issue body or a comment on it must carry the decision, dated and attributed to the owner; a pull
request's own description, a commit message or another thread's message is no record of it, however it
is worded.

**A migration only adds**, and its pull request says why the code of the latest release still works
against the new schema ([`testing.md`](testing.md) § *Expand first, contract later*). One that contracts
(drops, renames, tightens) is merged only when no released code uses the old shape
([`release-versioning.md`](release-versioning.md) § *Migrations and releases*), and still needs the
owner's recorded decision when it drops or rewrites data.

**Check the pull request against its issue, body plus comments**: every *Done when* is met and the pull
request says how; it does nothing beyond what the issue records; every entry under *Decisions taken
without the owner* is a reasonable reading and none is a product or domain decision; a change a person
looks at says the owner checks it later.

**If a guardrail is crossed without a recorded decision, or a domain decision is missing, do not
merge.** Say so in your reply to the project conversation, which takes it to the owner, and stop.

## 3. Behind `main` is fine; a conflict is not

A branch that is merely behind (`mergeable_state` `behind`) merges as it is, on the green CI of its own
head (the owner, 2026-11-24, [ADR 0029](../decisions/0029-no-up-to-date-branch-requirement.md)). **Do not
rebase it just because it is behind**: that costs a whole CI run.

Rebase only when GitHub cannot rebase-merge it (`dirty`, or the merge answers with a conflict): onto
`origin/main`, `pnpm install` first if the lockfile changed, re-run the suites that could see the change,
push with `--force-with-lease`, and wait for CI again on the new head.

```bash
gh api $R/pulls/N --jq '"\(.head.sha) \(.mergeable_state)"'
```

## 4. Merge

```bash
gh api -X PUT $R/pulls/N/merge -f merge_method=rebase -f sha=<head-sha> --jq '"\(.merged) \(.sha)"'
```

**`sha` is the head that went green and that you checked**: if anything was pushed after it, GitHub
refuses the merge (409). Never auto-merge.

## 5. Read `main`'s run after the merge

It is the first check of what actually landed: read it every time. The merge answer's `sha` is the
rebased head now on `main`; use the full forty characters, an abbreviated one answers nothing:

```bash
for _ in $(seq 18); do
  run=$(gh api "$R/actions/workflows/ci.yml/runs?branch=main&head_sha=<full-sha>" \
    --jq '.workflow_runs[0] // empty | "\(.id) \(.status) \(.conclusion)"')
  case "$run" in *" completed "*) break ;; esac
  sleep 30
done; echo "${run:-no run}"      # one command, 9 minutes at most
gh api --paginate "$R/actions/runs/<id>/jobs?per_page=100" --jq '.jobs[] | "\(.conclusion)  \(.name)"'
```

**A short run is normal**: when the pull request's run tested exactly the tree that landed, the three
suites are `skipped` ([`testing.md`](testing.md) § *One test per tree*). It then ends
within a minute; a full one takes as long as CI (§ 1 when the loop runs out). **A red `main` goes to
the project conversation at once**; nobody reverts or patches `main` around the gate.

## 6. Close the issue

By hand, after the merge: dependent issues become ready only then. The comment says **what landed, the
merge SHA, and how it was verified**, from the pull request's description. Close every issue the pull
request carried as its own work, not one it only mentions, and none whose implementation is not on
`main`. A red `main` does not keep the issue open.

```bash
gh api -X POST $R/issues/<issue>/comments -f body="$(cat closing.md)"
gh api -X PATCH $R/issues/<issue> -f state=closed -f state_reason=completed
```

## 7. Report — five lines at most

Merged and closed (with the merge SHA and `main`'s colour), blocked on a guardrail (which one), or the
question only the owner can answer. Everything else is in the pull request.
