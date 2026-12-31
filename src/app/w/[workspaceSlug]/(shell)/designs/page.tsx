import { notFound, redirect } from "next/navigation";

import type { BomDialogCopy } from "@/app/bom-dialog";
import { DesignsClient } from "@/app/designs-client";
import { partLifecycleCopy } from "@/app/part-lifecycle-badge";
import { requestFailedText } from "@/app/request-failed-copy";
import { MAX_DESIGNATORS_PER_LINE } from "@/lib/designators";
import { actorHasPermission } from "@/server/access-control/actor";
import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import { getDesignsForWorkspace } from "@/server/designs/designs";

export const dynamic = "force-dynamic";

const specCopy = {
  ...partLifecycleCopy,
  pinnedLabel: "Pinned",
  pinnedPartArchived: "Archived part: matches nothing"
};

const bomDialogCopy: BomDialogCopy = {
  ...specCopy,
  title: "Edit BOM: {design} v{revision}",
  save: "Save BOM",
  close: "Close",
  loadError: "Failed to load the BOM.",
  revisionNotes: "Revision notes",
  revisionNotesPlaceholder: "What changed in this revision?",
  // Lines
  lines: "Lines",
  noLinesToEdit: "No lines yet.",
  addLine: "Add line",
  removeLine: "Remove line",
  newLine: "new line",
  designators: "Designators",
  designatorsPlaceholder: "R1, R3, R5-R10",
  quantityPerDesignator: "Qty per designator",
  quantity: "Quantity",
  matchedBy: "Matched by",
  matches: "Matches",
  lineNotes: "Notes",
  // What a line is matched by
  category: "Category (optional)",
  noCategory: "Any category",
  searchCategories: "Search categories…",
  noMatchingCategories: "No matching categories",
  expandCategory: "Expand",
  collapseCategory: "Collapse",
  pinnedPart: "Pinned part (optional)",
  pinnedPartPlaceholder: "Search a part to pin…",
  pinnedPartHint: "The line takes this part only. Attribute matchers do not count while a part is pinned.",
  clearPinnedPart: "Clear",
  loadingParts: "Searching…",
  noMatchingParts: "No matching parts",
  matchers: "Attribute matchers",
  matchersNeedCategory: "Pin a part, or choose a category to add attribute matchers.",
  addMatcher: "Add matcher",
  removeMatcher: "Remove matcher",
  matcherAttribute: "Attribute",
  matcherOperator: "Comparison",
  matcherValue: "Value",
  chooseAttribute: "Attribute…",
  yes: "Yes",
  no: "No",
  matchingParts: "Matching parts",
  noPartsMatch: "No parts match yet.",
  morePartsMatch: "+{count} more not shown",
  nothingToMatch: "Pin a part or choose a category to see what matches.",
  loadingMatches: "Searching…",
  // Why something was refused
  designatorsRequired: "Enter at least one designator, for example R1.",
  designatorInvalid: "Use letters and a number, separated by commas, for example R1, R5-R10.",
  tooManyDesignators: `A line can have at most ${MAX_DESIGNATORS_PER_LINE.toLocaleString("en")} designators. Split it into several lines.`,
  rangeInvalid: "A range goes from a lower to a higher number of the same letters, for example R5-R10.",
  designatorTwice: "A designator is in this line twice.",
  quantityPerDesignatorInvalid: "Enter a number greater than zero, or a formula such as L + 0.02 or ceil(L / 0.5).",
  formulaSymbolUnknown: "The formula uses a parameter that this design does not have.",
  fractionNeedsDivisible: "The pinned part is not divisible: enter a whole number.",
  categoryGone: "This category is no longer in the workspace.",
  pinnedPartGone: "This part is no longer in the workspace.",
  attributeGone: "This attribute is no longer in the workspace.",
  attributeTwice: "This attribute is already in another matcher of the line.",
  matcherValueRequired: "Enter a value.",
  matcherValueInvalid: "This value cannot be compared with the attribute.",
  matcherUnitInvalid: "This unit does not fit the attribute.",
  matcherChoiceInvalid: "This is not one of the attribute's options.",
  revisionGone: "This revision was deleted while you were editing."
};

const copy = {
  bom: bomDialogCopy,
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
  editRevision: "Edit notes and BOM",
  editBom: "Edit BOM",
  editDesign: "Edit design",
  bomSavedToast: "BOM saved",
  noLineItems: "No lines yet. Edit the BOM to add them.",
  lineItemDesignators: "Designators",
  lineItemQuantity: "Qty",
  lineItemSpec: "Spec",
  lineItemMatches: "Matches",
  ...specCopy,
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
