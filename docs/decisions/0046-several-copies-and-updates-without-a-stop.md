# ADR 0046 — Several Copies of the App, and Updates Without a Stop

## Status

Accepted (2026-12-18, #550). The owner decided on 2026-12-18 (#550 *Decisions*) that updates keep
downtime to a minimum, that nothing built now may block running on Kubernetes or on several servers
later, and that schema migrations are a separate step of a release, not something a process does
when it starts. The mechanism is recorded here. Amends ADR 0022 (points 3 and 6) and ADR 0044
(point 5).

## Context

An installation ran one web process and one worker. Updating it meant stopping both and starting
the new version, which migrated the database as it started. Several things tied the app to one
process:

- the app container's command was `sh -c "pnpm prisma:migrate:deploy && pnpm start"`: every start
  migrated, and the shell, as the container's first process, never passed `SIGTERM` on, so
  `docker stop` waited and then killed the server in the middle of its requests;
- Better Auth's rate limits (on in production) and OSO's feedback limits (#325, #536) were counted
  in each process's memory, so two copies allowed twice as much;
- the key that signs MCP questions in progress (`requestState`, ADR 0044) was made by each process
  when it started, so an answer that reached another copy, or a restarted one, was refused;
- the worker stopped pg-boss without saying how long to wait for the jobs in hand.

## Decision

1. **The migration step is a command of the image**: `pnpm migrate` runs `prisma migrate deploy`,
   then installs or upgrades the job queue's own tables (pg-boss, `scripts/migrate-queue.ts`), and
   exits. `docker-compose.prod.yml` runs it as the one-shot `migrate` service; `app` and `worker`
   start only once it has succeeded. pg-boss still checks its tables when a process starts the queue,
   under a lock of its own — after the step it finds nothing to do, and an installation whose start
   command predates the step keeps working.
   *Amended by [ADR 0047](0047-workspace-isolation-in-the-database.md) (#554):* the step's third
   part creates and checks the app's restricted database role; a process no longer installs the
   queue's tables (its role may not), it only checks them, and `pnpm prisma:migrate:deploy` runs
   the whole step for the start commands that predate it.
   *Amended by [ADR 0053](0053-supplier-credentials-at-rest.md) (#715):* the step's fourth part brings
   the stored supplier credentials to the form the settings ask for.
2. **The web process never migrates.** The image's default command is
   `node node_modules/next/dist/bin/next start`: node runs Next.js directly, with no shell or `pnpm`
   in between, so it receives `SIGTERM`.
3. **Two health addresses**, without sign-in, saying nothing beyond the status:
   `GET /api/health/live` (`200 alive` while the process answers) and `GET /api/health/ready`
   (`200 ready` once the database answers and `_prisma_migrations` holds every migration of the
   build's `prisma/migrations`, else `503 not-ready`; `src/server/health/readiness.ts`). A schema
   with migrations the build does not know is ready: migrations expand before they contract
   (`docs/agents/testing.md`), so a version works against the schema of the one after it. The
   compose health check uses the ready address.
4. **A clean stop.** On `SIGTERM`, Next.js closes its listener (no new connections), lets the
   running requests finish and exits. The worker (`src/server/jobs/worker.ts`) stops pg-boss
   gracefully: no new jobs, the jobs in hand finish for up to `OSO_WORKER_STOP_TIMEOUT_MS`
   (25 s), and any still running are failed back to the queue, which retries them on another copy.
   The compose file gives the app 30 s and the worker 40 s to stop. Every job may run again safely
   (a deletion of a workspace already gone skips it; the sweeps act only on what is still due).
5. **Nothing a request relies on lives only in one process's memory:**
   - Better Auth's rate limits use its database storage (`RateLimit`), atomic per request;
   - OSO's fixed-window limits (feedback reports, feedback uploads, anonymous reports instance-wide)
     use `RateLimitWindow` (`src/server/db/rateLimits.ts`): one `INSERT … ON CONFLICT DO UPDATE`
     takes and counts, with the database's clock, and old windows are pruned as new ones start;
   - keys that copies must share are derived from `BETTER_AUTH_SECRET` with HKDF
     (`src/server/auth/authSecret.ts`); the first is the `requestState` signing key of ADR 0044.

   **Deliberately per process**, because each is a cache of something the build or a provider
   gives, or guards the process's own memory:
   - the feedback upload gate (2 uploads read at once, #536): it bounds this process's memory;
   - the turns of file uploads (4 at once, #910, ADR 0057 § 3): they bound this process's temporary directory;
   - the OAuth client metadata cache (`clientMetadataFetch.ts`): fetched documents with an expiry;
   - the record of exchange-rate provider requests made for list reads (#500): at most one request
     per pair and day per copy instead of per installation;
   - the MCP skills catalog, shared output shapes and MCP App view files: content of the build;
   - the Prisma client and pg-boss instance: connections;
   - Next.js's own caches (`.next/cache`). Copies of one image share its build-time keys; during an
     update a page of the old version that calls the new one may be asked to reload. *Amended by ADR
     0051 (#676):* the key of the action ids is the same in every build, and an open page goes on working.
6. **Configuration comes only from the environment** (`.env`, `.env.prod.example`), and the app
   writes nothing to the container's disk that must survive it: data, files of feedback reports
   and limits are in the database. Every copy gets the same `DATABASE_URL` and
   `BETTER_AUTH_SECRET`. *Amended by ADR 0047 (#554):* a copy connects with the app's role, which
   it derives from `DATABASE_URL` or reads from `OSO_APP_DATABASE_URL`. *Amended by
   [ADR 0057](0057-file-store.md) (#910):* an upload passes through the temporary directory, in a file without a name that ends
   with the request; a directory for files, where one is set up, is one that every copy and the worker share.
7. **A simple installation keeps working** with one copy of each. The update command it always used
   still works; the recommended one migrates first, while the running version still serves:
   `docker compose pull && docker compose run --rm migrate && docker compose up -d
   --remove-orphans`. The installer runs the same three steps. An installation made by an earlier
   installer keeps its compose file, which still migrates on start, until the installer is run
   again.
8. **Rolling one version out over another is the operator's business** (#550 *Decisions*): the app
   provides the step, the addresses and the clean stop that a reverse proxy, a second compose
   service, several servers or an orchestrator need. Nothing here assumes one host.

## Consequences

- An update's downtime with the stack as shipped is the new app's start, a few seconds; with two
  copies behind a proxy that follows `/api/health/ready`, none.
- Each sign-in and feedback request now writes a row; both are rare.
- `replicas.test.ts` runs two production web processes and worker copies against one database; it
  builds the app once (about a minute).
- Rejected: Redis or another shared store for the limits (a new service for every installation);
  migrating at start under a lock (the owner wants a separate step, and a failed migration would
  then stop the new version only after the old one was stopped); a custom Next.js server for the
  stop (Next.js's own `next start` already drains its requests once it receives the signal).
