# ADR 0047 — Workspace Isolation Enforced by the Database

## Status

Accepted (2026-12-18, #554; takes over #146). The owner decided on 2026-12-18 (#554 *Decisions*)
that the database itself keeps one workspace's data from another (row-level security), that the
app's role and the migration role are separate, that the app's role gets no `TRUNCATE`, and that
role names come from the installation's configuration, because several installations may share one
PostgreSQL server. The mechanism is recorded here. Amends ADR 0022 (point 3) and ADR 0046
(points 1 and 6).

Amended 2026-12-22 (#579): how a transaction that only reads is sent, and how a page's reads share
one (§ 4, *Fewer round trips*). The policies, the roles and what each handle may reach are unchanged.

## Context

A workspace's data was kept apart by the app alone: every query carried a `workspaceId` filter, and
the isolation suite (#551) checked the surface for one that was forgotten. One missing filter, one
raw query, one relation followed without a thought was enough to show a workspace somebody else's
rows. The app also connected as the role that owns the schema, so a defect that let a caller shape
a statement could change or drop tables.

## Decision

### 1. Policies

Every table that holds a workspace's data has row-level security
(`prisma/migrations/20261218180000_row_level_security`). A session says who it acts for with a
setting that lasts for one transaction, and each table's policy `workspace_scope` (read and write)
compares the row with it:

- 36 tables carry `workspaceId`: `"workspaceId" = current_setting('oso.workspace_id', true)`;
- `Workspace` itself compares its `id`;
- 8 tables belong to a workspace through their parent row (`AttributeChoiceOption`,
  `OrganizationRole`, `PartSupplierPriceBreak`, `PurchaseOrderAdditionalCost`, `PurchaseOrderItem`,
  `RolePermission`, `ShoppingListItem`, `WorkspaceMemberRole`): the policy is an `EXISTS` on the
  parent with the same comparison. No column was added to them.

With nothing set, the setting is null, the comparison is not true, and a session reads no row and
writes none. Row security is enabled, **not forced**: it binds every role except the tables' owner,
which is the migration role.

The comparison is a plain equality on an indexed column. The planner estimates it as it estimated
the app's own filter, which every query still carries (the policy is the safety net, not a
replacement for the filter).

### 2. The ways through

Reads that legitimately are not "one workspace" each have a named, read-only policy of their own.
None can write, and there is no blanket bypass in the app.

| Policy | Tables | Setting | What it is for |
| --- | --- | --- | --- |
| `user_scope` | `WorkspaceMember`, `Workspace` | `oso.user_id` = a person | A person's own memberships and the workspaces behind them: how a request finds out which workspace it may act for, the workspace picker, a token's or connected app's reach. |
| `workspace_directory` | `Workspace`, `WorkspaceMember`, `WorkspaceMemberRole`, `Role` | `oso.instance_task` = `workspace-directory` | The administration panel: its lists of workspaces and accounts, what an account owns before it is deleted, the workspace a feedback report was sent from. No permissions, no records. |
| `workspace_address` | `Workspace` | `oso.instance_task` = `workspace-address` | Whether an address is taken, before a workspace is created at an address someone else chose (ADR 0045 § 6). |
| `retention_sweep` | `Workspace` | `oso.instance_task` = `retention-sweep` | The worker's search for archived workspaces whose retention has run out. Archived rows only. |
| `workspace_invitation` | `WorkspaceInvitation`, `Workspace` | `oso.instance_task` = `workspace-invitation` | Finding a workspace invitation (#58) before its invitee belongs to the workspace: by its link's token hash, or by the signed-in person's email for the workspace picker and for admission in external mode (ADR 0045 § 4). Only workspaces that have an invitation; no members, roles or records. Accepting one is a write acting for the workspace. The worker also reads here which workspaces have an invitation old enough to remove (#667); it removes them acting for each workspace. |
| `picture_preparation` | `StoredFile` | `oso.instance_task` = `picture-preparation` | The worker's search for pictures whose smaller versions are still to be made (#910, ADR 0057 § 5). Only those; the work itself acts for each workspace. |

What a person may do in a workspace (their roles and the roles' permissions) is the workspace's own
data and has no way through: it is read acting for the workspace, in the same transaction that has
just read the membership as the person (`loadMembership` in `src/server/access-control/actor.ts`).
The domain functions' role-only re-check (`hasWorkspacePermission`) reads the same rows acting for
the workspace its caller already acts in. A way through for the roles was tried first and dropped:
its policies nest (a permission's role, the role's holders, the holder's membership), and planning
them cost more per request than the whole read.

Other paths that used to cross workspaces were restructured instead of being given a policy:
creating a workspace acts for the new workspace's id, made beforehand; a taken slug is found by the
unique index and retried; the administrator's storage figures are measured one workspace at a time;
deleting a workspace or an account's workspaces enters each workspace in turn; moving a token or a
connected app off a deleted workspace reads its owner's other memberships as that person.

### 3. The instance's own tables

These have no row-level security. They hold no workspace's records; where a row names a workspace,
it is a person's or the operator's row about it.

| Table | Why it is the instance's |
| --- | --- |
| `User` | An account of the instance; a person exists before and outside any workspace. |
| `Account`, `Session`, `Verification`, `RateLimit` | The sign-in library's: credentials, sessions found by their cookie before anyone is known, verification values, request counters. |
| `RateLimitWindow` | The app's own request counters, keyed by limit and caller. |
| `SpentWorkspaceGrant` | Identifiers of used workspace creation grants, read before the workspace exists. |
| `Permission` | The fixed list of permission keys, the same for every workspace. |
| `ExchangeRate` | The published exchange rates, shared by every workspace by design. |
| `InstanceSettings`, `SignUpInvitation` | The instance's settings and invitations to open an account on it. |
| `ApiToken`, `ApiTokenWorkspace` | A person's credential, found by its secret before anyone is known, and the workspaces it reaches: the token's scope, not a workspace's record. |
| `OAuthClient`, `OAuthGrant`, `OAuthGrantWorkspace`, `OAuthAuthorizationCode`, `OAuthToken` | Registered apps and a person's connections to them, found by their secrets. |
| `FeedbackReport`, `FeedbackComment`, `FeedbackAttachment` | Reports to the instance's operator; a report may name the workspace it was sent from. |
| `StoredObject` | What the file store holds, under random names (#910, ADR 0057 § 2). It names no workspace, and its clean-up must see every row: a hidden one would pass for an object without a record. |
| `_prisma_migrations` | The migration history; the app's role may only read it. |

The job queue's tables (schema `pgboss`) are the queue's; a job names a workspace only as its
payload, and the worker enters that workspace to do it.

### 4. Handles in the app

There is no handle that "just queries" (`src/server/db/prisma.ts`). The process's one client is not
exported; every query goes through one of:

- `workspaceDb(workspaceId)`: acts for one workspace, and is the only handle that can write its
  rows;
- `userDb(userId)`: reads as one person (policy `user_scope`);
- `instanceTaskDb(task)`: one of the named tasks above;
- `prisma`: the instance's own tables. Its type does not offer the workspace models.

A handle sets its setting with `set_config(…, true)` as the first statement of a transaction, so it
ends with the transaction and cannot leak to the next user of a pooled connection, with or without
a connection pooler in front of the database. An operation made straight on a handle is a short
transaction of its own; `handle.$transaction(fn)` runs several in one. `enterWorkspace(tx, id)` and
`withUserScope(tx, userId, fn)` change who an open transaction acts for, for the few jobs that are
one transaction over several scopes.

The workspace is named by the caller, in code, after the request's membership has been resolved; it
is never taken from an ambient context. Prisma batches the `findUnique` calls of one tick into one
statement whatever each caller is acting for, so a scope carried implicitly (an
`AsyncLocalStorage`, a session-level setting on a pooled connection) could be applied to another
caller's query.

A relation from an instance table into a workspace table is filtered like any other read: through
the `prisma` handle a report's `workspace` is null. The types cannot say so, which is what the
direct database test and the named handles are for.

#### Fewer round trips (#579)

A transaction per read made a page wait for four round trips to the database per read, one after
another. What is sent stays the same transaction with the same setting; it waits less:

- **`BEGIN` travels with the scope.** The app's connections (`src/server/db/connectionPool.ts`) hold
  `BEGIN` back until the transaction's first statement, and send it in one message with that
  statement when it is the one that sets the scope. The database runs the two in order, and nothing
  that follows runs if the scope cannot be set. Any other first statement is sent after its
  `BEGIN`. A `BEGIN` that nothing followed is forgotten when the connection goes back to the pool.
- **A read does not wait for its `COMMIT`.** Its answer is handed over as soon as it is there; the
  connection returns to the pool, and the setting ends, when the transaction has ended, as before.
  This applies to the model operations that only read, and to the two functions below; everything
  else (a write, raw SQL, `handle.$transaction`) still answers after its `COMMIT`.
- **Such a transaction is read-only.** The statement that sets its scope also sets
  `transaction_read_only`, so the database refuses a write in it, and refuses to turn that off.
- **Reads that belong together share one**: `readWorkspace(workspaceId, fn)` and
  `readUser(userId, fn)`. `fn` gets the transaction and passes it on as an argument (`db`), so who a
  query acts for is still named in code and never ambient. The permission check goes into the same
  transaction, before the reads it protects, and a refusal ends it. Reads that need nothing from
  each other run as groups side by side, each in a transaction of its own that sets its own scope.
- **A few connections stay open** (4 of at most 10), because opening one takes several round trips
  and the driver closed all of them after ten quiet seconds. A process has one pool: a production
  build loads the module once for the pages and once for the route handlers, and each used to open
  ten of its own.

### 5. Two roles, named by the installation

- **The migration role** owns the schema. `DATABASE_URL` names it, as it always has. Only the
  migration step (`pnpm migrate`) connects with it.
- **The app's role** may `SELECT`, `INSERT`, `UPDATE` and `DELETE` rows, read the migration history
  and use the job queue's tables. It cannot create, alter or drop anything, has no `TRUNCATE`, and
  row-level security binds it. The web process and the worker connect with it.

No migration creates or names a role: roles belong to the server, their names to the installation
(`src/server/db/databaseRoles.ts`).

- With only `DATABASE_URL` set, the app's role is derived: named after the database with `_app`
  added (a server keeps database names unique, so installations that share a server get a role
  each, even when one role owns all their schemas), or `OSO_APP_DATABASE_ROLE`; its password is an
  HKDF-SHA256 of the migration role's password, bound to the database and the role's name.
- With `OSO_APP_DATABASE_URL` set, that connection string is used as it is: the operator names the
  role and its password.

A part of the migration step of its own (`scripts/database-roles.ts`,
`src/server/db/provisionDatabaseRoles.ts`) creates the role when it does not exist (with a
SCRAM-SHA-256 verifier computed by the step, so no statement carries a password), grants exactly
the rights above, sets default privileges so that tables of later migrations come with them, keeps
a derived role's password in step, closes the database to every role but the installation's two
(`REVOKE CONNECT … FROM PUBLIC`), and then connects as the app's role to check what it holds. It
changes nothing when everything is in place, so it runs on every update. `pnpm
prisma:migrate:deploy` runs the whole step, so an installation whose start command predates the
separate step gets the role too.

It refuses, with a message that says what to do: a role that is a superuser, has `BYPASSRLS`, is
the migration role or a member of it, owns a table or may create in the schema; a role that another
database of the server already lets in (another installation's); and a missing role that the
migration role may not create, with the manual route (create the role by hand, set
`OSO_APP_DATABASE_URL`). A migration role that may not close the database gets a warning, not a
failure.

`GET /api/health/ready` answers `not-ready` while the process is connected with a role that the
policies do not bind, so a copy started with the wrong role serves nothing.

### 6. Migrations after this one

A migration that creates a table for a workspace's data enables row-level security and creates its
`workspace_scope` policy in the same file; the direct database test fails for a table that has
neither a policy nor a place in the list of the instance's own tables, with its reason
(`docs/agents/testing.md`).

Since then: `20261218193516_workspace_invitations` (#58) added `WorkspaceInvitation` (with
`workspaceId`) and `WorkspaceInvitationRole` (through its parent), each with `workspace_scope`, and
the way through `workspace_invitation` above.

## Consequences

- Expand first (`docs/agents/testing.md`): the migration adds policies and changes no row, column
  or index. The release before this one connects as the owner, which the policies do not bind, so
  it works against the new schema exactly as before; `database-roles.serial.ts` proves it on a
  database updated from the previous schema.
- In derived mode the app's processes still hold `DATABASE_URL` in their environment: the
  restriction is on the connection the app uses, and what it buys is that a defect in a query
  cannot cross workspaces or touch the schema. An operator who wants the owner's credentials kept
  from the app entirely sets `OSO_APP_DATABASE_URL` and gives `DATABASE_URL` to the migration step
  only.
- The role in `DATABASE_URL` has to be allowed to create a role (`CREATEROLE`) the first time the
  step runs, or the app's role is made by hand first.
- Other roles of the server (a monitoring or backup role that is not a superuser) lose their
  `CONNECT` on the installation's database and have to be granted it by name.
- Cost: every operation made straight on a handle is a transaction, which adds three round trips
  (`BEGIN`, `set_config`, `COMMIT`) to it, and the queries Prisma sends for one operation's
  relations share that transaction's connection instead of running side by side. Planning a
  statement with its policy costs about 0.1 ms. Measured on whole REST requests against a workspace
  of 5,210 parts, where one round trip takes 0.4 ms (#554's pull request has the table): a request's
  authentication goes from 8 ms to 15 ms, a list page takes 6 to 33 ms longer (the parts list, 17
  operations, the most) and a report 12 to 15 ms. The added time grows with the number of
  operations and the round-trip time to the database, not with the data. *Amended by #579:* one
  read made straight on a handle now waits for two round trips instead of four, and reads that
  belong together share one transaction (`readWorkspace`, § 4); #579's pull request has the table.
- Two reads of one shared transaction are still two statements: under the default isolation level
  each sees what was committed when it started, as it did when they were two transactions.
- The planner's estimates for a policy rely on the tables' statistics like any other condition; a
  database filled in bulk needs its `ANALYZE` (autovacuum does it in normal use).
- Tests use two clients: the app's handles under test, and `tests/integration/ownerPrisma.ts` (the
  migration role) to build and inspect fixtures across workspaces.
- Rejected: a column `workspaceId` on the eight child tables (a data-rewriting migration for a
  cheaper policy; can be added later, expand first); `FORCE ROW LEVEL SECURITY` (the release before
  this one, and the migrations, connect as the owner); a `SECURITY DEFINER` function or a
  `BYPASSRLS` role for the cross-workspace reads (a blanket way through, which #554 rules out); an
  ambient scope (above); a fixed role name such as `oso_app` (two installations on one server would
  share it); granting rights in the migration file (it would have to name a role).
