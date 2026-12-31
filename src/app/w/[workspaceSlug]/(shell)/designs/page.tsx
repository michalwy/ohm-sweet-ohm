import { notFound, redirect } from "next/navigation";

import type { BomDialogCopy } from "@/app/bom-dialog";
import type { FormulaCopy } from "@/app/bom-problems";
import type { DesignDialogCopy } from "@/app/design-dialog";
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

const formulaCopy: FormulaCopy = {
  quantityPerDesignatorInvalid: "Enter a number greater than zero, or a formula such as L + 0.02 or ceil(L / 0.5).",
  formulaSymbolUnknown: "This design has no parameter {symbol} that is a number.",
  formulaNegative: "Less than zero at the default values.",
  formulaDividesByZero: "Divides by zero at the default values.",
  formulaTooLarge: "Too large a number at the default values."
};

const designDialogCopy: DesignDialogCopy = {
  newTitle: "New design",
  editTitle: "Edit {design}",
  create: "Create design",
  save: "Save design",
  close: "Close",
  loadError: "Failed to load the design.",
  name: "Name",
  namePlaceholder: "USB Hub v2",
  description: "Description",
  descriptionPlaceholder: "Optional description",
  catalogNumber: "Output part catalog number",
  catalogNumberPlaceholder: "DESIGN-0001",
  outputPart: "Output part",
  parameters: "Parameters",
  parametersHint:
    "What changes from one build to the next, such as the length of a cable. BOM formulas use the symbols; with an attribute, matchers can choose parts by the value.",
  noParameters: "No parameters. Every unit of this design is the same.",
  addParameter: "Add parameter",
  removeParameter: "Remove parameter",
  newParameter: "new parameter",
  parameterFields: {
    name: "Name",
    symbol: "Symbol",
    attributeId: "Attribute",
    unit: "Unit",
    defaultValue: "Default",
    minValue: "Minimum",
    maxValue: "Maximum",
    allowedValues: "Or a list of values"
  },
  anyValue: "any",
  noAttribute: "None, a number",
  chooseOption: "Choose…",
  everyOption: "every option",
  // Why something was refused
  parameterNameRequired: "Enter a name.",
  parameterSymbolInvalid: "A symbol starts with a letter, then letters, digits or _, at most 20 characters, and is not ceil.",
  parameterSymbolTwice: "Another parameter has this symbol.",
  parameterNotANumber: "Enter a number, for example 1.5.",
  parameterNotAQuantity: "Enter a quantity in {unit}, for example 1.5 {unit}.",
  parameterOptionRequired: "Choose one of the attribute's options.",
  attributeGone: "This attribute is no longer in the workspace.",
  attributeTypeUnfit: "Only a choice, a number or a quantity can be the attribute of a parameter.",
  parameterLimitsInvalid: "Give a range, its minimum not above its maximum, or a list of values, not both.",
  parameterInUse: "The line {designators} in revision {revision} uses it, in its formula or a matcher. Change that line first.",
  parameterHasVariants: "It tells variants apart, such as {parts}, so it cannot be removed.",
  designGone: "This design was deleted while you were editing."
};

const bomDialogCopy: BomDialogCopy = {
  ...specCopy,
  ...formulaCopy,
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
  formulaResult: "= {quantity} at {values}",
  formulaLeavesOut: "= 0 at {values}: not in such a build",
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
  matcherCompareWith: "Compare with",
  fixedValue: "A fixed value",
  parameterValue: "{name} {symbol} ({value} by default)",
  yes: "Yes",
  no: "No",
  matchingParts: "Matching parts",
  noPartsMatch: "No parts match yet.",
  morePartsMatch: "+{count} more not shown",
  nothingToMatch: "Pin a part or choose a category to see what matches.",
  loadingMatches: "Searching…",
  matchesAtDefaults: "At the default values: {values}",
  // Why something was refused
  designatorsRequired: "Enter at least one designator, for example R1.",
  designatorInvalid: "Use letters and a number, separated by commas, for example R1, R5-R10.",
  tooManyDesignators: `A line can have at most ${MAX_DESIGNATORS_PER_LINE.toLocaleString("en")} designators. Split it into several lines.`,
  rangeInvalid: "A range goes from a lower to a higher number of the same letters, for example R5-R10.",
  designatorTwice: "A designator is in this line twice.",
  fractionNeedsDivisible: "The pinned part is not divisible: enter a whole number.",
  categoryGone: "This category is no longer in the workspace.",
  pinnedPartGone: "This part is no longer in the workspace.",
  attributeGone: "This attribute is no longer in the workspace.",
  attributeTwice: "This attribute is already in another matcher of the line.",
  matcherValueRequired: "Enter a value.",
  matcherValueInvalid: "This value cannot be compared with the attribute.",
  matcherUnitInvalid: "This unit does not fit the attribute.",
  matcherChoiceInvalid: "This is not one of the attribute's options.",
  matcherParameterGone: "The design has no such parameter with the values of this attribute any more.",
  revisionGone: "This revision was deleted while you were editing."
};

const copy = {
  bom: bomDialogCopy,
  design: designDialogCopy,
  variant: {
    title: "Add variant",
    hint: "Its part is made now, before the first build, so that another design's BOM line can be pinned to it.",
    create: "Add variant",
    close: "Close"
  },
  ...formulaCopy,
  configureList: "Configure list",
  visibleColumns: "Visible columns",
  newDesign: "New design",
  name: "Name",
  description: "Description",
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
  detailsTab: "Details",
  revisionsTab: "Revisions",
  revisionHint: "The BOM and the shortage analysis are of the revision selected here.",
  buildsTab: "Builds",
  noProductionBuilds: "No builds of this design are in production.",
  shortageTab: "Shortage",
  parameters: "Parameters",
  variantsTab: "Variants",
  addVariant: "Add variant",
  variantValues: "Values",
  variantPart: "Part",
  variantStock: "Stock",
  variantAddedToast: "Variant added: {part}",
  variantExistsToast: "These values have their variant already: {part}",
  linesAtDefaults: "Quantities and matches are those of the default values: {values}",
  revisionNumber: "Revision",
  revisionNotes: "Notes",
  addRevision: "Add revision",
  addRevisionTitle: "New revision notes (optional)",
  notesPlaceholder: "What changed in this revision?",
  addRevisionConfirm: "Add revision",
  noRevisions: "No revisions yet.",
  editRevision: "Edit notes and BOM",
  createBuild: "Create build",
  editBom: "Edit BOM",
  editDesign: "Edit design",
  bomSavedToast: "BOM saved",
  noLineItems: "No lines yet. Edit the BOM to add them.",
  lineItemDesignators: "Designators",
  lineItemQuantity: "Qty",
  lineItemSpec: "Spec",
  lineItemMatches: "Matches",
  lineMatches: "Matching parts",
  showLineMatches: "Show matching parts",
  hideLineMatches: "Hide matching parts",
  lineMatchesOf: "matching parts of {designators}",
  lineMatchesAtDefaults: bomDialogCopy.matchesAtDefaults,
  noLineMatches: "No part in this workspace meets what this line asks for.",
  loadingLineMatches: "Loading parts…",
  lineMatchesError: "Failed to load the matching parts.",
  moreLineMatches: "Show more ({count} left)",
  matchCatalogNumber: "Catalog number",
  matchAvailable: "Available",
  matchManufacturer: "Manufacturer",
  matchDescription: "Description",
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

  const [initialPage, canWrite, canWriteShoppingLists, canReadBuilds, canWriteBuilds] = await Promise.all([
    getDesignsForWorkspace({
      userId: context.user.id,
      workspaceId: context.workspace.id
    }).catch(() => undefined),
    actorHasPermission(context, "designs:write"),
    actorHasPermission(context, "shopping-lists:write"),
    actorHasPermission(context, "builds:read"),
    actorHasPermission(context, "builds:write")
  ]);

  return (
    <DesignsClient
      canCreateBuilds={canReadBuilds && canWriteBuilds}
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
