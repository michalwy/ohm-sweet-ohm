# ADR 0022 — Self-Hosted Deployment via Prebuilt Images

**Status:** Accepted
**Date:** 2026-07-02

## Context

Until now OSO only shipped Docker Compose stacks aimed at **local use and development**
(`docker-compose.yml`, `docker-compose.dev.yml`), both of which build the image on the
machine and bundle their own PostgreSQL. AGENTS.md explicitly keeps Docker Compose
"suitable for local use, not the only deployment path" and requires the project stay
"deployable to infrastructure", but no real deployment path existed.

We want a first-class way for an operator to run OSO on a small always-on server — a
Raspberry Pi is the reference target. That target can't reasonably compile a Next.js
build, and a self-hoster typically already runs (or wants to own) their own database.

## Decision

Introduce a **self-hosting deployment path** built from boring, well-supported tooling:

1. **Prebuilt multi-arch images in GHCR, on release only.** CI builds and pushes
   `ghcr.io/michalwy/ohm-sweet-ohm` for `linux/amd64` and `linux/arm64` in
   `.github/workflows/ci.yml`. *Amended 2026-11-24 (the owner, #259):* each architecture is
   built **natively, without QEMU** — `build-image`, a matrix of `linux/amd64` on
   `ubuntu-latest` and `linux/arm64` on `ubuntu-24.04-arm`, pushes each image by digest only,
   and `publish-image` (`Publish container image`) merges the digests into one manifest list,
   tags it and checks it lists both architectures. Until then one runner built both, the arm64
   leg under QEMU, which was slow and unreliable. The build `needs` the
   static/unit/integration jobs and runs **only for release tags** (`v*`), so a build is
   cut deliberately by pushing a version tag — not on every `main` commit (which would
   waste CI on routine/Renovate commits and churn the `latest` image). Tags:
   `{{version}}` and `{{major}}.{{minor}}` from the git tag, `sha-<short>` for rollback
   traceability, and `latest` pointing at the newest release (`flavor: latest=true`), which
   is what deployments track. The release version is passed into the build as
   the `OSO_VERSION` build arg so the app can display it. The image reuses the existing
   `runner` Dockerfile target — the app and the pg-boss worker share one image, differing
   only by command.
   *Amended by [ADR 0048](0048-test-a-tree-once-check-the-image-that-is-published.md) (#606):*
   the release workflow (`release.yml`) builds and publishes the image, not CI on a tag, and starts it
   before it gets its version; the tag comes after the image. The tags on the image are the same.

2. **Public image.** The GHCR package is public, so the target server pulls
   without credentials. Tradeoff: the container image is world-readable. This is acceptable
   because it contains no secrets (all secrets are injected at runtime via `.env`) and it
   keeps install and updates credential-free. Switching to a private package later would
   only require a `docker login` step in the installer.

3. **External database.** The deployment runs no `db` service. The operator supplies a
   reachable PostgreSQL via `DATABASE_URL`. OSO does not manage, migrate the server, or
   back up that database beyond applying its own schema migrations
   (`prisma migrate deploy`, owned by the `app` container at startup, as in the local stack).
   *Amended by [ADR 0046](0046-several-copies-and-updates-without-a-stop.md) (#550):* the
   migrations are a step of their own, the `migrate` service (`pnpm migrate`), and the app no
   longer migrates when it starts.
   *Amended by [ADR 0047](0047-workspace-isolation-in-the-database.md) (#554):* `DATABASE_URL`
   names the role that owns the schema, and only the migration step connects with it; the step
   creates a second, restricted role in that database, which the app and the worker connect with.

4. **Config only via `.env`.** A committed, never-edited `docker-compose.prod.yml` reads
   every tunable and secret from a sibling `.env` (git-ignored). Operators never edit the
   compose file. `.env.prod.example` documents the keys. Management commands run as a bare
   `docker compose ...` from the install directory; the file list comes from the
   `COMPOSE_FILE` key in `.env`, so optional overlays can be toggled without changing any
   command or editing compose.

5. **One-shot installer.** `scripts/install.sh` is curl-able, checks prerequisites,
   downloads the compose file + env template, interviews the operator, generates
   `BETTER_AUTH_SECRET`, writes `.env`, and brings the stack up. It never overwrites an
   existing `.env`, so re-running only refreshes the deployment definition.

6. **Updates are manual** (since #250). The operator updates after a release with
   `docker compose pull && docker compose up -d --remove-orphans`; because the app container
   runs `prisma migrate deploy` on start, an update applies new migrations on its own.
   *Amended by ADR 0046 (#550):* the recommended update is `docker compose pull && docker
   compose run --rm migrate && docker compose up -d --remove-orphans`, which migrates while the
   running version still serves; the shorter command still works.
   *Superseded:* this point first shipped an optional Watchtower service under the
   `autoupdate` compose profile, which polled GHCR and restarted label-enabled app/worker
   containers. Watchtower is unmaintained (archived in December 2025), and the owner's
   instance moved to release deploys (ADR 0028, since superseded by ADR 0035), so it was removed (the owner, 2026-11-23,
   #250). A leftover `COMPOSE_PROFILES=autoupdate` in `.env` starts nothing and is harmless;
   the installer clears it and `--remove-orphans` removes the old container.

7. **Optional shared-network database.** For operators who do not want to publish a database
   port and instead run PostgreSQL as a container on a dedicated Docker network, an optional
   overlay `docker-compose.network.yml` attaches the app and worker to that pre-existing
   external network (named by `OSO_DB_NETWORK`, default `oso`). It is enabled purely through
   `.env` by appending the overlay to `COMPOSE_FILE`; `DATABASE_URL` then targets the
   PostgreSQL container name on that network. The installer offers this and can create the
   network. This keeps the "never edit compose" invariant while supporting private,
   port-less database connectivity.

8. **Files outside the database, optional** (#910, [ADR 0057](0057-file-store.md)). `OSO_FILE_STORE` in `.env` names where files that
   people add are kept: a directory or an S3-compatible storage, and by default nowhere. For a directory of the server, the
   overlay `docker-compose.files.yml` mounts it into the app and the worker alike; it is turned on through
   `COMPOSE_FILE`, as the network overlay is. The installer does not ask about it. Backing the store up, together with the database,
   is the operator's.

## Consequences

- Raspberry Pi and similar low-power hosts run OSO without local builds.
- Releasing is an explicit act (push a `v*` tag); `main` commits no longer produce images.
- The running version is visible in the app UI (workspace sidebar), read at runtime from
  `OSO_VERSION` via `getAppVersion()` in `src/lib/version.ts`; local/non-release runs show
  `dev`.
- CI cost increases modestly: two native build legs (the arm64 one on GitHub's free arm64
  runner for public repositories) plus a short merge job, each leg with its own GHA layer cache.
  (Originally the arm64 leg was QEMU-emulated; replaced 2026-11-24, #259.)
- The arm64 image depends on Prisma's `linux-arm64` query engine; the base image already
  installs `openssl`. This must be verified on real/emulated arm64 (see the plan's
  verification notes) whenever the base image or Prisma major version changes.
- TLS/reverse proxy and database backups are explicitly the operator's responsibility and
  are out of scope for this ADR. The operator guide documents running OSO behind an
  operator-run reverse proxy, Caddy recommended (#143, 2026-11-24); the stack ships no proxy.

## References

- Operator guide: `docs/user-guide/deployment.md`
- Files: `.github/workflows/ci.yml` (`build-image`, `publish-image`), `docker-compose.prod.yml`,
  `.env.prod.example`, `scripts/install.sh`
- Initial stack: ADR 0001
