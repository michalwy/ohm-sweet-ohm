"use server";

import { toActionErrorCode } from "@/server/actionErrors";
import { actorHasPermission } from "@/server/access-control/actor";
import type { PermissionKey } from "@/server/access-control/permissions";
import { getAuthorizedSessionActor } from "@/server/auth/currentActor";
import {
  createBomLineItem,
  deleteBomLineItem,
  getBomCategoryAttributes,
  getBomDialogData,
  getBomLineItems,
  previewLineItemMatches,
  updateBomLineItem,
  type BomDialogData,
  type BomLineItemInput,
  type BomLineItemSummary,
  type BomMatcherInput
} from "@/server/designs/bomLineItems";
import { saveBom, type BomSaveRefusal, type SaveBomInput } from "@/server/designs/bomSave";
import type { GivenParameterValues } from "@/server/designs/designParameters";
import { ruleDetails } from "@/server/designs/designRuleError";
import { getLineMatches, type LineMatches } from "@/server/designs/lineMatches";
import { analyzeShortage, type ShortageAnalysis } from "@/server/designs/shortageAnalysis";
import type { AttributeListItem } from "@/server/parts/attributeMutations";
import type { MatchingPart } from "@/server/designs/matching";
import { saveRefused, type SaveActionResult } from "@/server/recordSave";

export type BomActionResult<T> =
  | { ok: true; data: T; submittedAt: number }
  /** `errorDetails`: which parameter or line a refused analysis is about (#828). */
  | { ok: false; error: string; errorDetails?: Record<string, string>; submittedAt: number };

// --- Queries ---

export async function getBomLineItemsAction(input: {
  workspaceSlug: string;
  revisionId: string;
}): Promise<BomActionResult<BomLineItemSummary[]>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:read");
    const items = await getBomLineItems({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      revisionId: input.revisionId
    });
    return success(items);
  } catch (error) {
    return failure(error);
  }
}

export async function getBomDialogDataAction(input: {
  workspaceSlug: string;
}): Promise<BomActionResult<BomDialogData>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:read");
    const data = await getBomDialogData({
      userId: context.user.id,
      workspaceId: context.workspace.id
    });
    return success(data);
  } catch (error) {
    return failure(error);
  }
}

export async function getBomCategoryAttributesAction(input: {
  workspaceSlug: string;
  categoryId: string;
}): Promise<BomActionResult<AttributeListItem[]>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:read");
    const attributes = await getBomCategoryAttributes({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      categoryId: input.categoryId
    });
    return success(attributes);
  } catch (error) {
    return failure(error);
  }
}

export async function previewLineItemMatchesAction(input: {
  workspaceSlug: string;
  categoryId?: string | null;
  pinnedPartId?: string | null;
  matchers: BomMatcherInput[];
  quantityPerDesignator?: string | null;
  /** Whose design's parameters a formula uses (#826). */
  revisionId?: string;
}): Promise<BomActionResult<{ count: number; parts: MatchingPart[] }>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:read");
    const result = await previewLineItemMatches({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      input: {
        categoryId: input.categoryId,
        pinnedPartId: input.pinnedPartId,
        matchers: input.matchers,
        quantityPerDesignator: input.quantityPerDesignator ?? null,
        revisionId: input.revisionId
      }
    });
    if (!result.ok) throw new Error(result.error);
    return success(result.data);
  } catch (error) {
    return failure(error);
  }
}

/** The parts that match a line as it is saved, read when somebody opens the line in the BOM tab (#873). */
export async function getLineMatchesAction(input: {
  workspaceSlug: string;
  lineItemId: string;
  /** How many of them. */
  limit: number;
  /** The column of the parts list they are in the order of; left out, those in stock come first (#886). */
  sort?: { columnId: string; desc: boolean } | null;
}): Promise<BomActionResult<LineMatches>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:read");
    const matches = await getLineMatches({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      lineItemId: input.lineItemId,
      limit: input.limit,
      sort: input.sort,
      can: (permission) => actorHasPermission(context, permission)
    });
    return success(matches);
  } catch (error) {
    return failure(error);
  }
}

export async function analyzeShortageAction(input: {
  workspaceSlug: string;
  revisionId: string;
  targetQuantity: number;
  /** The existing build the analysis is for (#420); its own holdings stay available to it. */
  buildId?: string;
  /** What the design is built with, by symbol (#828); left out, a parameter has its default, or the build's value. */
  parameterValues?: GivenParameterValues;
}): Promise<BomActionResult<ShortageAnalysis>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:read");
    const analysis = await analyzeShortage({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      revisionId: input.revisionId,
      targetQuantity: input.targetQuantity,
      buildId: input.buildId,
      parameterValues: input.parameterValues,
      canReadBuilds: actorHasPermission(context, "builds:read")
    });
    return success(analysis);
  } catch (error) {
    return failure(error);
  }
}

// --- Mutations ---

/** Saves what the app's BOM dialog changed on a revision, all of it or nothing (#809). */
export async function saveBomAction(input: {
  workspaceSlug: string;
  revision: SaveBomInput["revision"];
  lines?: SaveBomInput["lines"];
}): Promise<SaveActionResult<{ revisionId: string }, BomSaveRefusal["on"]>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:write");
    const data = await saveBom({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      revision: input.revision,
      lines: input.lines
    });
    return { ok: true, data, submittedAt: Date.now() };
  } catch (error) {
    return saveRefused(error, "database-unavailable");
  }
}

export async function createBomLineItemAction(input: {
  workspaceSlug: string;
  revisionId: string;
  lineItem: BomLineItemInput;
}): Promise<BomActionResult<{ id: string }>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:write");
    const result = await createBomLineItem({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      revisionId: input.revisionId,
      input: input.lineItem
    });
    if (!result.ok) throw new Error(result.error);
    return success(result.data);
  } catch (error) {
    return failure(error);
  }
}

export async function updateBomLineItemAction(input: {
  workspaceSlug: string;
  lineItemId: string;
  lineItem: BomLineItemInput;
}): Promise<BomActionResult<null>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:write");
    const result = await updateBomLineItem({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      lineItemId: input.lineItemId,
      input: input.lineItem
    });
    if (!result.ok) throw new Error(result.error);
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

export async function deleteBomLineItemAction(input: {
  workspaceSlug: string;
  lineItemId: string;
}): Promise<BomActionResult<null>> {
  try {
    const context = await getContext(input.workspaceSlug, "designs:write");
    const result = await deleteBomLineItem({
      userId: context.user.id,
      workspaceId: context.workspace.id,
      lineItemId: input.lineItemId
    });
    if (!result.ok) throw new Error(result.error);
    return success(null);
  } catch (error) {
    return failure(error);
  }
}

// --- Helpers ---

async function getContext(workspaceSlug: string, permission: PermissionKey) {
  return getAuthorizedSessionActor(workspaceSlug, permission);
}

function success<T>(data: T): BomActionResult<T> {
  return { ok: true, data, submittedAt: Date.now() };
}

function failure(error: unknown): BomActionResult<never> {
  return { ok: false, error: toActionErrorCode(error, "database-unavailable"), ...ruleDetails(error), submittedAt: Date.now() };
}
