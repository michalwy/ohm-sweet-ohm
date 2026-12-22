import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import type { PoolClient } from "pg";

import { createConnectionPool, SET_READ_SCOPE, SET_SCOPE } from "../../src/server/db/connectionPool";
import { getAppDatabaseUrl } from "../../src/server/db/databaseRoles";
import { countRoundTripsOf } from "./roundTrips";

/**
 * The connection sends a transaction's `BEGIN` together with the scope that follows it (#579, ADR
 * 0047 § 4). What must hold whatever is sent together: the scope is there before the first query,
 * ends with the transaction, and never reaches whoever gets the connection next.
 */

const pool = createConnectionPool(getAppDatabaseUrl());
const roundTrips = countRoundTripsOf(pool);

after(() => pool.end());

async function withConnection<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();

  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

async function scopeOf(client: PoolClient): Promise<string> {
  const { rows } = await client.query<{ scope: string | null }>(
    "SELECT current_setting('oso.workspace_id', true) AS scope"
  );

  return rows[0]!.scope ?? "";
}

/** A savepoint is an error outside a transaction. */
const inTransaction = (client: PoolClient) =>
  client.query("SAVEPOINT here").then(
    () => true,
    () => false
  );

describe("a transaction that starts with its scope", () => {
  for (const [name, statement] of Object.entries({ SET_SCOPE, SET_READ_SCOPE })) {
    test(`${name}: one round trip, set before the first query and gone after the transaction`, async () => {
      await withConnection(async (client) => {
        const before = roundTrips();

        await client.query("BEGIN");
        assert.equal(roundTrips(), before, "BEGIN waits for the statement after it");
        await client.query(statement, ["oso.workspace_id", "workspace-a"]);
        assert.equal(roundTrips(), before + 1);
        assert.equal(await scopeOf(client), "workspace-a");
        assert.ok(await inTransaction(client));

        await client.query("COMMIT");
        assert.equal(await scopeOf(client), "");
      });
    });
  }

  test("the value arrives as it is, whatever characters it has", async () => {
    for (const value of ["it's", "back\\slash", "'; COMMIT; --", "$1 $2 $& $$", "żółć"]) {
      await withConnection(async (client) => {
        await client.query("BEGIN");
        await client.query(SET_SCOPE, ["oso.workspace_id", value]);
        assert.equal(await scopeOf(client), value);
        assert.ok(await inTransaction(client));
        await client.query("ROLLBACK");
      });
    }
  });

  test("the scope for reads makes the database refuse a write", async () => {
    await withConnection(async (client) => {
      await client.query("BEGIN");
      await client.query(SET_READ_SCOPE, ["oso.user_id", "somebody"]);
      await assert.rejects(client.query('DELETE FROM "Session" WHERE FALSE'), { code: "25006" });
      await client.query("ROLLBACK");

      // Only that transaction.
      await client.query('DELETE FROM "Session" WHERE FALSE');
    });
  });

  test("when the scope cannot be set, nothing after it runs", async () => {
    await withConnection(async (client) => {
      await client.query("BEGIN");
      await assert.rejects(client.query(SET_SCOPE, ["no_such_setting", "x"]), /no_such_setting/);
      await assert.rejects(client.query('SELECT 1 FROM "User"'), { code: "25P02" });
      await client.query("ROLLBACK");
      assert.equal(await inTransaction(client), false);
    });
  });
});

describe("any other transaction", () => {
  test("starts with its BEGIN, whatever its first statement is", async () => {
    await withConnection(async (client) => {
      await client.query("BEGIN");
      assert.ok(await inTransaction(client));
      await client.query("ROLLBACK");
      assert.equal(await inTransaction(client), false);
    });
  });

  test("a BEGIN that nothing followed never reaches the next user of the connection", async () => {
    const first = await pool.connect();

    await first.query("BEGIN");
    first.release();

    const next = await pool.connect();

    assert.equal(next, first, "the pool hands out the same connection");
    assert.equal(await inTransaction(next), false);
    next.release();
  });
});
