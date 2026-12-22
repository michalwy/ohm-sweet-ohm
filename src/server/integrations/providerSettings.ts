import "server-only";

import type { SupplierProvider } from "@/generated/prisma/enums";
import { workspaceDb } from "@/server/db/prisma";
import type { SupplierProviderKey } from "@/server/integrations/types";

export const supplierProviderToKey: Record<SupplierProvider, SupplierProviderKey> = {
  DIGIKEY: "digikey",
  MOUSER: "mouser",
  TME: "tme"
};

const supplierKeyToProvider: Record<SupplierProviderKey, SupplierProvider> = {
  digikey: "DIGIKEY",
  mouser: "MOUSER",
  tme: "TME"
};

export async function getWorkspaceActiveSupplierProvider(
  workspaceId: string
): Promise<SupplierProviderKey | null> {
  const workspace = await workspaceDb(workspaceId).workspace.findUnique({
    where: { id: workspaceId },
    select: { activeSupplierProvider: true }
  });

  if (!workspace?.activeSupplierProvider) {
    return null;
  }

  return supplierProviderToKey[workspace.activeSupplierProvider];
}

export async function setWorkspaceActiveSupplierProvider(input: {
  workspaceId: string;
  provider: SupplierProviderKey;
}) {
  return workspaceDb(input.workspaceId).workspace.update({
    where: { id: input.workspaceId },
    data: {
      activeSupplierProvider: supplierKeyToProvider[input.provider]
    },
    select: {
      id: true,
      activeSupplierProvider: true
    }
  });
}

/**
 * Whether each supplier integration of the workspace is set up (#352), as Settings → Integrations
 * shows it: a yes or no per supplier, true when both its client id and its secret are saved. The
 * credentials themselves are read only to test them for emptiness and never leave this function.
 */
export async function getWorkspaceSupplierIntegrationStatus(workspaceId: string): Promise<{
  activeProvider: SupplierProviderKey | null;
  digikey: boolean;
  tme: boolean;
}> {
  const credentialSelect = { clientId: true, clientSecret: true } as const;
  const [workspace, digikey, tme] = await Promise.all([
    workspaceDb(workspaceId).workspace.findUnique({ where: { id: workspaceId }, select: { activeSupplierProvider: true } }),
    workspaceDb(workspaceId).workspaceDigiKeyIntegration.findUnique({ where: { workspaceId }, select: credentialSelect }),
    workspaceDb(workspaceId).workspaceTmeIntegration.findUnique({ where: { workspaceId }, select: credentialSelect })
  ]);
  const isSet = (row: { clientId: string; clientSecret: string } | null) =>
    Boolean(row?.clientId.trim() && row.clientSecret.trim());

  return {
    activeProvider: workspace?.activeSupplierProvider
      ? supplierProviderToKey[workspace.activeSupplierProvider]
      : null,
    digikey: isSet(digikey),
    tme: isSet(tme)
  };
}
