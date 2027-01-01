import { notFound, redirect } from "next/navigation";

import { OrganizationsClient } from "@/app/organizations-client";
import { requestFailedText } from "@/app/request-failed-copy";
import { actorHasPermission } from "@/server/access-control/actor";
import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import { getOrganizationsForWorkspace } from "@/server/organizations/organizations";

export const dynamic = "force-dynamic";

const copy = {
  addOrganization: "Add organization",
  newOrganizationTitle: "New organization",
  editOrganizationTitle: "Edit organization",
  name: "Name",
  namePlaceholder: "Acme Electronics",
  roles: "Roles",
  roleManufacturer: "Manufacturer",
  roleSupplier: "Supplier",
  createdAt: "Created",
  actions: "Actions",
  edit: "Edit",
  delete: "Delete",
  close: "Close",
  cancel: "Cancel",
  cancelDelete: "Cancel",
  confirmDelete: "Delete",
  deleteConfirmationBody: "This cannot be undone.",
  deleteOrganization: "Delete organization",
  createOrganization: "Create organization",
  saveChanges: "Save changes",
  noOrganizations: "No organizations yet. Add one to start.",
  loadError: "Failed to load organizations.",
  loadingOrganizations: "Loading organizations...",
  loadingMore: "Loading more...",
  nameRequired: "Enter a name.",
  roleRequired: "Select at least one role.",
  nameTaken: "An organization with this name already exists.",
  referencedByParts:
    "This organization is used as a manufacturer on one or more parts and cannot be deleted.",
  referencedByPurchaseOrders:
    "This organization is used as a supplier on one or more purchase orders and cannot be deleted.",
  referencedByEquipment:
    "This organization is the manufacturer or the supplier of workshop equipment and cannot be deleted.",
  notFound: "Organization not found.",
  permissionDenied: "You do not have permission to perform this action.",
  requestFailed: requestFailedText,
  createdToast: "Organization created",
  updatedToast: "Organization updated",
  deletedToast: "Organization deleted",
  invalidInput: "Check the fields and try again.",
  configureList: "Configure list",
  visibleColumns: "Columns",
  listCountSummary: "{visible} of {total} organizations",
  searchOrganizations: "Search organizations",
  filterRole: "Role",
  currency: "Default currency",
  chooseCurrency: "Workspace default ({value})",
  defaultPriceEntryMode: "Default price entry mode",
  priceEntryModeNet: "Net",
  priceEntryModeGross: "Gross",
  priceEntryModeNone: "Workspace default ({value})",
  defaultTaxRate: "Default tax rate (%)",
  defaultTaxRatePlaceholder: "Workspace default ({value})",
  defaultPlatform: "Default platform",
  defaultPlatformPlaceholder: "e.g. Allegro; empty when bought directly",
  workspaceHasNoTaxRate: "none",
  defaultsHelp: "For new purchase orders. The workspace's defaults are under Settings → Ordering."
};

type OrganizationsPageProps = {
  params: Promise<{ workspaceSlug: string }>;
};

export default async function OrganizationsPage({ params }: OrganizationsPageProps) {
  const { workspaceSlug } = await params;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  const [initialPage, canWrite] = await Promise.all([
    getOrganizationsForWorkspace({
      userId: context.user.id,
      workspaceId: context.workspace.id
    }).catch(() => undefined),
    actorHasPermission(context, "organizations:write")
  ]);

  return (
    <OrganizationsClient
      canWrite={canWrite}
      copy={copy}
      initialPage={initialPage}
      workspaceDefaults={{
        currency: context.workspace.primaryCurrency,
        priceEntryMode: context.workspace.defaultPriceEntryMode === "gross" ? copy.priceEntryModeGross : copy.priceEntryModeNet,
        taxRate: context.workspace.defaultTaxRate?.toString() ?? copy.workspaceHasNoTaxRate
      }}
      workspaceSlug={workspaceSlug}
    />
  );
}
