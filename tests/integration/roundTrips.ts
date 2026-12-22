import type { Pool, PoolClient } from "pg";

/**
 * Counts the round trips a pool's connections make once they are open (#579): the database ends its
 * answer to every message, or group of messages sent at once, with one `ReadyForQuery`.
 */
export function countRoundTripsOf(pool: Pool): () => number {
  let count = 0;

  pool.on("connect", (client: PoolClient) => {
    const { connection } = client as unknown as { connection: NodeJS.EventEmitter };

    connection.on("readyForQuery", () => {
      count += 1;
    });
  });

  return () => count;
}

/** Waits until every connection is back in the pool: a read's answer comes before its `COMMIT` ends. */
export async function settled(pool: Pool): Promise<void> {
  while (pool.idleCount < pool.totalCount || pool.waitingCount > 0) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}
