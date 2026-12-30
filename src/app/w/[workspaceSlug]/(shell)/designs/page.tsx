import { notFound, redirect } from "next/navigation";

import { DesignsClient } from "@/app/designs-client";
import { partLifecycleCopy } from "@/app/part-lifecycle-badge";
import { requestFailedText } from "@/app/request-failed-copy";
import { actorHasPermission } from "@/server/access-control/actor";
import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import { getDesignsForWorkspace } from "@/server/designs/designs";

export const dynamic = "force-dynamic";

const copy = {
  ...partLifecycleCopy,
  configureList: "Configure list",
  visibleColumns: "Visible columns",
  newDesign: "New design",
  newDesignTitle: "New design",
  editDesignTitle: "Edit design",
  name: "Name",
  namePlaceholder: "USB Hub v2",
  description: "Description",
  descriptionPlaceholder: "Optional description",
  catalogNumber: "Output part catalog number",
  catalogNumberPlaceholder: "DESIGN-0001",
  outputPart: "Output part",
  revisions: "Revisions",
  latestRevision: "Latest",
  createdAt: "Created",
  actions: "Actions",
  edit: "Edit",
  delete: "Delete",
  close: "Close",
  cancel: "Cancel",
  cancelDelete: "Cancel",
  confirmDelete: "Delete",
  deleteConfirmationBody: "This will delete the design and its output part. This cannot be undone.",
  createDesign: "Create design",
  saveChanges: "Save changes",
  noDesigns: "No designs yet",
  noDesignsBody: "Designs will appear here once created.",
  loadingDesigns: "Loading designs...",
  loadingMoreDesigns: "Loading more designs...",
  loadError: "Failed to load designs.",
  nameRequired: "Enter a name.",
  catalogNumberRequired: "Enter a catalog number.",
  catalogNumberTaken: "A part with this catalog number already exists.",
  outputPartHasStock: "The output part has stock and cannot be deleted.",
  outputPartHasInventoryHistory: "The output part has inventory history and cannot be deleted.",
  notFound: "Design not found.",
  permissionDenied: "You do not have permission to perform this action.",
  requestFailed: requestFailedText,
  createdToast: "Design created",
  updatedToast: "Design updated",
  deletedToast: "Design deleted",
  invalidInput: "Check the fields and try again.",
  loadingDetails: "Loading...",
  bomTab: "BOM",
  revisionsTab: "Revisions",
  revisionHint: "The BOM and the shortage analysis are of the revision selected here.",
  buildsTab: "Builds",
  noProductionBuilds: "No builds of this design are in production.",
  shortageTab: "Shortage",
  revisionNumber: "Revision",
  revisionNotes: "Notes",
  addRevision: "Add revision",
  addRevisionTitle: "New revision notes (optional)",
  notesPlaceholder: "What changed in this revision?",
  addRevisionConfirm: "Add revision",
  noRevisions: "No revisions yet.",
  editNotes: "Edit notes",
  saveNotes: "Save",
  cancelEdit: "Cancel",
  addLineItem: "Add line item",
  noLineItems: "No line items yet.",
  lineItemDesignators: "Designators",
  lineItemQuantity: "Qty",
  lineItemSpec: "Spec",
  lineItemMatches: "Matches",
  pinnedLabel: "Pinned",
  pinnedPartArchived: "Archived part: matches nothing",
  deleteLineItem: "Delete line item",
  deleteLineItemBody: "This will remove the line item and its attribute matchers.",
  lineItemCreatedToast: "Line item added",
  lineItemUpdatedToast: "Line item updated",
  lineItemDeletedToast: "Line item removed",
  productionBuildsColBuild: "Build",
  productionBuildsColState: "State",
  productionBuildsColQty: "In production",
  buildStates: {
    ALLOCATING: "Allocating",
    STARTED: "Started",
    IN_PROGRESS: "In progress",
    COMPLETED: "Completed",
    CANCELLED: "Cancelled"
  },
  designCountSummary: "{visible} of {total} designs",
  searchDesigns: "Search designs",
  filterCreatedAt: "Created date"
};

type DesignsPageProps = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams?: Promise<{ selectedDesignId?: string }>;
};

export default async function DesignsPage({ params, searchParams }: DesignsPageProps) {
  const { workspaceSlug } = await params;
  const resolvedSearchParams = await searchParams;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  const [initialPage, canWrite, canWriteShoppingLists, canReadBuilds] = await Promise.all([
    getDesignsForWorkspace({
      userId: context.user.id,
      workspaceId: context.workspace.id
    }).catch(() => undefined),
    actorHasPermission(context, "designs:write"),
    actorHasPermission(context, "shopping-lists:write"),
    actorHasPermission(context, "builds:read")
  ]);

  return (
    <DesignsClient
      canReadBuilds={canReadBuilds}
      canWrite={canWrite}
      canWriteShoppingLists={canWriteShoppingLists}
      copy={copy}
      initialPage={initialPage}
      initialSelectedDesignId={resolvedSearchParams?.selectedDesignId}
      workspaceSlug={workspaceSlug}
    />
  );
}
