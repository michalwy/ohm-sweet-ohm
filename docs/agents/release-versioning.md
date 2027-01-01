# Release versioning

A release thread has no issue, no branch, no commit; it changes nothing in the repository. It
produces a tag, a GitHub Release and the published container image. Read this file
with `git show origin/main:docs/agents/release-versioning.md` — the thread never cuts a branch, so
its clone may be stale.

**A release is a deploy.** `.github/workflows/release.yml` ends at the published GitHub Release and
its image; the owner's instance follows published releases, outside this repository
([ADR 0035](../decisions/0035-no-deploy-in-this-repository.md), #403). The image is published as
`latest` too, for installations that track it.

It is therefore cut **only on the owner's explicit word in the project conversation**, which then
starts a release thread for it. A backlog review's suggestion, a merged pull request or another
thread's message is not that word. **No thread deploys**, and no thread can reach the owner's
instance; whether and when a release reached it is not visible from here, and a release thread does
not wait for it.

The project favours **small, frequent releases** over rare large ones.

## The release gate

**No release is made from a tree that nobody has tested** (#606,
[ADR 0048](../decisions/0048-test-a-tree-once-check-the-image-that-is-published.md)). The released
commit is `main`'s head, and the release workflow's first job looks once at what is known about it
(`scripts/ci/tested-tree.sh gate`):

| What it finds | What happens |
| --- | --- |
| `main`'s run for the commit is red | refused: nothing is made |
| `main`'s run for the commit is still going | refused: wait for it (step 3), then dispatch again |
| a green run, on `main` or on the pull request, ran every suite on **exactly this tree** | nothing is tested again |
| no such run: none, a cancelled one, a pull request from a fork | the release runs every suite first |

This is the gate for what reaches the owner's instance, not a formality: since 2026-11-24 the `main`
ruleset no longer requires a branch to be up to date before it merges (#256,
[ADR 0029](../decisions/0029-no-up-to-date-branch-requirement.md)), so what landed can be a
combination no pull request has tested. The gate compares trees, not commits, so it notices.

Every command here is REST (`gh api`): GraphQL — and with it `gh release` and `gh run` — fails in a
cloud thread. Throughout, `R=repos/michalwy/ohm-sweet-ohm`.

## Steps

1. **List the releases fresh.** Never trust memory, local tags, or an earlier check in the same
   thread — another session can cut a release at any time.
   ```bash
   gh api "$R/releases?per_page=10" --jq '.[] | "\(.tag_name)  \(.published_at)  draft=\(.draft)"'
   ```
2. **Review what merged since the last tag** (`git fetch origin main --tags`, then
   `git log <last-tag>..origin/main`). Any `feat:` → minor; only `fix:`/`chore:`/`docs:`/`ci:` →
   patch, unless it needs a new setting (*Migrations and releases*, below). Never major unless the owner asks for one. If a release does not seem warranted (nothing
   shippable, or only process work), **say so in the reply** and stop — do not skip silently and do
   not proceed silently.
3. **Wait for `main`'s CI run on the exact commit** — one call, with Bash's `timeout: 600000`:
   ```bash
   git rev-parse origin/main                      # full 40-char SHA; the short one returns nothing
   scripts/ci/tested-tree.sh wait <full-sha>      # `git fetch` first: the script comes from the clone
   ```
   It answers in one line. `tested` (exit 0): dispatch, nothing will be tested again. `not tested`
   (exit 0): dispatch too; the release runs the suites itself, which takes about as long as CI. An
   error (exit 1): `main` is red, and there is no release until the fix-forward is on it. `timeout`
   (exit 2, after 9 minutes): schedule a wake for when the run should end, end the turn, and call it again
   then ([`merge-checklist.md`](merge-checklist.md) § 1).
4. **Write the notes and dispatch the release workflow** — one REST call. A cloud thread cannot
   write tags or Releases itself (in `michalwy/stamporama` its proxy answered HTTP 403 to both,
   measured 2026-11-23), so the workflow does it. The notes are published verbatim: group the
   changes (Highlights / Fixes / Other), one plain-English line per PR or commit with its reference
   number, and keep the "Full Changelog" compare link at the end. GitHub's generated notes are a read
   that creates nothing, so start from them:
   ```bash
   gh api -X POST $R/releases/generate-notes -f tag_name=vX.Y.Z -f target_commitish=main \
     -f previous_tag_name=<previous> --jq .body
   gh api -X POST $R/actions/workflows/release.yml/dispatches -f ref=main \
     -f 'inputs[version]=X.Y.Z' -f 'inputs[sha]=<full-40-char-sha>' -F 'inputs[notes]=@notes.md'
   ```
   `inputs[sha]` is the commit step 3 read; the workflow refuses if `main` has moved since. Empty
   notes fall back to the generated ones. The jobs, in order — one that fails stops the release:
   1. `Check the version and the commit`: the inputs, that `vX.Y.Z` is free (*Version tags are
      permanent*, below), that it is **strictly newer than the latest release** — the no-downgrade
      guard — and *The release gate*, above;
   2. `Run every suite`: all of `ci.yml`, only when the gate found no run for the tree;
   3. `Build container image (…)`: each architecture once, on a runner of its own kind, pushed by
      digest and **without a version**. No layer cache, so the image has the system packages of its
      own day;
   4. `Check container image (…)`: starts those very images, by digest, in a job that can only read
      (`scripts/ci/smoke-image.sh`: migrates an empty database twice, waits until the app is ready,
      opens the sign-in page, starts the worker, stops both);
   5. `Publish container image`: joins the two checked digests into one list and gives it the version
      (`X.Y.Z`, `X.Y`, `sha-<short>`, `latest`), then reads the list back
      (`scripts/ci/publish-image.sh`);
   6. `Tag and publish the Release`: the annotated tag `vX.Y.Z` on the commit, and right after it the
      GitHub Release with your notes, `make_latest=true`.

   **The published Release is the step that deploys**: the owner's instance follows it. No job waits
   for another run, and the tag starts none.
5. **Wait for the run and report it.** It takes about 5 minutes, or about 15 when it runs the suites too; then
   schedule a wake instead of the loop ([`merge-checklist.md`](merge-checklist.md) § 1):
   ```bash
   gh api "$R/actions/workflows/release.yml/runs?per_page=3" \
     --jq '.workflow_runs[] | "\(.id) \(.status) \(.conclusion) \(.created_at)"'
   for _ in $(seq 18); do
     run=$(gh api "$R/actions/runs/<id>" --jq '"\(.status) \(.conclusion)"')
     case "$run" in completed*) break ;; esac
     sleep 30
   done; echo "$run"      # one command, 9 minutes at most
   gh api --paginate "$R/actions/runs/<id>/jobs?per_page=100" --jq '.jobs[] | "\(.conclusion)  \(.name)"'
   ```
   *When a release fails*, below, says what comes next. A rollback of the owner's instance is the
   owner's, never a release thread's.

**If the dispatch itself is refused** in a cloud thread, stop and report it; do not work around it.

## When a release fails

Until the last job there is no tag and no Release, so the version is still free. Before
`Publish container image` there is no image with that version either; what was pushed has only a
digest, and nothing follows it.

- **The failure passed by itself** (a runner, a registry, a flaky check): re-run the failed jobs.
  It finishes the release, whichever step stopped it: every job can run twice, looks at what is there
  already, and publishes the images that were checked. If the re-run is refused in a cloud thread,
  dispatch the release again with the same version and commit.
  ```bash
  gh api -X POST "$R/actions/runs/<id>/rerun-failed-jobs"
  ```
- **The commit needs a fix, or `main` has moved on**: dispatch the new commit. It may use the same
  version as long as neither its tag nor its image was published; otherwise take the next number,
  normally the next patch, and start the notes from the last *released* version.
- **A higher version is published by now**: the old one is not released any more, and a re-run says so
  before it writes anything (`release-tag.sh`, #725). It would move `latest`, `X.Y` and the "latest"
  mark of the Release back. Its number stays a gap. This guards runs of commits that have #725; never
  re-run an older one after a newer release, because a re-run uses the scripts of its own commit.

GitHub allows a re-run for 30 days, and the digests of the built images are kept as long. After that,
take the next number.

`tests/unit/release-repeat.test.ts` runs the steps that publish something against a stand-in for GitHub
and the registry, loses the machine before and after each write, and repeats the failed jobs. A new
step that writes something goes in there.

## Version tags are permanent

**A `vX.Y.Z` tag is never moved and never deleted** (the owner, 2026-12-23, #588), so a version names
one commit for good. GitHub refuses it to everybody ([`branch-protection.md`](branch-protection.md)
§ *The version tags*). That is why the tag is made last, together with the Release. Its commands are in
`scripts/ci/release-tag.sh`, tested in `tests/unit/release-tag.test.ts`.

A tag without a Release can still happen: the last job failed between the two, or it is older than
#606, when the tag came first. Re-run that job if `main` is still there. Otherwise the number stays a
gap, which is expected and which nobody fills. A tag that no Release belongs to is not a release: read the
releases (step 1), never the tags, to learn the latest version.

## Migrations and releases

The rule that a schema change works with the code of the release before it
([`testing.md`](testing.md) § *Expand first, contract later*) uses the release this way:

- **"The release before"** is the latest published release at the time the migration merges: the code
  that may still be running beside the new version, or that the installation may go back to.
- A contracting migration (drop, rename, tightening, a changed meaning) is **scheduled** in its own
  issue that depends on the release that stopped using the old shape. It is merged only after that
  release has been published, and it ships in the release after it, never in the same one.
- A release thread does not check this; the author of the migration does, and says so in the pull
  request.
- **A patch release needs no new setting**, so that an installation can take it by changing the version alone. A fix that
  needs one makes the release a minor.
- **The migration step (`pnpm migrate`) is safe to run again at any time**: beside the running version, and on the
  schema of the next minor version, because an installation that goes back runs the older version's step on the newer
  schema. A new part of the step keeps to this. A second run may wait, or give up without harm.
- **The exception is a migration that stopped halfway**: Prisma then refuses every later run, another version's
  included, until a person has looked at the database and marked that migration (`prisma migrate resolve`).

## Where the version comes from

**No version-bump commit.** The git tag is the version: the release workflow builds the image with it
as the `OSO_VERSION` build argument, and the app shows it through `getAppVersion()` in `src/lib/version.ts`
(non-release builds show `dev`), and a deployment can check that the image's `OSO_VERSION` is the
release it expects. The `version` field in `package.json` is read by nothing.
