# ADR 0035 — This Repository Does Not Deploy

**Status:** Accepted
**Date:** 2026-12-16
**Amended by:** [ADR 0048](0048-test-a-tree-once-check-the-image-that-is-published.md) (2026-12-23, #606): in point 1, the release tests, builds and publishes the image
itself and tags last. That a release ends at the Release and its image stands.

Decided by the owner on 2026-12-16 and recorded in #403. Supersedes
[ADR 0028](0028-release-deploys-to-the-pi.md).

## Context

ADR 0028 made a release deploy the owner's instance from this repository: the release workflow
dispatched a deploy workflow on a self-hosted runner, guarded by a job-started hook and a CI check
that kept every other workflow off self-hosted runners. That put deployment machinery, and a
self-hosted runner, next to a public repository.

## Decision

1. **A release ends at the published GitHub Release and its image.** `release.yml` tags, runs CI on
   the tag (which publishes the multi-arch image) and publishes the Release; it dispatches nothing
   else. The owner's instance follows published releases like any other self-hosted installation
   (ADR 0022); how it does is outside this repository and is not described here.
2. **The deploy workflow, the deploy script, the runner's job-started hook and their tests are
   removed.**
3. **No workflow may use a self-hosted runner**, without exception: `scripts/check-self-hosted-runners.mjs`
   (in the required `Unit tests` check) now fails on any workflow, `deploy.yml` included.
4. A release is still cut only on the owner's explicit word (`docs/agents/release-versioning.md`):
   publishing a Release is what reaches the owner's instance.

## Consequences

- A release thread's job ends at the published Release; it does not see or wait for the deploy.
- What a deployment relies on is the image's contract (`docs/agents/deployment.md`): `app` migrates
  at start and has the health check, `worker` runs the same image, `OSO_VERSION` and the revision
  label name the release and commit, configuration is the `.env` of `.env.prod.example`.
