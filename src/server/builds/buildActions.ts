"use server";

import type { PermissionKey } from "@/server/access-control/permissions";
import { toActionErrorCode } from "@/server/actionErrors";
import { getAuthorizedSessionActor } from "@/server/auth/currentActor";
import { workspaceDb } from "@/server/db/prisma";
import type { ListPage } from "@/server/pagination";
import {
  assembleBuildUnit,
  assembleDesignator,
  cancelBuild,
  closeBuild,
  createBuild,
  deleteBuild,
  getBuildCreateOptions,
  getBuildDetail,
  getBuildsForWorkspace,
  getDesignProductionBuilds,
  getPartBuildAllocations,
  getPartProductionBuilds,
  reassignDesignatorAssignment,
  receiveBuildUnits,
  setBuildAllocations,
  setBuildLineAllocations,
  startBuild,
  type BuildCreateOptions,
  type BuildDetail,
  type BuildSortBy,
  type BuildState,
  type BuildSummary,
  type PartBuildAllocationItem,
  type PartProductionBuildItem
} from "@/server/builds/builds";
import type { GivenParameterValues } from "@/server/designs/designParameters";

export type BuildActionResult<T> =
  | { ok: true; data: T; submittedAt: number }
  | { ok: false; error: string; errorDetails?: Record<string, string>; submittedAt: number };

// --- Queries ---

export async function getBuildsPageForWorkspace(input: {
  workspaceSlug: string;
  cursor?: string | null;
  pageSize?: number | null;
  pinnedId?: string | null;
  sortBy?: BuildSortBy;
  sortDir?: "asc" | "desc";
  searchQuery?: string | null;
  stateFilter?: BuildState | BuildState[] | null;
  createdAtFilter?: string | null;
  designIdFilter?: string | null;
}): Promise<BuildActionResult<ListPage<BuildSummary>>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:read");
    const page = await getBuildsForWorkspace({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      cursor: input.cursor,
      pageSize: input.pageSize,
      pinnedId: input.pinnedId,
      sortBy: input.sortBy,
      sortDir: input.sortDir,
      searchQuery: input.searchQuery,
      stateFilter: input.stateFilter,
      createdAtFilter: input.createdAtFilter,
      designIdFilter: input.designIdFilter
    });
    return success(page);
  } catch (error) {
    return failure(error);
  }
}

export type DesignOption = { id: string; name: string };

export async function searchDesignsForWorkspace(input: {
  workspaceSlug: string;
  searchQuery?: string | null;
}): Promise<BuildActionResult<DesignOption[]>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:read");
    const rows = await workspaceDb(context.workspace.id).design.findMany({
      where: {
        workspaceId: context.workspace.id,
        ...(input.searchQuery
          ? { name: { contains: input.searchQuery, mode: "insensitive" } }
          : {})
      },
      orderBy: { name: "asc" },
      take: input.searchQuery ? 20 : undefined,
      select: { id: true, name: true }
    });
    return success(rows);
  } catch (error) {
    return failure(error);
  }
}

export async function getPartBuildAllocationsForWorkspace(input: {
  workspaceSlug: string;
  partId: string;
}): Promise<BuildActionResult<PartBuildAllocationItem[]>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:read");
    const items = await getPartBuildAllocations({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      partId: input.partId
    });
    return success(items);
  } catch (error) {
    return failure(error);
  }
}

export async function getPartProductionBuildsForWorkspace(input: {
  workspaceSlug: string;
  partId: string;
}): Promise<BuildActionResult<PartProductionBuildItem[]>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:read");
    const items = await getPartProductionBuilds({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      partId: input.partId
    });
    return success(items);
  } catch (error) {
    return failure(error);
  }
}

/** The same for a whole design, whatever values its builds have (#828). */
export async function getDesignProductionBuildsForWorkspace(input: {
  workspaceSlug: string;
  designId: string;
}): Promise<BuildActionResult<PartProductionBuildItem[]>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:read");
    const items = await getDesignProductionBuilds({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      designId: input.designId
    });
    return success(items);
  } catch (error) {
    return failure(error);
  }
}

export async function getBuildDetailAction(input: {
  workspaceSlug: string;
  buildId: string;
}): Promise<BuildActionResult<BuildDetail | null>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:read");
    const detail = await getBuildDetail({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      buildId: input.buildId
    });
    return success(detail);
  } catch (error) {
    return failure(error);
  }
}

export async function getBuildCreateOptionsAction(input: {
  workspaceSlug: string;
}): Promise<BuildActionResult<BuildCreateOptions>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:write");
    const options = await getBuildCreateOptions({
      userId: context.user.id,
      workspaceId: context.workspace.id
    });
    return success(options);
  } catch (error) {
    return failure(error);
  }
}

// --- Mutations ---

export async function createBuildAction(input: {
  workspaceSlug: string;
  designRevisionId: string;
  targetQuantity: number;
  outputLocationId?: string | null;
  /** What it is built with, by symbol (#828); a parameter left out has its default. */
  parameterValues?: GivenParameterValues;
}): Promise<BuildActionResult<{ id: string }>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:write");
    const result = await createBuild({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      designRevisionId: input.designRevisionId,
      targetQuantity: input.targetQuantity,
      outputLocationId: input.outputLocationId,
      parameterValues: input.parameterValues,
      createdByUserId: context.user.id
    });
    if (!result.ok) throw toRefusal(result);
    return success(result.data);
  } catch (error) {
    return failure(error);
  }
}

export async function deleteBuildAction(input: {
  workspaceSlug: string;
  buildId: string;
}): Promise<BuildActionResult<null>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:write");
    const result = await deleteBuild({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      buildId: input.buildId
    });
    if (!result.ok) throw toRefusal(result);
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function setBuildLineAllocationsAction(input: {
  workspaceSlug: string;
  buildLineItemId: string;
  entries: { partId: string; sourceLocationId: string | null; quantity: number }[];
}): Promise<BuildActionResult<null>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:write");
    const result = await setBuildLineAllocations({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      buildLineItemId: input.buildLineItemId,
      entries: input.entries
    });
    if (!result.ok) throw toRefusal(result);
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function setBuildAllocationsAction(input: {
  workspaceSlug: string;
  buildId: string;
  lines: {
    buildLineItemId: string;
    entries: { partId: string; sourceLocationId: string | null; quantity: number }[];
  }[];
}): Promise<BuildActionResult<null>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:write");
    const result = await setBuildAllocations({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      buildId: input.buildId,
      lines: input.lines
    });
    if (!result.ok) throw toRefusal(result);
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function reassignDesignatorAssignmentAction(input: {
  workspaceSlug: string;
  assignmentId: string;
  partId: string;
  sourceLocationId: string | null;
}): Promise<BuildActionResult<null>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:write");
    const result = await reassignDesignatorAssignment({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      assignmentId: input.assignmentId,
      partId: input.partId,
      sourceLocationId: input.sourceLocationId
    });
    if (!result.ok) throw toRefusal(result);
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function startBuildAction(input: {
  workspaceSlug: string;
  buildId: string;
}): Promise<BuildActionResult<null>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:write");
    const result = await startBuild({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      buildId: input.buildId
    });
    if (!result.ok) throw toRefusal(result);
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function assembleDesignatorAction(input: {
  workspaceSlug: string;
  assignmentId: string;
}): Promise<BuildActionResult<{ completed: boolean }>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:write");
    const result = await assembleDesignator({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      assignmentId: input.assignmentId
    });
    if (!result.ok) throw toRefusal(result);
    return success(result.data);
  } catch (error) {
    return failure(error);
  }
}

export async function assembleBuildUnitAction(input: {
  workspaceSlug: string;
  buildId: string;
  unitIndex: number;
}): Promise<BuildActionResult<{ completed: boolean }>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:write");
    const result = await assembleBuildUnit({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      buildId: input.buildId,
      unitIndex: input.unitIndex
    });
    if (!result.ok) throw toRefusal(result);
    return success(result.data);
  } catch (error) {
    return failure(error);
  }
}

export async function receiveBuildUnitsAction(input: {
  workspaceSlug: string;
  buildId: string;
  unitIndexes?: number[];
}): Promise<BuildActionResult<{ received: number[]; completed: boolean }>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:write");
    const result = await receiveBuildUnits({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      buildId: input.buildId,
      unitIndexes: input.unitIndexes
    });
    if (!result.ok) throw toRefusal(result);
    return success(result.data);
  } catch (error) {
    return failure(error);
  }
}

export async function closeBuildAction(input: {
  workspaceSlug: string;
  buildId: string;
}): Promise<BuildActionResult<{ received: number[] }>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:write");
    const result = await closeBuild({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      buildId: input.buildId
    });
    if (!result.ok) throw toRefusal(result);
    return success(result.data);
  } catch (error) {
    return failure(error);
  }
}

export async function cancelBuildAction(input: {
  workspaceSlug: string;
  buildId: string;
}): Promise<BuildActionResult<null>> {
  try {
    const context = await getContext(input.workspaceSlug, "builds:write");
    const result = await cancelBuild({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      buildId: input.buildId
    });
    if (!result.ok) throw toRefusal(result);
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

// --- Helpers ---

async function getContext(workspaceSlug: string, permission: PermissionKey) {
  return getAuthorizedSessionActor(workspaceSlug, permission);
}

function success<T>(data: T): BuildActionResult<T> {
  return { ok: true, data, submittedAt: Date.now() };
}

/** A domain refusal as a thrown error that keeps its `details` (#409). */
function toRefusal(result: { error: string; details?: Record<string, string> }) {
  return Object.assign(new Error(result.error), result.details ? { details: result.details } : {});
}

/**
 * A domain code is passed on, with its `details` when it has them (`stock-reserved-by-build`,
 * #409); anything else is logged and reported as `internal-error` (#379).
 */
function failure(error: unknown): BuildActionResult<never> {
  const code = toActionErrorCode(error, "internal-error");
  const details =
    error instanceof Error && "details" in error && code !== "internal-error"
      ? (error.details as Record<string, string>)
      : undefined;
  return { ok: false, error: code, ...(details ? { errorDetails: details } : {}), submittedAt: Date.now() };
}
