import { notFound, redirect } from "next/navigation";

import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import { actorHasPermission } from "@/server/access-control/actor";
import { getWorkspaceActiveSupplierProvider } from "@/server/integrations/providerSettings";
import { readSupplierCredentials } from "@/server/integrations/supplierCredentials";
import { DigiKeyIntegrationSettingsClient } from "@/app/digikey-integration-settings-client";
import { requestFailedText } from "@/app/request-failed-copy";

export const dynamic = "force-dynamic";

const copy = {
  parts: "Parts",
  partCategories: "Part categories",
  attributes: "Attributes",
  units: "Units",
  locations: "Locations",
  settingsIntegrations: "Integrations",
  sectionTitle: "Supplier integrations",
  sectionBody:
    "Configure supplier credentials and select one active provider for part search suggestions.",
  providerSectionTitle: "Active provider",
  providerSectionBody: "Only the active provider is used to suggest parts in the Add part dialog.",
  digikey: "DigiKey",
  tme: "TME",
  clientId: "Client ID",
  clientSecret: "Client secret",
  tmeApiToken: "API token (50 chars)",
  tmeApplicationSecret: "Application secret (20 chars)",
  saveChanges: "Save changes",
  setActiveProvider: "Set active provider",
  saved: "Saved",
  noPermission:
    "Only workspace admins can update integration credentials.",
  missingRequiredFields: "Enter all required credentials.",
  invalidProvider: "Choose a valid provider.",
  permissionDenied: "You do not have permission to update integrations.",
  requestFailed: requestFailedText
};

const unreadableCopy = (suppliers: string[]) =>
  `The saved ${suppliers.join(" and ")} credentials can no longer be read. Enter them again.`;

type IntegrationsPageProps = {
  params: Promise<{
    workspaceSlug: string;
  }>;
};

export default async function IntegrationsPage({ params }: IntegrationsPageProps) {
  const { workspaceSlug } = await params;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  let isDatabaseAvailable = true;
  let canManageIntegrations = false;
  let initialDigiKeyClientId = "";
  let hasSavedDigiKeyClientSecret = false;
  let initialTmeClientId = "";
  let hasSavedTmeClientSecret = false;
  let initialActiveProvider = null;
  let unreadableSuppliers: string[] = [];

  try {
    canManageIntegrations = actorHasPermission(context, "admin");

    const [digiKey, tme, activeProvider] = await Promise.all([
      readSupplierCredentials(context.workspace.id, "DIGIKEY"),
      readSupplierCredentials(context.workspace.id, "TME"),
      getWorkspaceActiveSupplierProvider(context.workspace.id)
    ]);

    initialDigiKeyClientId = digiKey.credentials?.clientId ?? "";
    hasSavedDigiKeyClientSecret = Boolean(digiKey.credentials?.clientSecret);
    initialTmeClientId = tme.credentials?.clientId ?? "";
    hasSavedTmeClientSecret = Boolean(tme.credentials?.clientSecret);
    unreadableSuppliers = [digiKey.unreadable ? copy.digikey : "", tme.unreadable ? copy.tme : ""].filter(Boolean);
    initialActiveProvider = activeProvider;
  } catch {
    isDatabaseAvailable = false;
  }

  return (
    <>
      {!isDatabaseAvailable ? (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {copy.requestFailed}
        </p>
      ) : null}

      {unreadableSuppliers.length > 0 ? (
        <p className="mb-4 max-w-3xl rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {unreadableCopy(unreadableSuppliers)}
        </p>
      ) : null}

      <DigiKeyIntegrationSettingsClient
        canManageIntegrations={canManageIntegrations}
        copy={copy}
        hasSavedDigiKeyClientSecret={hasSavedDigiKeyClientSecret}
        hasSavedTmeClientSecret={hasSavedTmeClientSecret}
        initialActiveProvider={initialActiveProvider}
        initialDigiKeyClientId={initialDigiKeyClientId}
        initialTmeClientId={initialTmeClientId}
        isDatabaseAvailable={isDatabaseAvailable}
        workspaceSlug={workspaceSlug}
      />
    </>
  );
}
