# ADR 0048 — Test a Tree Once, and Check the Image That Is Published

**Status:** Accepted
**Date:** 2026-12-23

Decided by the owner on 2026-12-23 and recorded in #606. Amends
[ADR 0022](0022-self-hosted-deployment.md) (point 1),
[ADR 0029](0029-no-up-to-date-branch-requirement.md) (the safety net) and
[ADR 0035](0035-no-deploy-in-this-repository.md) (point 1). The model is the pipeline of
`michalwy/stamporama`.

## Context

One change was tested up to three times: on its pull request, on `main` after the merge, and on the
version tag, often with not one byte of difference. A release made its tag first, started CI on it and
waited for that run from inside a job. A failure then left a tag that can never be removed (#588) and no
Release.

The image was built on every pull request and never started. What a release published was built after
the tests and had been run by nobody before an installation pulled it.

## Decision

1. **A tree is tested once.** A git tree names the content of every file. Each CI run keeps an
   artifact named after the tree it checked out; `main` and a release look for a green run of that tree in
   which every suite succeeded, and skip the suites when there is one
   (`scripts/ci/tested-tree.sh`). In doubt the suites run.
2. **A pull request always runs every suite.** GitHub takes a skipped required check for a green one,
   so the condition that skips a suite can hold only after a push to `main`.
3. **The release workflow does the whole release and waits for no other run**: the gate, the suites if
   nobody ran them, the build, the check of the image, the version on the image, and last the tag
   with the Release. CI does not run for a tag and publishes nothing.
4. **What is checked is what is published.** Each architecture is built once and pushed by digest. A job
   that can only read starts those digests; the next one joins exactly them under the version.
5. **Pull requests do not build the image.** `Container image` does it by hand on a branch; its author
   decides when a change needs it.
6. **Known vulnerabilities in dependencies are looked for every night**, not on pull requests, which
   they would block for something they did not change.

## Consequences

- A merge onto an unmoved `main` costs one short job there instead of a full run. After a merge that
  raced another one the trees differ, and `main` runs everything, as before.
- A failed release leaves no version behind until its last job, so the same number can be used again.
- A broken `Dockerfile` can reach `main`. It is found by whoever runs `Container image`, and at the
  latest by the next release, which stops before anything has a version.
- The release builds without a layer cache. It takes some minutes longer and gets the system packages
  of its own day.
- The evidence is an artifact, which GitHub deletes after its retention time (90 days by default).
  After that the suites run again.
- A suite whose result depends on something other than the tree is no longer repeated by the merge.

## Alternatives considered

- **Compare commits instead of trees.** A rebase merge makes a new commit every time, so nothing would
  ever match.
- **Require branches to be up to date**, so that `main` never has a new tree. Refused in ADR 0029:
  every merge would make every other pull request run again.
- **Keep the tag first.** It is what made a failed release leave a permanent number behind.
