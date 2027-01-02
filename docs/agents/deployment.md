# Running and deploying

Keep the project runnable locally and deployable to cloud infrastructure. Docker Compose is for local
use and development, never the only deployment path. `docs/development/local-setup.md` has the
commands; this file has the rules.

## Local

- `docker compose up` is the user's normal local-use stack: it runs the built app with `next start`
  against the persistent development database, without creating a seeded development user. This is
  how the user exercises changes (see `collaboration.md` § *No browser verification*).
- `docker compose -f docker-compose.yml -f docker-compose.dev.yml up` is containerized development
  with hot reload.

## Self-hosted deployment (ADR 0022)

- **Only a release pushes the image** `ghcr.io/michalwy/ohm-sweet-ohm`: `.github/workflows/release.yml`
  builds `linux/amd64` on `ubuntu-latest` and `linux/arm64` on `ubuntu-24.04-arm`, natively — **no
  QEMU** (the owner, 2026-11-24, #259) — each pushed by digest only, starts those very images, and
  only then joins them into one list with the version (#606, ADR 0048). See `release-versioning.md`.
- **No pull request and no push to `main` builds it.** `.github/workflows/image.yml`
  (`Container image`) builds both architectures on any branch and starts them, by hand, and publishes
  nothing. Run it for a change to the `Dockerfile`, its base image, or how the app migrates or starts;
  otherwise a broken image shows only at the next release, which it stops:
  ```bash
  gh api -X POST repos/michalwy/ohm-sweet-ohm/actions/workflows/image.yml/dispatches -f ref=<branch>
  ```
- Both start an image with `scripts/ci/smoke-image.sh`, which also works on any image of the local
  Docker. It holds the contract below: a change to that contract changes the script.
- `docker-compose.prod.yml` runs that prebuilt image against an operator-provided external database,
  with all configuration in a git-ignored `.env` (template `.env.prod.example`).
- `scripts/install.sh` is the curl-able installer: interactive whiptail dialogs when available, with a
  pure-bash arrow-key fallback so it needs no extra dependencies.
- Deployment management commands run as bare `docker compose ...` from the install directory, reading
  the file list from the `COMPOSE_FILE` key in `.env`.
- HTTPS is the operator's own reverse proxy in front of `OSO_HTTP_PORT` (Caddy recommended), with
  `BETTER_AUTH_URL` set to the public HTTPS URL; the operator guide's *HTTPS with a Reverse Proxy*
  section has the setup. The stack ships no proxy service or overlay (#143). Restricting the port
  to loopback is `OSO_HTTP_PORT=127.0.0.1:3000` — the compose port mapping takes a host IP — so
  keep that mapping's `${OSO_HTTP_PORT}:3000` shape, and keep the installer from validating the
  value as a bare number.
- There is no automatic updater: deployments track the image's `latest` tag and the operator updates
  with `docker compose pull && docker compose run --rm migrate && docker compose up -d
  --remove-orphans` (#550; the shorter `pull && up -d --remove-orphans` still works, with the app
  down for the migration). Watchtower and the
  `autoupdate` profile were removed (the owner, 2026-11-23, #250); a leftover
  `COMPOSE_PROFILES=autoupdate` in an old `.env` starts nothing, and the installer clears it.

## The owner's instance (ADR 0035)

- **This repository does not deploy it.** A release ends at the published GitHub Release and its
  image (`release-versioning.md`); the owner's instance follows published releases, outside this
  repository (#403). No thread can reach it or start a deploy.
- **No workflow may use a self-hosted runner.** The repository is public:
  `scripts/check-self-hosted-runners.mjs` (in `Unit tests`) fails any workflow that names
  `self-hosted` or whose `runs-on` is not a GitHub-hosted label. A change to it, or to the release
  workflow, crosses the deploy / CI-trigger guardrail in `merge-checklist.md`.
- What a deployment relies on is the image's contract (#550, ADR 0046; #554, ADR 0047):
  `pnpm migrate` is the migration step (Prisma, then the job queue's tables, then the app's
  restricted database role and its rights, then the stored supplier credentials, § *Supplier
  credentials*) and exits; `DATABASE_URL` names the role that owns the
  schema and only that step connects with it, while the web process and the worker connect with the
  app's role (derived from `DATABASE_URL` as `<database>_app`, renamed by `OSO_APP_DATABASE_ROLE`,
  or given whole in `OSO_APP_DATABASE_URL`) and report not ready with any role that row-level
  security does not bind; the default command runs the web
  process (`node node_modules/next/dist/bin/next start`), which never migrates, finishes its
  requests on `SIGTERM`, and has `/api/health/live` and `/api/health/ready`; the worker
  (`pnpm worker`, or `node node_modules/tsx/dist/cli.mjs --tsconfig scripts/tsconfig.json
  scripts/workspace-deletion-worker.ts` to receive signals) runs the same image without a health
  check and finishes its jobs on `SIGTERM`; `pnpm prisma:migrate:deploy && pnpm start` still works
  for a compose file that predates the step (`prisma:migrate:deploy` runs the whole step); the
  image reports its release in `OSO_VERSION` and its commit in the
  `org.opencontainers.image.revision` label, and the configuration is the `.env` of
  `.env.prod.example`. Change any of these → say so in the release notes.
- **Several copies** (#550, ADR 0046): nothing a request relies on may live only in one process's
  memory. A limit, a counter, a lock or a key that copies must agree on goes in the database
  (`src/server/db/rateLimits.ts`) or is derived from `BETTER_AUTH_SECRET`
  (`src/server/auth/authSecret.ts`); a per-process cache or memory guard is fine and is listed in
  ADR 0046 with its reason. No file the app needs later is written to the container's disk.
- The optional overlay `docker-compose.network.yml` (appended to `COMPOSE_FILE`, network named by
  `OSO_DB_NETWORK`) attaches the app and worker to a pre-existing external Docker network for a
  port-less database.
- The release version is baked into the image through the `OSO_VERSION` build argument and shown in
  the workspace sidebar through `getAppVersion()` in `src/lib/version.ts`.

- **Database roles** (#554, ADR 0047): no migration creates, names or grants to a role, and no
  name is fixed in code — several installations may share one PostgreSQL server, each with its own
  database and its own two roles. `src/server/db/databaseRoles.ts` reads the configuration,
  `provisionDatabaseRoles.ts` is the step. The local stacks (`docker-compose.yml`, the dev overlay)
  get the role the same way, from their start command; without Docker, run `pnpm migrate` once
  before `pnpm dev`.

- **Supplier credentials** (#715, ADR 0053): `OSO_SUPPLIER_CREDENTIALS_SECRET` encrypts them, without it they are
  stored as entered, and the migration step rewrites what is stored to what the settings ask for. The web
  process and the migration step need the setting; the worker never reads a credential. Two copies with
  different settings run side by side in every roll-out, so a new secret is given as
  `OSO_SUPPLIER_CREDENTIALS_OTHER_SECRET` (read only) before it writes, and encryption is turned off before
  going back to a release from before the setting. The order is a table in the ADR.

- **Telemetry** (#657, #659, ADR 0054): `OSO_TELEMETRY`, `_URL`, `_TOKEN`, `_UNIT` and `_KEY` go to the web process and the
  worker alike; unset, nothing is sent. The installer does not ask about them, and no example may name a real
  address. → [`telemetry.md`](telemetry.md)

- **Files** (#910, ADR 0057): off unless `OSO_FILE_STORE` is `directory` or `s3`; the web process and the worker need the same
  `OSO_FILE_STORE…` and `OSO_FILE_MAX_MB` settings, and for a directory the same directory. `docker-compose.files.yml` mounts one of the
  server (`OSO_FILES_PATH`). A wrong setting turns files off and is named in the log (`setting-ignored`); the app starts all the
  same. The web process needs four times the largest file in its temporary directory, the worker up to about 400 MB of memory for
  the largest picture. `OSO_FILE_STORE_CLEAN_UP=off` comes before a database is brought back to an earlier day. The installer does not
  ask about files, and keeps the overlay when it is run again.

**Keep these in sync** when changing runtime environment variables, the worker command,
migrations-on-start behavior, or the Dockerfile `runner` target: the prod compose file, the env
template, the installer, ADR 0022 and this file.
