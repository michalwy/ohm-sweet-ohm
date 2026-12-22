import pg from "pg";

/**
 * The app's connections, made to spend fewer round trips to the database (#579, ADR 0047 § 4).
 *
 * Every read acts for somebody, so it is a transaction: `BEGIN`, the scope, the query, `COMMIT`.
 * Sent one by one, the first two cost a round trip each before anything is read. Neither has an
 * answer worth waiting for on its own, so the connection keeps `BEGIN` back until the transaction's
 * first statement and, when that is the statement that sets the scope, sends the two as one message.
 *
 * What the database executes is the same, in the same order, in the same transaction; if the scope
 * cannot be set, nothing after it runs. A transaction that starts with any other statement is sent
 * `BEGIN` first, as it always was.
 */

/** Sets a scope for one transaction. The statement the handles of `prisma.ts` send, to the letter. */
export const SET_SCOPE = "SELECT set_config($1, $2, true)";

/**
 * The same for a transaction that only reads: the database then refuses a write in it, whoever asks
 * (`transaction_read_only` is what `SET TRANSACTION READ ONLY` sets).
 */
export const SET_READ_SCOPE = "SELECT set_config($1, $2, true), set_config('transaction_read_only', 'on', true)";

const scopeStatements = new Set([SET_SCOPE, SET_READ_SCOPE]);

type Query = { text: string; values?: unknown[] };

function asQuery(args: unknown[]): Query | null {
  const [query, values] = args;

  // The pool's own calls pass a callback; they are never part of a transaction.
  if (args.some((arg) => typeof arg === "function")) {
    return null;
  }

  if (typeof query === "string") {
    return { text: query, values: Array.isArray(values) ? values : undefined };
  }

  const { text, values: own } = (query ?? {}) as Partial<Query>;

  return typeof text === "string" ? { text, values: own ?? (Array.isArray(values) ? values : undefined) } : null;
}

/** The scope's statement with its two values written in, since one message cannot carry parameters. */
function withValues({ text, values = [] }: Query): string | null {
  if (!scopeStatements.has(text) || values.length !== 2 || !values.every((value) => typeof value === "string")) {
    return null;
  }

  const [setting, value] = (values as string[]).map((part) => pg.escapeLiteral(part));

  return text.replace("$1, $2", () => `${setting}, ${value}`);
}

const NO_ROWS = { command: "BEGIN", rowCount: null, oid: 0, fields: [], rows: [] };

class ScopeClient extends pg.Client {
  #begin = false;

  // One implementation behind the driver's many overloads; it answers what the driver would.
  override query(...args: unknown[]): never {
    const send = (...sent: unknown[]) => (super.query as (...a: unknown[]) => unknown)(...sent);
    const query = asQuery(args);

    if (query?.text === "BEGIN") {
      this.#begin = true;

      return Promise.resolve(NO_ROWS) as never;
    }

    if (!this.#begin) {
      return send(...args) as never;
    }

    this.#begin = false;

    const scope = query && withValues(query);

    if (scope) {
      return (send(`BEGIN; ${scope}`) as Promise<unknown>).then((results) => (results as unknown[])[1]) as never;
    }

    return (send("BEGIN") as Promise<unknown>).then(() => send(...args)) as never;
  }

  /** Forgets a `BEGIN` nothing followed: the next user of the connection starts clean. */
  dropBegin() {
    this.#begin = false;
  }
}

/**
 * Opening a connection takes several round trips of its own, and the driver closes one after ten
 * seconds without work, so whoever reads a page for longer than that would wait for new ones at the
 * next click. A few stay open instead: as many as a page's reads use side by side.
 */
const KEPT_CONNECTIONS = 4;
const IDLE_CONNECTION_MS = 60_000;

export function createConnectionPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    Client: ScopeClient,
    min: KEPT_CONNECTIONS,
    idleTimeoutMillis: IDLE_CONNECTION_MS,
    keepAlive: true,
    // A script or a test that is done ends, whatever connections are still open.
    allowExitOnIdle: true
  } as pg.PoolConfig);

  pool.on("release", (_error, client) => (client as unknown as ScopeClient).dropBegin());

  return pool;
}
