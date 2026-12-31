import { notFound, redirect } from "next/navigation";

import { AttributesClient } from "@/app/attributes-client";
import { requestFailedText } from "@/app/request-failed-copy";
import { workspacePages } from "@/app/workspace-pages";
import { actorHasPermission, requireActorPermission } from "@/server/access-control/actor";
import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import { getWorkspaceAttributePage, type AttributeListItem } from "@/server/parts/attributeMutations";
import type { ListPage } from "@/server/pagination";

export const dynamic = "force-dynamic";

const copy = {
  title: workspacePages.attributes.title,
  parts: "Parts",
  partCategories: "Part categories",
  units: "Units",
  locations: "Locations",
  settingsIntegrations: "Integrations",
  addAttribute: "Add attribute",
  actions: "Actions",
  edit: "Edit",
  delete: "Delete",
  close: "Close",
  cancelDelete: "Cancel",
  confirmDelete: "Delete",
  deleteConfirmationBody: "This cannot be undone.",
  createAttribute: "Create attribute",
  saveChanges: "Save changes",
  addOption: "Add option",
  deleteOption: "Delete",
  newAttributeTitle: "Add attribute",
  editAttributeTitle: "Edit attribute",
  name: "Name",
  description: "Description",
  type: "Type",
  baseUnit: "Base unit",
  displayUnit: "Display unit (optional)",
  displayUnitHint:
    "Values are always shown in this unit, e.g. V/µs for the base unit V/s. Empty: the prefix is chosen for each value (10 kΩ, 47 nF).",
  invalidDisplayUnit: "Values of this base unit cannot be written in this unit.",
  allowsSeveralOptions: "A part can have several options",
  allowsSeveralOptionsHint:
    "E.g. a display that speaks both I2C and SPI. A filter or a BOM line that names one option finds every part that has it.",
  severalOptionsInUse:
    "Parts with several options of this attribute: {parts}. Leave each of them at most one option first.",
  options: "Options",
  noOptions: "No options",
  noAttributes: "No attributes yet",
  loadingAttributes: "Loading attributes...",
  loadingMoreAttributes: "Loading more attributes...",
  text: "Text",
  number: "Number",
  quantity: "Quantity",
  boolean: "Boolean",
  choice: "Choice",
  optionLabel: "Option label",
  sortOrder: "Sort order",
  createdToast: "Attribute created",
  updatedToast: "Attribute updated",
  deletedToast: "Attribute deleted",
  invalidInput: "Check the attribute fields and try again.",
  inUse:
    "It is in use: a part, a category, the workspace, a BOM line or a design's parameter has it. It cannot be deleted, and its type and base unit cannot change.",
  requestFailed: requestFailedText,
  configureList: "Configure list",
  visibleColumns: "Visible columns",
  listCountSummary: "{visible} of {total}"
};

type AttributesPageProps = {
  params: Promise<{
    workspaceSlug: string;
  }>;
};

export default async function AttributesPage({ params }: AttributesPageProps) {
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
  let attributePage: ListPage<AttributeListItem> = {
    items: [],
    nextCursor: null,
    totalCount: 0,
    filteredCount: 0
  };

  try {
    requireActorPermission(context, "attributes:read");
    attributePage = await getWorkspaceAttributePage({ workspaceId: context.workspace.id });
  } catch {
    isDatabaseAvailable = false;
  }

  const canWriteAttributes = isDatabaseAvailable
    ? actorHasPermission(context, "attributes:write")
    : false;

  return (
    <>
      {!isDatabaseAvailable ? (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {copy.requestFailed}
        </p>
      ) : null}

      <AttributesClient
        canWriteAttributes={canWriteAttributes}
        copy={copy}
        isDatabaseAvailable={isDatabaseAvailable}
        initialPage={attributePage}
        workspaceSlug={workspaceSlug}
      />
    </>
  );
}
