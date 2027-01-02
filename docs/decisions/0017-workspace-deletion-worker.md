# ADR 0017 — Workspace Deletion Worker

## Status

Accepted

## Context

Permanent deletion of a workspace requires cascading through all workspace-scoped data (parts, inventory entries, purchase orders, shopping lists, organizations, attributes, storage locations, roles, and integration configuration). Running this inline in an HTTP request handler risks timeouts and keeps the UI blocked for the duration.

Two future callers need the same deletion path:
- Issue #55: manual permanent deletion triggered by an admin
- Issue #72: automatic retention-based deletion after an archived workspace ages past a configurable threshold

A shared background worker provides a single authoritative implementation of the cascade logic and decouples the callers from the execution.

## Decision

Use **pg-boss** as the job queue for workspace deletion jobs, backed by PostgreSQL.

The worker runs as a **separate Docker Compose service** (`worker`) that shares the same image as the application service. It polls pg-boss for pending `workspace-deletion` jobs and executes each one by calling `prisma.workspace.delete()`, which cascades all workspace-scoped entities at the database level via the existing `ON DELETE CASCADE` foreign key constraints.

A `deletionScheduledAt` timestamp is added to the `Workspace` model. Setting this field signals that a workspace is queued for deletion; the UI reflects this as "Deletion in progress" and hides the Restore button.

### Why pg-boss over a raw polling table

- PostgreSQL-native: no additional infrastructure (no Redis, no broker)
- Handles advisory locking, at-least-once delivery, retries, and job visibility out of the box
- Minimal dependency footprint — `pg` is already in the project

### Cascade deletion approach

`prisma.workspace.delete()` issues a single `DELETE FROM "Workspace" WHERE id = $1`. All 24+ workspace-scoped tables carry `ON DELETE CASCADE` on their `workspaceId` foreign key, so the database cascades the deletion automatically and atomically.

### Enqueue-first ordering

`enqueueWorkspaceDeletion` enqueues the pg-boss job before stamping `deletionScheduledAt`. This ensures that if the stamp fails, the worker's safety guard (it checks `deletionScheduledAt != null` before deleting) prevents execution. If the enqueue fails, no visible state change occurs.

### Idempotency

- `enqueueWorkspaceDeletion`: returns early if `deletionScheduledAt` is already set — does not enqueue a second job.
- `executeWorkspaceDeletion`: returns early if the workspace no longer exists, or if `deletionScheduledAt` is null.

## Priorities (#617, 2026-12-24)

Every job has a class that says who waits for it, and a free worker takes the highest first, then the oldest. The owner decided the classes, their limits and these assignments.

| Class | Who waits | Higher classes may hold it back for at most | Jobs today |
| --- | --- | --- | --- |
| `interactive` | a person, looking at the screen | – | `picture-preparation` of a picture just added (#910) |
| `soon` | a person, but not at the screen | 10 minutes | none |
| `background` | nobody | 1 hour | `workspace-deletion` asked for by a workspace or instance administrator, `picture-preparation` for pictures that wait without a job |
| `housekeeping` | nobody, and nobody would miss it for a day | 24 hours | `workspace-deletion` queued by the nightly sweep, `retention-check`, `account-purge`, `feedback-fix-delivery`, `ended-records-removal`, `feedback-retention`, `file-removal`, `file-clean-up` |

- **The class follows who waits for this job.** Each kind has a default (`DEFAULT_JOB_CLASS`, `src/server/jobs/jobClasses.ts`; a kind without one does not compile), and `sendJob` takes another. The app queues and schedules only through `src/server/jobs/jobQueue.ts`.
- **The class is the job's pg-boss `priority`.** Queues need no order between them: each has its own place in the worker.
- **A job does not wait for higher classes past its limit.** The worker checks the waiting jobs at its start and every minute, and raises one that is due above every class, a minute before the limit. Among raised jobs the lower class goes first, so that a long line of old `background` jobs cannot hold a `housekeeping` one back past its own limit; then the oldest. The wait counts from when the job was queued, delayed or last failed. The limit covers only the wait higher classes cause, not a queue longer than the worker manages or the job in hand.
- **A retry keeps its class.** A raised job says its class by its priority, and one that fails starts its wait again.
- **Updating:** a job queued without a class (priority 0, by the release before) runs as before; the worker gives it its class, for a deletion by who triggered it.
- **Order of subjects:** no two of today's jobs depend on each other's order. Where two ever do, their order wins over the class.
- **Low jobs are not cut up:** a workspace is deleted completely or not at all, and `account-purge` is one run. Each holds only its own queue's place.

No migration of the app's schema: pg-boss's tables already have the priority.

## Consequences

- **New npm dependency**: `pg-boss` is added as a production dependency. pg-boss creates its own schema tables in the application's PostgreSQL database on first start.
- **New Docker Compose service**: the `worker` service runs alongside `app` in `docker-compose.yml` and `docker-compose.dev.yml`. Both services build from the same Dockerfile.
- **New Prisma field**: `Workspace.deletionScheduledAt DateTime?` with a corresponding migration.
- **Schema for new entities**: when adding new workspace-scoped entity types, include them in the cascade by ensuring their `workspaceId` FK carries `onDelete: Cascade` in the Prisma schema. The worker needs no code changes as long as the DB constraint is correct.
- **Queue must be created before use**: callers must call `boss.createQueue(WORKSPACE_DELETION_JOB)` (idempotent) before `boss.send()`. This is done in `enqueueWorkspaceDeletion` and in the worker startup.

## References

- ADR 0016 — Workspace Archiving (prerequisite: workspaces must be archived before deletion)
- Issue #55 — Manual permanent deletion of archived workspaces
- Issue #72 — Automatic retention-based deletion
- Issue #74 — This worker (the issue being closed by this ADR)
