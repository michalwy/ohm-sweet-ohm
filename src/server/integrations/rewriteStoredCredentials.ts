import { Client } from "pg";

import { type Environment, getMigrationDatabaseUrl } from "@/server/db/databaseRoles";
import { quoteIdentifier } from "@/server/db/provisionDatabaseRoles";
import {
  type CredentialProvider,
  isSealedAsConfigured,
  openCredentials,
  readCredentialKeys,
  sealCredentials,
  type SupplierCredentials
} from "@/server/integrations/credentialEncryption";

/**
 * The part of the migration step that brings the stored supplier credentials to what the settings ask
 * for (#715, ADR 0053): encrypted with the current secret, or as entered when there is none. So the
 * same step turns encryption on, moves to another secret and turns encryption off.
 *
 * It connects as the migration role, like the rest of the step, because it goes through every
 * workspace; the app has no way across them, and needs none for this.
 */

const TABLES: Record<CredentialProvider, string> = {
  DIGIKEY: "WorkspaceDigiKeyIntegration",
  TME: "WorkspaceTmeIntegration"
};

/** A row saved by a running copy at the same moment is looked at again, this many times at most. */
const MAX_PASSES = 3;

export type RewriteResult = {
  /** Whether what is stored should be encrypted now. */
  encrypted: boolean;
  /** Rows that already were as they should be. */
  unchanged: number;
  rewritten: number;
  /** Rows made with a secret that is not configured, left as they are. */
  unreadable: number;
  /** Rows that kept being saved meanwhile. The next run takes them. */
  skipped: number;
};

type Row = SupplierCredentials & { workspaceId: string };

export async function rewriteStoredCredentials(env: Environment = process.env): Promise<RewriteResult> {
  const keys = readCredentialKeys(env);
  const url = new URL(getMigrationDatabaseUrl(env));
  const schema = url.searchParams.get("schema") || "public";
  url.searchParams.delete("schema"); // Prisma's, unknown to the server.

  const client = new Client({ connectionString: url.toString() });
  const result: RewriteResult = { encrypted: keys.current !== null, unchanged: 0, rewritten: 0, unreadable: 0, skipped: 0 };

  await client.connect();

  try {
    for (const provider of Object.keys(TABLES) as CredentialProvider[]) {
      const table = `${quoteIdentifier(schema)}.${quoteIdentifier(TABLES[provider])}`;
      let { rows } = await client.query<Row>(`SELECT "workspaceId", "clientId", "clientSecret" FROM ${table}`);

      for (let pass = 1; rows.length > 0; pass += 1) {
        const changedMeanwhile: string[] = [];

        for (const row of rows) {
          if (isSealedAsConfigured(row, keys)) {
            result.unchanged += 1;
            continue;
          }

          const place = { workspaceId: row.workspaceId, provider };
          const credentials = openCredentials(row, keys, place);

          if (!credentials) {
            result.unreadable += 1;
            continue;
          }

          const sealed = sealCredentials(credentials, keys, place);
          // Only the row that was read: what somebody saves meanwhile is newer and stays. `updatedAt`
          // stays too, because nobody changed the credentials.
          const { rowCount } = await client.query(
            `UPDATE ${table} SET "clientId" = $1, "clientSecret" = $2
             WHERE "workspaceId" = $3 AND "clientId" = $4 AND "clientSecret" = $5`,
            [sealed.clientId, sealed.clientSecret, row.workspaceId, row.clientId, row.clientSecret]
          );

          if (rowCount) {
            result.rewritten += 1;
          } else {
            changedMeanwhile.push(row.workspaceId);
          }
        }

        if (pass === MAX_PASSES) {
          result.skipped += changedMeanwhile.length;
          break;
        }

        ({ rows } = await client.query<Row>(
          `SELECT "workspaceId", "clientId", "clientSecret" FROM ${table} WHERE "workspaceId" = ANY($1)`,
          [changedMeanwhile]
        ));
      }
    }
  } finally {
    await client.end();
  }

  return result;
}
