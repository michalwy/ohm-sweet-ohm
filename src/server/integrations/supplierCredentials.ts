import "server-only";

import { workspaceDb } from "@/server/db/prisma";
import {
  type CredentialProvider,
  openCredentials,
  readCredentialKeys,
  sealCredentials,
  type SupplierCredentials
} from "@/server/integrations/credentialEncryption";

/**
 * The one way to a workspace's supplier credentials (#715, ADR 0053): nothing else reads or writes the
 * two columns, so nothing can take an encrypted value for the credential itself.
 */

export type StoredSupplierCredentials = {
  /** As entered; null when none are stored, or when they cannot be read. */
  credentials: SupplierCredentials | null;
  /** Stored, but encrypted with a secret this installation no longer has. They have to be entered again. */
  unreadable: boolean;
};

const columns = { clientId: true, clientSecret: true } as const;

export async function readSupplierCredentials(
  workspaceId: string,
  provider: CredentialProvider
): Promise<StoredSupplierCredentials> {
  const db = workspaceDb(workspaceId);
  const stored =
    provider === "DIGIKEY"
      ? await db.workspaceDigiKeyIntegration.findUnique({ where: { workspaceId }, select: columns })
      : await db.workspaceTmeIntegration.findUnique({ where: { workspaceId }, select: columns });

  if (!stored) {
    return { credentials: null, unreadable: false };
  }

  const credentials = openCredentials(stored, readCredentialKeys(), { workspaceId, provider });

  if (!credentials) {
    console.error(JSON.stringify({ event: "supplier-credentials-unreadable", workspaceId, provider }));
  }

  return { credentials, unreadable: !credentials };
}

export async function saveSupplierCredentials(
  input: { workspaceId: string; provider: CredentialProvider } & SupplierCredentials
): Promise<void> {
  const { workspaceId, provider } = input;
  const sealed = sealCredentials(input, readCredentialKeys(), { workspaceId, provider });
  const db = workspaceDb(workspaceId);
  const change = {
    where: { workspaceId },
    create: { workspaceId, ...sealed },
    update: sealed
  };

  if (provider === "DIGIKEY") {
    await db.workspaceDigiKeyIntegration.upsert(change);
  } else {
    await db.workspaceTmeIntegration.upsert(change);
  }
}
