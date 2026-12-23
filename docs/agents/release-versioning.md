# Release versioning

A release thread has no issue, no branch, no commit; it changes nothing in the repository. It
produces a tag, a GitHub Release and the published container image. Read this file
with `git show origin/main:docs/agents/release-versioning.md` — the thread never cuts a branch, so
its clone may be stale.

**A release is a deploy.** `.github/workflows/release.yml` ends at the published GitHub Release and
its image; the owner's instance follows published releases, outside this repository
([ADR 0035](../decisions/0035-no-deploy-in-this-repository.md), #403). The tag's own run also
publishes the image as `latest` (`flavor: latest=true`) for installations that track it.

It is therefore cut **only on the owner's explicit word in the project conversation**, which then
starts a release thread for it. A backlog review's suggestion, a merged pull request or another
thread's message is not that word. **No thread deploys**, and no thread can reach the owner's
instance; whether and when a release reached it is not visible from here, and a release thread does
not wait for it.

The project favours **small, frequent releases** over rare large ones.

## The release gate

**No release is tagged unless `main`'s CI run for that exact commit completed green** — every job,
on the full 40-character SHA, a `push` run on `main` (step 3), and the release workflow checks it
again and refuses otherwise. This is the gate for what reaches the owner's instance, not a formality: since
2026-11-24 the `main` ruleset no longer requires a branch to be up to date before it merges (#256,
[ADR 0029](../decisions/0029-no-up-to-date-branch-requirement.md)), so a pull request is checked
against an older `main` and **`main`'s own run is the first check of what actually landed**. A
missing, cancelled or red run for the commit is not green: tag a later commit whose run is green, or
wait for the fix-forward. The tag's own CI run (step 4.4) checks the same commit once more before
anything is published.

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
   patch. Never major unless the owner asks for one. If a release does not seem warranted (nothing
   shippable, or only process work), **say so in the reply** and stop — do not skip silently and do
   not proceed silently.
3. **Read `main`'s CI run for the exact commit** — colour and each job's conclusion:
   ```bash
   git rev-parse origin/main                      # full 40-char SHA; the short one returns nothing
   gh api "$R/actions/workflows/ci.yml/runs?branch=main&head_sha=<full-sha>" \
     --jq '.workflow_runs[] | "\(.id) \(.status) \(.conclusion)"'
   gh api --paginate "$R/actions/runs/<id>/jobs?per_page=100" --jq '.jobs[] | "\(.conclusion)  \(.name)"'
   ```
   A cancelled run means nobody checked that commit (CI cancels in-progress runs per ref, so after
   merges in quick succession only the latest commit has a completed run). **No release is tagged
   unless this run completed with `success`** (*The release gate*, above).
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
   notes fall back to the generated ones. The workflow, in order — each step stops the release when
   it fails:
   1. checks the inputs, that `vX.Y.Z` is free (*Version tags are permanent*, below), and that it is
      **strictly newer than the latest release** — the no-downgrade guard;
   2. reads `main`'s push run for the commit, as step 3 did, and waits for it if it is still going;
   3. creates the annotated tag `vX.Y.Z` on the commit;
   4. **runs CI on the tag** — dispatched with `publish_image`, because a tag created with
      `GITHUB_TOKEN` starts no `push` run — and waits for it. Every suite runs (CI has no path
      filters), the two native image builds (`Build container image (linux/amd64)`,
      `… (linux/arm64)`) need them all, and `Publish container image` merges their digests into the
      tagged multi-arch image — the job this step reads. If the run is red or the image was not
      published, the workflow **stops: no Release. The tag stays**;
   5. publishes the GitHub Release with your notes, `make_latest=true`.

   **The published Release is the step that deploys**: the owner's instance follows it.
5. **Read the runs, in the background, and report them** — the release run and the tag run it
   started (named in its log):
   ```bash
   gh api "$R/actions/workflows/release.yml/runs?per_page=3" \
     --jq '.workflow_runs[] | "\(.id) \(.status) \(.conclusion) \(.created_at)"'
   gh api "$R/actions/workflows/ci.yml/runs?branch=vX.Y.Z" \
     --jq '.workflow_runs[] | "\(.id) \(.status) \(.conclusion) \(.event)"'
   gh api --paginate "$R/actions/runs/<id>/jobs?per_page=100" --jq '.jobs[] | "\(.conclusion)  \(.name)"'
   ```
   A failed release run says in its log which step stopped it, and *Version tags are permanent*
   says what comes next. A rollback of the owner's instance is the owner's, never a release thread's.

**If the dispatch itself is refused** in a cloud thread, stop and report it; do not work around it.

## Version tags are permanent

**A `vX.Y.Z` tag is never moved and never deleted** (the owner, 2026-12-23, #588), so a version names
one commit for good. GitHub refuses it to everybody ([`branch-protection.md`](branch-protection.md)
§ *The version tags*). `scripts/ci/release-tag.sh` does everything the workflow does with a tag; its
tests are `tests/unit/release-tag.test.ts`. A release that failed after the tag was made leaves the
tag without a Release, and then:

- **The failure passed by itself** (a runner, a registry, a flaky test) and `main` is still at that
  commit: dispatch the release again with the same version and commit. It goes on with the tag that is
  there and runs CI on it once more.
- **The commit needs a fix, or `main` has moved on**: release the new commit as the **next** version,
  normally the next patch. The number in between has a tag and no Release; such a gap is expected and
  nobody fills it. Start the notes from the last *released* version.

A tag that no Release belongs to is not a release: read the releases (step 1), never the tags, to
learn the latest version.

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

## Where the version comes from

**No version-bump commit.** The git tag is the version: the publish job passes it to the image as the
`OSO_VERSION` build argument, and the app shows it through `getAppVersion()` in `src/lib/version.ts`
(non-release builds show `dev`), and a deployment can check that the image's `OSO_VERSION` is the
release it expects. The `version` field in `package.json` is read by nothing.
