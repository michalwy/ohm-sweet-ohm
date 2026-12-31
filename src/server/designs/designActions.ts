"use server";

import { toActionErrorCode } from "@/server/actionErrors";
import type { PermissionKey } from "@/server/access-control/permissions";
import { getAuthorizedSessionActor } from "@/server/auth/currentActor";
import { getDefaultPartUnitId } from "@/server/units/defaultUnits";
import { workspaceDb } from "@/server/db/prisma";
import type { ParameterAttribute } from "@/lib/designParameterValues";
import { getParameterAttributes, type GivenParameterValues } from "@/server/designs/designParameters";
import { saveDesign, type DesignSaveRefusal, type SaveDesignInput } from "@/server/designs/designSave";
import { createDesignVariant, type DesignVariantSummary } from "@/server/designs/designVariants";
import type { ListPage } from "@/server/pagination";
import { saveRefused, type SaveActionResult } from "@/server/recordSave";
import { ruleDetails } from "@/server/designs/designRuleError";
import {
  addRevisionToDesign,
  createDesign,
  deleteDesign,
  getDesignDetail,
  getDesignsForWorkspace,
  getNextDesignCatalogNumber,
  updateDesign,
  updateDesignRevision,
  type DesignDetail,
  type DesignSortBy,
  type DesignSummary
} from "@/server/designs/designs";

export type DesignActionResult<T> =
  | { ok: true; data: T; submittedAt: number }
  /** `errorDetails`: what a refusal of the parameters' rules is about (#828). */
  | { ok: false; error: string; errorDetails?: Record<string, string>; submittedAt: number };

// --- Queries ---

export async function getDesignsPageForWorkspace(input: {
  workspaceSlug: string;
  cursor?: string | null;
  pageSize?: number | null;
  sortBy?: DesignSortBy;
  sortDir?: "asc" | "desc";
  searchQuery?: string | null;
  createdAtFilter?: string | null;
}): Promise<DesignActionResult<ListPage<DesignSummary>>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:read");
    const page = await getDesignsForWorkspace({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      cursor: input.cursor,
      pageSize: input.pageSize,
      sortBy: input.sortBy,
      sortDir: input.sortDir,
      searchQuery: input.searchQuery,
      createdAtFilter: input.createdAtFilter
    });
    return success(page);
  } catch (error) {
    return failure(error);
  }
}

export async function getDesignDetailAction(input: {
  workspaceSlug: string;
  designId: string;
}): Promise<DesignActionResult<DesignDetail | null>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:read");
    const detail = await getDesignDetail({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      designId: input.designId
    });
    return success(detail);
  } catch (error) {
    return failure(error);
  }
}

export async function getNextDesignCatalogNumberAction(input: {
  workspaceSlug: string;
}): Promise<DesignActionResult<string>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:read");
    const catalogNumber = await getNextDesignCatalogNumber(context.workspace.id);
    return success(catalogNumber);
  } catch (error) {
    return failure(error);
  }
}

/** The attributes that a parameter can be linked to (#829), for the design dialog. */
export async function getParameterAttributesAction(input: {
  workspaceSlug: string;
}): Promise<DesignActionResult<ParameterAttribute[]>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:read");
    return success(await getParameterAttributes({ userId: context.user.id, workspaceId: context.workspace.id }));
  } catch (error) {
    return failure(error);
  }
}

// --- Mutations ---

/** Saves what the design dialog changed on a design and its parameters, or creates one with them (#828). */
export async function saveDesignAction(input: {
  workspaceSlug: string;
  design: SaveDesignInput["design"];
  parameters?: SaveDesignInput["parameters"];
}): Promise<SaveActionResult<{ designId: string }, DesignSaveRefusal["on"]>> {
  try {
    const { user, workspace } = await getContext(input.workspaceSlug, "designs:write");
    const data = await saveDesign(
      { userId: user.id, workspaceId: workspace.id, design: input.design, parameters: input.parameters },
      async () => ({ workspaceName: workspace.name, unitId: await getUnitOfNewPart(workspace.id) })
    );
    return { ok: true, data, submittedAt: Date.now() };
  } catch (error) {
    return saveRefused(error, "database-unavailable");
  }
}

/** Makes the variant of these values before it is built, or answers the one there is (#828). */
export async function createDesignVariantAction(input: {
  workspaceSlug: string;
  designId: string;
  parameterValues: GivenParameterValues;
}): Promise<DesignActionResult<DesignVariantSummary>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:write");
    return success(
      await createDesignVariant({
        userId: context.user.id,
        workspaceId: context.workspace.id,
        designId: input.designId,
        parameterValues: input.parameterValues
      })
    );
  } catch (error) {
    return failure(error);
  }
}

export async function createDesignAction(input: {
  workspaceSlug: string;
  name: string;
  description?: string | null;
  catalogNumber: string;
}): Promise<DesignActionResult<{ id: string }>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:write");
    const unitId = await getUnitOfNewPart(context.workspace.id);
    const result = await createDesign({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      workspaceName: context.workspace.name,
      name: input.name,
      description: input.description,
      catalogNumber: input.catalogNumber,
      unitId
    });
    if (!result.ok) throw new Error(result.error);
    return success({ id: result.id });
  } catch (error) {
    return failure(error);
  }
}

export async function updateDesignAction(input: {
  workspaceSlug: string;
  designId: string;
  name: string;
  description?: string | null;
}): Promise<DesignActionResult<null>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:write");
    const result = await updateDesign({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      designId: input.designId,
      name: input.name,
      description: input.description
    });
    if (!result.ok) throw new Error(result.error);
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function deleteDesignAction(input: {
  workspaceSlug: string;
  designId: string;
}): Promise<DesignActionResult<null>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:write");
    const result = await deleteDesign({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      designId: input.designId
    });
    if (!result.ok) throw new Error(result.error);
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function addRevisionToDesignAction(input: {
  workspaceSlug: string;
  designId: string;
  notes?: string | null;
}): Promise<DesignActionResult<{ id: string }>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:write");
    const result = await addRevisionToDesign({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      designId: input.designId,
      notes: input.notes
    });
    if (!result.ok) throw new Error(result.error);
    return success({ id: result.id });
  } catch (error) {
    return failure(error);
  }
}

export async function updateDesignRevisionAction(input: {
  workspaceSlug: string;
  revisionId: string;
  notes: string | null;
}): Promise<DesignActionResult<null>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:write");
    const result = await updateDesignRevision({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      revisionId: input.revisionId,
      notes: input.notes
    });
    if (!result.ok) throw new Error(result.error);
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

// --- Helpers ---

async function getUnitOfNewPart(workspaceId: string): Promise<string> {
  const unitId = await getDefaultPartUnitId(workspaceDb(workspaceId), workspaceId);
  if (!unitId) throw new Error("no_default_unit");
  return unitId;
}

async function getContext(workspaceSlug: string, permission: PermissionKey) {
  return getAuthorizedSessionActor(workspaceSlug, permission);
}

function success<T>(data: T): DesignActionResult<T> {
  return { ok: true, data, submittedAt: Date.now() };
}

function failure(error: unknown): DesignActionResult<never> {
  return { ok: false, error: toActionErrorCode(error, "database-unavailable"), ...ruleDetails(error), submittedAt: Date.now() };
}
