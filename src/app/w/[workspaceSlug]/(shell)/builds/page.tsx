import { notFound, redirect } from "next/navigation";

import { BuildsClient, type BuildsCopy } from "@/app/builds-client";
import { requestFailedText } from "@/app/request-failed-copy";
import { MAX_DESIGNATORS_PER_BUILD, MAX_DESIGNATORS_PER_UNIT } from "@/lib/buildSize";
import { actorHasPermission } from "@/server/access-control/actor";
import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import { getBuildsForWorkspace } from "@/server/builds/builds";

export const dynamic = "force-dynamic";

const copy: BuildsCopy = {
  configureList: "Configure list",
  visibleColumns: "Visible columns",
  newBuild: "New build",
  newBuildTitle: "New build",
  design: "Design",
  revision: "Revision",
  targetQuantity: "Target quantity",
  outputUnitCost: "Cost per unit",
  state: "State",
  allocated: "Allocated",
  progress: "Assembled",
  unitsComplete: "units complete",
  partsAssembled: "parts assembled",
  unitsReceived: "units received into stock",
  unitReceived: "received",
  receiveUnits: "Receive finished units",
  closeBuild: "Close build",
  closeBuildConfirmationBody:
    "Finished units not received yet go into stock, the parts reserved for unfinished units are released, and the build completes. Parts already assembled into an unfinished unit stay used.",
  unitsReceivedToast: "Units received into stock",
  buildHasNoFinishedUnits: "No unit is finished yet. Cancel the build instead.",
  buildTooLarge: `This build is too large. One unit can have at most ${MAX_DESIGNATORS_PER_UNIT.toLocaleString("en")} designators, and all units together ${MAX_DESIGNATORS_PER_BUILD.toLocaleString("en")}. Make several smaller builds.`,
  noUnitsToReceive: "There is no finished unit to receive.",
  nothingToAssemble: "This design revision has no designators, so there is nothing to assemble.",
  formulaQuantityRefused: "A formula in this BOM gives no quantity to build with. Check the formulas and the parameters.",
  sourceLocationRequired: "Choose the location to take the part from.",
  createdAt: "Created",
  close: "Close",
  cancel: "Cancel",
  outputLocation: "Output location",
  outputPart: "Output part",
  selectDesign: "Select a design",
  selectRevision: "Select a revision",
  selectLocation: "Select a location",
  createBuild: "Create build",
  noBuilds: "No builds yet",
  noBuildsBody: "Builds will appear here once created.",
  loadingBuilds: "Loading builds...",
  loadingMoreBuilds: "Loading more builds...",
  loadError: "Failed to load builds.",
  designRequired: "Select a design.",
  revisionRequired: "Select a revision.",
  targetQuantityRequired: "Enter a whole quantity of at least 1.",
  permissionDenied: "You do not have permission to perform this action.",
  requestFailed: requestFailedText,
  invalidInput: "Check the fields and try again.",
  actionFailed: "The server could not complete this. Nothing was changed; try again.",
  createdToast: "Build created",
  allocationsTab: "Allocations",
  loadingDetails: "Loading...",
  noLines: "This build has no BOM lines.",
  noUnits: "This build has no units.",
  designators: "Designators",
  part: "Part",
  sourceLocation: "Source location",
  unassigned: "Unassigned",
  available: "Available",
  quantity: "Qty",
  noAvailableParts: "No matching parts with available stock",
  addPartEntry: "Add part",
  removeEntry: "Remove",
  applyAllocation: "Apply",
  allocatedOfRequired: "Allocated",
  pinnedPartArchived: "BOM pins an archived part",
  assembledOfRequired: "Assembled",
  allocationTotalMismatch: "Allocated quantity must equal the required quantity.",
  invalidAllocationQuantity:
    "Each entry needs a positive quantity that covers whole designators: a multiple of the line's quantity per designator.",
  fractionalQuantityNotAllowed: "This part is not divisible: it cannot take a fractional quantity.",
  concurrentChangeTryAgain:
    "Someone changed the same records at the same moment. Nothing was saved: try again.",
  perDesignator: "{quantity} per designator",
  partDoesNotMatchSpec: "That part does not match this line's spec.",
  changePart: "Change part",
  confirm: "Confirm",
  onHand: "On hand",
  incoming: "Incoming",
  printPickList: "Print pick list",
  printAssemblyList: "Print assembly list",
  start: "Start",
  cancelBuild: "Cancel build",
  deleteBuild: "Delete",
  deleteBuildConfirmationBody: "This cannot be undone.",
  units: "Units",
  unit: "Unit",
  assembleOne: "Assemble",
  assembleUnit: "Assemble whole unit",
  notFullyAllocated: "Every line needs a part and a source location.",
  insufficientAvailableStock: "Not enough available stock to reserve for this build.",
  insufficientLocationStock: "The chosen source location does not hold enough stock.",
  stockReservedByBuild:
    "{location} has only {free} of {part} free; the rest is reserved by {builds}. This build needs {requested} there.",
  allocationWarningHeading: "This allocation may no longer be valid — stock has changed since it was applied.",
  partsArrivedSuggestion: "Parts have arrived — assign a location.",
  assignLocation: "Assign location",
  allocationWarningPart: "{part}: not enough available stock for the {quantity} units allocated.",
  allocationWarningPartLocation: "{part} at {location}: not enough stock at this location for the {quantity} units allocated.",
  outputLocationRequired: "Set an output location before completing the build.",
  chooseLocation: "Choose a location",
  searchLocations: "Search locations",
  noMatchingLocations: "No matching locations",
  expandLocation: "Expand",
  collapseLocation: "Collapse",
  states: {
    ALLOCATING: "Allocating",
    STARTED: "Started",
    IN_PROGRESS: "In progress",
    COMPLETED: "Completed",
    CANCELLED: "Cancelled"
  },
  pinnedFilterLabel: "Showing 1 pinned build",
  clearPinnedFilter: "Show all builds",
  buildCountSummary: "{visible} of {total} builds",
  searchBuilds: "Search builds",
  filterState: "State",
  filterCreatedAt: "Created date",
  filterDesign: "Design",
  chooseDesign: "Choose a design"
};

type BuildsPageProps = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams?: Promise<{ selectedBuildId?: string; pinnedId?: string }>;
};

export default async function BuildsPage({ params, searchParams }: BuildsPageProps) {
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

  const [initialPage, canWrite, canWriteShoppingLists] = await Promise.all([
    getBuildsForWorkspace({
      userId: context.user.id,
      workspaceId: context.workspace.id
    }).catch(() => undefined),
    actorHasPermission(context, "builds:write"),
    actorHasPermission(context, "shopping-lists:write")
  ]);

  return (
    <BuildsClient
      canWrite={canWrite}
      canWriteShoppingLists={canWriteShoppingLists}
      copy={copy}
      initialPage={initialPage}
      workspaceSlug={workspaceSlug}
      initialSelectedBuildId={resolvedSearchParams?.selectedBuildId}
      initialPinnedBuildId={resolvedSearchParams?.pinnedId}
    />
  );
}
