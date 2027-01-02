import "@/server/db/decimalConfig";

import { PrismaPg } from "@prisma/adapter-pg";
import type { Pool } from "pg";

import { type Prisma, PrismaClient } from "@/generated/prisma/client";
import { createConnectionPool, SET_READ_SCOPE, SET_SCOPE } from "@/server/db/connectionPool";
import { getAppDatabaseUrl } from "@/server/db/databaseRoles";
import { toRetryableError } from "@/server/db/retryableErrors";
import { toStockRuleError } from "@/server/db/stockRules";
import { withoutCallValues } from "@/server/db/valueFreeErrors";

/**
 * The app's database handles (#554, ADR 0047).
 *
 * The web process and the worker connect with the app's restricted role (`databaseRoles.ts`), and
 * the database lets that role see a workspace's rows only in a session that acts for the workspace
 * (row-level security). So there is no handle that "just queries": every query goes through one of
 *
 * - `workspaceDb(workspaceId)` — acts for one workspace; the only handle that can write its rows;
 * - `userDb(userId)` — reads one person's own memberships and the workspaces behind them;
 * - `instanceTaskDb(task)` — one of the named tasks that read across workspaces;
 * - `prisma` — the instance's own tables (accounts, sessions, settings and the like). Workspace
 *   rows are invisible through it, and its type does not offer their models.
 *
 * A handle sets who the session acts for with `set_config(…, true)` as the first statement of a
 * transaction: the setting ends with the transaction, so it cannot leak to the next user of a pooled
 * connection, with or without a connection pooler in front of the database. An operation made
 * straight on a handle (`workspaceDb(id).part.findMany(…)`) is therefore a short transaction of its
 * own; `handle.$transaction(fn)` runs several in one.
 */

/**
 * How long a transaction waits for a free connection before it is refused (`P2028`), for every
 * transaction that gives no `maxWait` of its own (#915). Prisma's default, 2 s, is shorter than a
 * busy moment on slow or loaded hardware: requests that only had to wait for their turn, such as
 * many movements of one part that queue on its row lock, failed. It limits the wait for a
 * connection, not how long the transaction may run.
 */
const TRANSACTION_MAX_WAIT_MS = 30_000;

/**
 * The client, with every query's failure passed through the stock rules (#381): a write that
 * breaks one of the database's stock rules fails with that rule's fixed error code
 * (`stockRules.ts`), wherever it was made, in a transaction or not; a query the database aborted
 * as a deadlock or serialization failure fails with `concurrent-change-try-again`
 * (`retryableErrors.ts`, #463). Any other failure keeps its error, without the values of the call
 * (`valueFreeErrors.ts`, #646).
 *
 * A query extension changes no method or result type, so the client keeps the plain
 * `PrismaClient` type; at run time the transaction clients it hands out carry the extension too.
 */
export function createPrismaClient(connectionString: string): PrismaClient {
  return createClientOn(createConnectionPool(connectionString));
}

function createClientOn(pool: Pool): PrismaClient {
  const adapter = new PrismaPg(pool, { disposeExternalPool: true });
  const client = new PrismaClient({ adapter, transactionOptions: { maxWait: TRANSACTION_MAX_WAIT_MS } }).$extends({
    query: {
      async $allOperations({ args, query }) {
        try {
          return await query(args);
        } catch (error) {
          throw withoutCallValues(toRetryableError(toStockRuleError(error)));
        }
      }
    }
  });

  return client as unknown as PrismaClient;
}

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
  connectionPool?: Pool;
};

/**
 * The connections of the process. A production build loads this module once for the pages and once
 * for the route handlers, so what must exist once lives on `globalThis`: otherwise each copy would
 * open, and keep, connections of its own (#579).
 */
function processConnectionPool(): Pool {
  return (globalForPrisma.connectionPool ??= createConnectionPool(getAppDatabaseUrl()));
}

/** The client of this module, on the app's role. Not exported: queries go through a handle. */
const client = globalForPrisma.prisma ?? createClientOn(processConnectionPool());

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = client;
}

/**
 * Options for the few transactions whose work grows with what the user hands them — starting and
 * assembling a build, receiving a purchase order (#379). Prisma's default limit is 5 s; the work is
 * batched so it no longer grows by statements per row, and this longer limit is the margin for
 * slower hardware (a Raspberry Pi) and very large builds or deliveries.
 */
export const LARGE_TRANSACTION_OPTIONS = { timeout: 30_000 } as const;

/**
 * Limits of the transaction around one operation made straight on a handle. A plain query had
 * none — it waited for a connection and ran until it was done — so these are set far beyond
 * anything a query takes: they exist only because a transaction must have them. The same for the
 * reads that share one (`readWorkspace`).
 */
export const SINGLE_OPERATION_OPTIONS = { maxWait: 120_000, timeout: 600_000 } as const;

export type TransactionOptions = {
  maxWait?: number;
  timeout?: number;
  isolationLevel?: Prisma.TransactionIsolationLevel;
};

/**
 * The session settings the policies read (`current_setting('oso.…', true)`); each handle sets
 * exactly one. The names are part of the migration that creates the policies.
 */
type ScopeSetting = "oso.workspace_id" | "oso.user_id" | "oso.instance_task";

async function setScope(
  tx: Pick<Prisma.TransactionClient, "$executeRawUnsafe">,
  setting: ScopeSetting,
  value: string,
  statement: typeof SET_SCOPE | typeof SET_READ_SCOPE = SET_SCOPE
) {
  await tx.$executeRawUnsafe(statement, setting, value);
}

/** The operations of a model that only read. */
const READ_OPERATIONS = new Set([
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "findUnique",
  "findUniqueOrThrow",
  "count",
  "aggregate",
  "groupBy"
]);

type AnyFunction = (...args: unknown[]) => unknown;

/**
 * Runs `fn` in one read-only transaction that acts for `value`: the scope is set before anything is
 * read, and the database refuses a write in it.
 *
 * The caller has its answer as soon as it is read. What was read is as final before the `COMMIT` as
 * after it, so nobody waits for that round trip; the connection goes back to the pool, and the
 * scope with the transaction, once it has ended.
 */
function readInScope<T>(
  setting: ScopeSetting,
  value: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    client
      .$transaction(async (tx) => {
        await setScope(tx, setting, value, SET_READ_SCOPE);
        resolve(await fn(tx));
      }, SINGLE_OPERATION_OPTIONS)
      .catch(reject);
  });
}

/**
 * A handle whose every operation runs in a transaction that first sets `setting` to `value`. It has
 * the shape of a transaction client, so the code written against `Prisma.TransactionClient` takes
 * it as it is.
 *
 * A proxy and not a client extension: an extension cannot put two statements on one connection
 * outside a transaction, and Prisma batches the `findUnique` calls of one tick into one statement
 * whatever each caller's scope is.
 */
function scopedHandle<Handle extends object>(setting: ScopeSetting, value: string): Handle {
  if (!value) {
    throw new Error(`A database handle needs a value for ${setting}.`);
  }

  const run = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, options?: TransactionOptions) =>
    client.$transaction(async (tx) => {
      await setScope(tx, setting, value);

      return fn(tx);
    }, options);

  const delegates = new Map<string, object>();

  return new Proxy({} as Handle, {
    get(_target, property) {
      // A handle is not a promise: `await handle` must give the handle back.
      if (typeof property !== "string" || property === "then") {
        return undefined;
      }

      if (property === "$transaction") {
        return (fn: unknown, options?: TransactionOptions) => {
          if (typeof fn !== "function") {
            throw new Error("A scoped handle runs a transaction from a function, not from a list of queries.");
          }

          return run(fn as (tx: Prisma.TransactionClient) => Promise<unknown>, options);
        };
      }

      if (property.startsWith("$")) {
        return (...args: unknown[]) =>
          run(
            (tx) => (tx as unknown as Record<string, AnyFunction>)[property](...args) as Promise<unknown>,
            SINGLE_OPERATION_OPTIONS
          );
      }

      let delegate = delegates.get(property);

      if (!delegate) {
        delegate = new Proxy(
          {},
          {
            get(_delegate, operation) {
              if (typeof operation !== "string") {
                return undefined;
              }

              const member = (client as unknown as Record<string, Record<string, unknown>>)[property]?.[operation];

              // `fields` and the like: a description of the model, not a query.
              if (typeof member !== "function") {
                return member;
              }

              return (...args: unknown[]) => {
                const perform = (tx: Prisma.TransactionClient) =>
                  (tx as unknown as Record<string, Record<string, AnyFunction>>)[property][operation](
                    ...args
                  ) as Promise<unknown>;

                return READ_OPERATIONS.has(operation)
                  ? readInScope(setting, value, perform)
                  : run(perform, SINGLE_OPERATION_OPTIONS);
              };
            }
          }
        );
        delegates.set(property, delegate);
      }

      return delegate;
    }
  });
}

/** A handle that acts for one workspace; `$transaction` hands out a plain transaction client. */
export type WorkspaceDb = Prisma.TransactionClient & {
  $transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, options?: TransactionOptions): Promise<T>;
};

/**
 * Acts for one workspace: reads and writes that workspace's rows and no other's. The instance's own
 * tables are reachable too, so one transaction can touch both.
 */
export function workspaceDb(workspaceId: string): WorkspaceDb {
  return scopedHandle<WorkspaceDb>("oso.workspace_id", workspaceId);
}

/**
 * Reads that belong together, in one transaction for one workspace (#579): what a page or a list
 * needs one after another costs one round trip each, not one transaction each.
 *
 * - `fn` gets the transaction and hands it on as an argument; there is no "current" one.
 * - Permission checks go into it too, before the reads they protect.
 * - No `Promise.all` inside: one connection answers one query at a time. Reads that need nothing
 *   from each other run faster as groups side by side, each with its own call.
 * - Nothing inside opens another handle: it would wait for a second connection while holding one.
 */
export function readWorkspace<T>(
  workspaceId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  if (!workspaceId) {
    throw new Error("A database handle needs a value for oso.workspace_id.");
  }

  return readInScope("oso.workspace_id", workspaceId, fn);
}

/** The models without a workspace: the instance's own tables. `docs/decisions/0047` gives each one's reason. */
type InstanceModel =
  | "user"
  | "account"
  | "session"
  | "verification"
  | "rateLimit"
  | "rateLimitWindow"
  | "spentWorkspaceGrant"
  | "permission"
  | "exchangeRate"
  | "instanceSettings"
  | "signUpInvitation"
  | "apiToken"
  | "apiTokenWorkspace"
  | "oAuthClient"
  | "oAuthGrant"
  | "oAuthGrantWorkspace"
  | "oAuthAuthorizationCode"
  | "oAuthToken"
  | "feedbackReport"
  | "feedbackComment"
  | "feedbackAttachment"
  | "storedObject";

type RawOperation = "$queryRaw" | "$queryRawUnsafe" | "$executeRaw" | "$executeRawUnsafe";

/** A transaction on the instance's own tables. */
export type InstanceTransaction = Pick<Prisma.TransactionClient, InstanceModel | RawOperation>;

export type InstanceDb = InstanceTransaction & {
  $transaction<T>(fn: (tx: InstanceTransaction) => Promise<T>, options?: TransactionOptions): Promise<T>;
};

/**
 * The instance's own tables: accounts, sessions, tokens, settings, feedback. It acts for no
 * workspace, so the database shows it no workspace's rows — also through a relation or a raw query —
 * and refuses its writes to them.
 */
export const prisma: InstanceDb = client as unknown as InstanceDb;

/**
 * Makes an open transaction on the instance's tables act for one workspace from here on, until it
 * ends or enters another: for the few jobs that are one transaction over an account and its
 * workspaces (purging an account deletes the workspaces only that account owned, one by one).
 */
export async function enterWorkspace(tx: InstanceTransaction, workspaceId: string): Promise<Prisma.TransactionClient> {
  if (!workspaceId) {
    throw new Error("A database handle needs a value for oso.workspace_id.");
  }

  await setScope(tx, "oso.workspace_id", workspaceId);

  return tx as Prisma.TransactionClient;
}

/**
 * Lets an open transaction read as one person for the length of `fn`, whatever else it acts for:
 * deleting a workspace has to find another workspace of a token's owner to move the token to. Only
 * reads are open to a person's scope (policy `user_scope`), and the scope is taken back afterwards.
 */
export async function withUserScope<T>(
  tx: Prisma.TransactionClient,
  userId: string,
  fn: (tx: UserTransaction) => Promise<T>
): Promise<T> {
  if (!userId) {
    throw new Error("A database handle needs a value for oso.user_id.");
  }

  await setScope(tx, "oso.user_id", userId);

  const result = await fn(tx);

  // After a failure the transaction is over, and the setting with it.
  await setScope(tx, "oso.user_id", "");

  return result;
}

type ReadOperation = "findMany" | "findFirst" | "findUnique" | "findFirstOrThrow" | "findUniqueOrThrow" | "count";

type ReadOnly<Model extends keyof Prisma.TransactionClient> = {
  [M in Model]: Pick<Prisma.TransactionClient[M], ReadOperation & keyof Prisma.TransactionClient[M]>;
};

/**
 * What a person's own scope reads: their memberships and the workspaces behind them — next to the
 * instance's own tables, whose rows about that person (tokens, connected apps) point at those
 * workspaces. Not the roles they hold there: those are the workspace's own rows, read acting for it
 * (`enterWorkspace`, once the membership is read).
 */
export type UserTransaction = InstanceTransaction & ReadOnly<"workspace" | "workspaceMember">;

export type UserDb = UserTransaction & {
  $transaction<T>(fn: (tx: UserTransaction) => Promise<T>, options?: TransactionOptions): Promise<T>;
};

/**
 * Acts for one person, before a workspace is chosen: reads that person's memberships and the
 * workspaces they are a member of. Nothing else of any workspace, and no writes (policy
 * `user_scope`).
 */
export function userDb(userId: string): UserDb {
  return scopedHandle<UserDb>("oso.user_id", userId);
}

/** `readWorkspace` for a person's own scope: their memberships and the workspaces behind them. */
export function readUser<T>(userId: string, fn: (tx: UserTransaction) => Promise<T>): Promise<T> {
  if (!userId) {
    throw new Error("A database handle needs a value for oso.user_id.");
  }

  return readInScope("oso.user_id", userId, fn);
}

/**
 * The named tasks that read across workspaces. Each is a policy of its own in the database, which
 * says what the task may read; none may write.
 *
 * - `workspace-directory`: the workspaces with their members and the members' roles, for the
 *   administration panel: its lists of workspaces and accounts, and what an account owns before it
 *   is deleted.
 * - `workspace-address`: whether an address is taken, before a workspace is created at an address
 *   someone else chose (the provider's grant, ADR 0045 § 6). The workspaces' own rows, nothing
 *   inside them.
 * - `retention-sweep`: the worker's search for archived workspaces whose retention has run out.
 *   Archived workspaces' own rows only.
 * - `workspace-invitation`: an invited person's view of their invitations (#58), before they are a
 *   member: an invitation found by its link's token or by the person's email, and the workspace's
 *   own row behind an invitation to it (its name). Nothing else inside the workspace. Also the
 *   worker's search for the workspaces that have an invitation old enough to remove (#667).
 * - `picture-preparation`: the worker's search for pictures whose smaller versions are still to be
 *   made (#910). The records of those pictures only; it then acts for the workspace of each.
 */
type InstanceTaskTransactions = {
  "workspace-directory": InstanceTransaction &
    ReadOnly<"workspace" | "workspaceMember" | "workspaceMemberRole" | "role">;
  "workspace-address": ReadOnly<"workspace">;
  "retention-sweep": ReadOnly<"workspace">;
  "workspace-invitation": InstanceTransaction & ReadOnly<"workspace" | "workspaceInvitation">;
  "picture-preparation": ReadOnly<"storedFile">;
};

export type InstanceTask = keyof InstanceTaskTransactions;

export type InstanceTaskDb<Task extends InstanceTask> = InstanceTaskTransactions[Task] & {
  $transaction<T>(
    fn: (tx: InstanceTaskTransactions[Task]) => Promise<T>,
    options?: TransactionOptions
  ): Promise<T>;
};

/** Reads across workspaces for one named task, and only what that task's policy shows. */
export function instanceTaskDb<Task extends InstanceTask>(task: Task): InstanceTaskDb<Task> {
  return scopedHandle<InstanceTaskDb<Task>>("oso.instance_task", task);
}
