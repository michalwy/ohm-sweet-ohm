"use server";

import { z } from "zod";

import {
  EQUIPMENT_OPTIONAL_FIELDS,
  EQUIPMENT_PURCHASE_SORT_FIELDS,
  EQUIPMENT_SORT_FIELDS,
  type EquipmentOptionalField,
  type EquipmentSortField,
  type EquipmentState
} from "@/lib/equipment";
import { actorHasPermission } from "@/server/access-control/actor";
import { toActionErrorCode } from "@/server/actionErrors";
import { parseOperationInput } from "@/server/api/operations";
import { getAuthorizedSessionActor } from "@/server/auth/currentActor";
import {
  changeEquipmentState,
  countWarrantiesEndingSoon,
  createEquipment,
  deleteEquipment,
  getEquipmentAtLocation,
  getEquipmentNames,
  getEquipmentToAddTo,
  getEquipmentWithHistory,
  listEquipment,
  updateEquipment,
  type EquipmentFields,
  type EquipmentRecord
} from "@/server/equipment/equipment";
import { detailVisibleTo, visibleTo } from "@/server/equipment/equipmentApi";
import {
  deleteEquipmentFile,
  listEquipmentFiles,
  updateEquipmentFile,
  type EquipmentFile
} from "@/server/equipment/equipmentFiles";
import {
  changeEquipmentStateOperation,
  createEquipmentOperation,
  deleteEquipmentFileOperation,
  deleteEquipmentOperation,
  getEquipmentOperation,
  listEquipmentFilesOperation,
  listEquipmentOperation,
  updateEquipmentFileOperation,
  updateEquipmentOperation
} from "@/server/equipment/equipmentOperations";
import type { ListPage } from "@/server/pagination";

/** The Equipment page's calls (#894). What a person may not read of a purchase is taken out as for the API. */

type EquipmentActionResult<T> = { ok: true; data: T } | { ok: false; error: string };
export type EquipmentDetail = Awaited<ReturnType<typeof getEquipmentWithHistory>>;

/** What only the page can narrow and sort the list by: an agent does well without it (ADR 0030). */
const pageInput = {
  input: listEquipmentOperation.input.extend({
    sortBy: z.enum(EQUIPMENT_SORT_FIELDS).nullish(),
    warrantyEndsSoonAsOf: z.string().nullish(),
    without: z.array(z.enum(EQUIPMENT_OPTIONAL_FIELDS)).optional()
  })
};

export async function getEquipmentPageAction(input: {
  workspaceSlug: string;
  cursor?: string | null;
  sortBy?: EquipmentSortField | null;
  sortDir?: "asc" | "desc";
  searchQuery?: string | null;
  states?: EquipmentState[];
  category?: string | null;
  locationId?: string | null;
  includeSublocations?: boolean;
  /** Today, the person's own day, to show only what has a warranty ending soon. */
  warrantyEndsSoonAsOf?: string | null;
  without?: EquipmentOptionalField[];
}): Promise<EquipmentActionResult<ListPage<EquipmentRecord>>> {
  return answer(async () => {
    const { workspaceSlug, data } = parse(pageInput, input);
    const actor = await getAuthorizedSessionActor(workspaceSlug, listEquipmentOperation.permission);
    // The order would tell what is hidden. A right may be gone while the browser still remembers the sorting.
    const isHiddenSort =
      EQUIPMENT_PURCHASE_SORT_FIELDS.some((field) => field === data.sortBy) &&
      !actorHasPermission(actor, "purchase-orders:read");
    const page = await listEquipment({
      workspaceId: actor.workspace.id,
      ...data,
      ...(isHiddenSort && { sortBy: null, sortDir: "asc" as const })
    });
    return { ...page, items: page.items.map((item) => visibleTo(actor, item)) };
  });
}

export async function getEquipmentDetailAction(input: {
  workspaceSlug: string;
  id: string;
}): Promise<EquipmentActionResult<EquipmentDetail>> {
  return answer(async () => {
    const { workspaceSlug, data } = parse(getEquipmentOperation, input);
    const actor = await getAuthorizedSessionActor(workspaceSlug, getEquipmentOperation.permission);
    return detailVisibleTo(actor, await getEquipmentWithHistory({ workspaceId: actor.workspace.id, ...data }));
  });
}

/** What is kept in a location, for the location's own preview. */
export async function getEquipmentAtLocationAction(input: {
  workspaceSlug: string;
  locationId: string;
  includeSublocations?: boolean;
}): Promise<EquipmentActionResult<EquipmentRecord[]>> {
  return answer(async () => {
    const schema = z.object({ locationId: z.string().min(1), includeSublocations: z.boolean().optional() });
    const { workspaceSlug, data } = parse({ input: schema }, input);
    const actor = await getAuthorizedSessionActor(workspaceSlug, listEquipmentOperation.permission);
    const records = await getEquipmentAtLocation({ workspaceId: actor.workspace.id, ...data });
    return records.map((record) => visibleTo(actor, record));
  });
}

/** The number in the menu: warranties that end soon, counted from the person's own day. */
export async function countWarrantiesEndingSoonAction(input: {
  workspaceSlug: string;
  today: string;
}): Promise<EquipmentActionResult<number>> {
  return answer(async () => {
    const { workspaceSlug, data } = parse({ input: z.object({ today: z.string() }) }, input);
    const actor = await getAuthorizedSessionActor(workspaceSlug, listEquipmentOperation.permission);
    return countWarrantiesEndingSoon({ workspaceId: actor.workspace.id, ...data });
  });
}

/** What the filter and the form suggest. The manufacturers are for those who can fill the form in. */
export async function getEquipmentNamesAction(input: {
  workspaceSlug: string;
}): Promise<EquipmentActionResult<{ categories: string[]; manufacturers: string[] }>> {
  return answer(async () => {
    const actor = await getAuthorizedSessionActor(input.workspaceSlug, listEquipmentOperation.permission);
    const names = await getEquipmentNames(actor.workspace.id);
    return actorHasPermission(actor, "equipment:write") ? names : { ...names, manufacturers: [] };
  });
}

/** The records that an order can buy more of, and a delivery be added to, by name (#895). */
export async function getEquipmentToAddToAction(input: {
  workspaceSlug: string;
}): Promise<EquipmentActionResult<Awaited<ReturnType<typeof getEquipmentToAddTo>>>> {
  return answer(async () => {
    const actor = await getAuthorizedSessionActor(input.workspaceSlug, listEquipmentOperation.permission);
    return getEquipmentToAddTo(actor.workspace.id);
  });
}

export async function addEquipmentAction(
  input: EquipmentFields & { workspaceSlug: string; name: string }
): Promise<EquipmentActionResult<{ id: string }>> {
  return answer(async () => {
    const { workspaceSlug, data } = parse(createEquipmentOperation, input);
    const actor = await getAuthorizedSessionActor(workspaceSlug, createEquipmentOperation.permission);
    return createEquipment({ workspaceId: actor.workspace.id, userId: actor.user.id, ...data });
  });
}

export async function saveEquipmentAction(
  input: EquipmentFields & { workspaceSlug: string; id: string; name?: string; changeNote?: string | null }
): Promise<EquipmentActionResult<{ id: string }>> {
  return answer(async () => {
    const { workspaceSlug, data } = parse(updateEquipmentOperation, input);
    const actor = await getAuthorizedSessionActor(workspaceSlug, updateEquipmentOperation.permission);
    await updateEquipment({ workspaceId: actor.workspace.id, userId: actor.user.id, ...data });
    return { id: data.id };
  });
}

export async function changeEquipmentStateAction(input: {
  workspaceSlug: string;
  id: string;
  state: Exclude<EquipmentState, "RETURNED">;
  lentTo?: string | null;
  lentUntil?: string | null;
  happenedOn?: string | null;
  changeNote?: string | null;
}): Promise<EquipmentActionResult<{ id: string }>> {
  return answer(async () => {
    const { workspaceSlug, data } = parse(changeEquipmentStateOperation, input);
    const actor = await getAuthorizedSessionActor(workspaceSlug, changeEquipmentStateOperation.permission);
    await changeEquipmentState({ workspaceId: actor.workspace.id, userId: actor.user.id, ...data });
    return { id: data.id };
  });
}

export async function deleteEquipmentAction(input: {
  workspaceSlug: string;
  id: string;
}): Promise<EquipmentActionResult<{ id: string }>> {
  return answer(async () => {
    const { workspaceSlug, data } = parse(deleteEquipmentOperation, input);
    const actor = await getAuthorizedSessionActor(workspaceSlug, deleteEquipmentOperation.permission);
    await deleteEquipment({ workspaceId: actor.workspace.id, id: data.id });
    return { id: data.id };
  });
}

// --- Files (#897); adding and opening one is `equipmentFileRoutes.ts` ---

export async function getEquipmentFilesAction(input: {
  workspaceSlug: string;
  id: string;
  cursor?: string | null;
}): Promise<EquipmentActionResult<ListPage<EquipmentFile>>> {
  return answer(async () => {
    const { workspaceSlug, data } = parse(listEquipmentFilesOperation, input);
    const actor = await getAuthorizedSessionActor(workspaceSlug, listEquipmentFilesOperation.permission);
    const { id: equipmentId, ...page } = data;
    return listEquipmentFiles({ workspaceId: actor.workspace.id, equipmentId, ...page });
  });
}

/** Renames a file, or makes a picture the main one. */
export async function saveEquipmentFileAction(input: {
  workspaceSlug: string;
  id: string;
  fileId: string;
  name?: string;
  isMainPicture?: true;
}): Promise<EquipmentActionResult<{ id: string }>> {
  return answer(async () => {
    const { workspaceSlug, data } = parse(updateEquipmentFileOperation, input);
    const actor = await getAuthorizedSessionActor(workspaceSlug, updateEquipmentFileOperation.permission);
    const { id: equipmentId, ...change } = data;
    await updateEquipmentFile({ workspaceId: actor.workspace.id, equipmentId, ...change });
    return { id: data.fileId };
  });
}

export async function deleteEquipmentFileAction(input: {
  workspaceSlug: string;
  id: string;
  fileId: string;
}): Promise<EquipmentActionResult<{ id: string }>> {
  return answer(async () => {
    const { workspaceSlug, data } = parse(deleteEquipmentFileOperation, input);
    const actor = await getAuthorizedSessionActor(workspaceSlug, deleteEquipmentFileOperation.permission);
    await deleteEquipmentFile({ actor, equipmentId: data.id, fileId: data.fileId });
    return { id: data.fileId };
  });
}

// --- Helpers ---

function parse<TInput extends z.ZodType>(
  operation: { input: TInput },
  { workspaceSlug, ...rawInput }: { workspaceSlug: string }
): { workspaceSlug: string; data: z.output<TInput> } {
  const parsed = parseOperationInput(operation, rawInput);
  if (!parsed.ok) throw new Error(parsed.error.code);
  return { workspaceSlug, data: parsed.data };
}

async function answer<T>(run: () => Promise<T>): Promise<EquipmentActionResult<T>> {
  try {
    return { ok: true, data: await run() };
  } catch (error) {
    return { ok: false, error: toActionErrorCode(error, "database-unavailable") };
  }
}
