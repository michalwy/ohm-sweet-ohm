"use server";

import { toActionErrorCode } from "@/server/actionErrors";
import { parseActionInput } from "@/server/api/actionInput";
import { getAuthorizedSessionActor } from "@/server/auth/currentActor";
import {
  createInventoryEntry,
  getPartInventoryHistory,
  getPartStockBreakdown,
  type InventoryHistoryItem,
  type PartStockBreakdown
} from "@/server/inventory/entryMutations";
import {
  createInventoryEntryOperation,
  getLocationStockOperation,
  postStockTakeOperation
} from "@/server/inventory/inventoryOperations";
import {
  postStockTake,
  previewStockTake,
  StockChangedDuringCountError,
  type StockTakeCount,
  type StockTakeResult
} from "@/server/inventory/stockTake";
import { getLocationStock, type LocationStockItem } from "@/server/inventory/locationStock";
import { StockReservedByBuildError } from "@/server/inventory/stockReservedError";
import {
  isInventoryAdjustmentReason,
  type InventoryAdjustmentReason
} from "@/lib/adjustmentReasons";
import type { StockCondition } from "@/lib/stockConditions";

export type InventoryActionResult<T> =
  | {
      ok: true;
      data: T;
      submittedAt: number;
    }
  | {
      ok: false;
      error: string;
      /**
       * With `stock-reserved-by-build` (#409): the free quantity and the builds holding the rest.
       * With `stock-changed-during-count` (#488): the parts whose stock moved during the count.
       */
      errorDetails?: Record<string, string>;
      submittedAt: number;
    };

export async function createInventoryEntryForWorkspace(input: {
  workspaceSlug: string;
  partId: string;
  entryType: "RECEIPT" | "ISSUE" | "TRANSFER" | "ADJUSTMENT";
  quantity: string;
  fromLocationId?: string | null;
  toLocationId?: string | null;
  condition?: StockCondition | null;
  toCondition?: StockCondition | null;
  unitCost?: string | null;
  adjustmentReason?: InventoryAdjustmentReason | null;
  note?: string | null;
  /** An ISO instant; now when left out (#790). */
  occurredAt?: string | null;
}): Promise<InventoryActionResult<null>> {
  try {
    const context = await getAuthorizedInventoryContext({
      workspaceSlug: input.workspaceSlug,
      permission: "inventory:write"
    });

    // The schema strips the workspace slug: the workspace is the session's.
    const { unitCost, occurredAt, ...movement } = parseActionInput(createInventoryEntryOperation, input);
    await createInventoryEntry({
      workspaceId: context.workspace.id,
      ...movement,
      salvagedUnitCost: unitCost,
      occurredAt: occurredAt ? new Date(occurredAt) : null,
      createdByUserId: context.user.id
    });
    return getSuccessState(null);
  } catch (error) {
    if (error instanceof StockReservedByBuildError) {
      return { ok: false, error: error.code, errorDetails: error.details, submittedAt: Date.now() };
    }
    return getErrorState(getInventoryActionError(error));
  }
}

export async function getPartBalancesForWorkspace(input: {
  workspaceSlug: string;
  partId: string;
}): Promise<
  InventoryActionResult<PartStockBreakdown>
> {
  try {
    const context = await getAuthorizedInventoryContext({
      workspaceSlug: input.workspaceSlug,
      permission: "inventory:read"
    });

    return getSuccessState(
      await getPartStockBreakdown({
        workspaceId: context.workspace.id,
        partId: input.partId
      })
    );
  } catch (error) {
    return getErrorState(getInventoryActionError(error));
  }
}

export async function getPartInventoryHistoryForWorkspace(input: {
  workspaceSlug: string;
  partId: string;
  /** Only the adjustments made for this reason (#416); every movement when absent. */
  adjustmentReason?: InventoryAdjustmentReason | null;
}): Promise<InventoryActionResult<InventoryHistoryItem[]>> {
  try {
    const context = await getAuthorizedInventoryContext({
      workspaceSlug: input.workspaceSlug,
      permission: "inventory:read"
    });

    if (input.adjustmentReason && !isInventoryAdjustmentReason(input.adjustmentReason)) {
      return getErrorState("invalid-adjustment-reason");
    }

    const history = await getPartInventoryHistory({
      workspaceId: context.workspace.id,
      partId: input.partId,
      adjustmentReason: input.adjustmentReason ?? null
    });

    return getSuccessState(history);
  } catch (error) {
    return getErrorState(getInventoryActionError(error));
  }
}

export async function getLocationStockForWorkspace(input: {
  workspaceSlug: string;
  locationId: string;
  includeSublocations: boolean;
}): Promise<InventoryActionResult<LocationStockItem[]>> {
  try {
    const context = await getAuthorizedInventoryContext({
      workspaceSlug: input.workspaceSlug,
      permission: "inventory:read"
    });

    const data = parseActionInput(getLocationStockOperation, {
      id: input.locationId,
      includeSublocations: input.includeSublocations
    });
    const stock = await getLocationStock({
      workspaceId: context.workspace.id,
      locationId: data.id,
      includeSublocations: data.includeSublocations ?? false
    });

    return getSuccessState(stock);
  } catch (error) {
    return getErrorState(getInventoryActionError(error));
  }
}

/** The differences a stock-take of a location would post (#417); records nothing. */
export async function previewStockTakeForWorkspace(input: {
  workspaceSlug: string;
  locationId: string;
  counts: StockTakeCount[];
}): Promise<InventoryActionResult<StockTakeResult>> {
  try {
    const context = await getAuthorizedInventoryContext({
      workspaceSlug: input.workspaceSlug,
      permission: "inventory:read"
    });
    const data = parseActionInput(postStockTakeOperation, {
      id: input.locationId,
      counts: input.counts,
      previewOnly: true
    });

    return getSuccessState(
      await previewStockTake({ workspaceId: context.workspace.id, locationId: data.id, counts: data.counts })
    );
  } catch (error) {
    if (error instanceof StockChangedDuringCountError) {
      return { ok: false, error: error.code, errorDetails: error.details, submittedAt: Date.now() };
    }
    return getErrorState(getInventoryActionError(error));
  }
}

/** Posts a stock-take of a location (#417): one STOCK_TAKE adjustment per difference, all or none. */
export async function postStockTakeForWorkspace(input: {
  workspaceSlug: string;
  locationId: string;
  counts: StockTakeCount[];
  note?: string | null;
}): Promise<InventoryActionResult<StockTakeResult>> {
  try {
    const context = await getAuthorizedInventoryContext({
      workspaceSlug: input.workspaceSlug,
      permission: "inventory:write"
    });
    const data = parseActionInput(postStockTakeOperation, {
      id: input.locationId,
      counts: input.counts,
      note: input.note
    });

    return getSuccessState(
      await postStockTake({
        workspaceId: context.workspace.id,
        locationId: data.id,
        counts: data.counts,
        note: data.note ?? null,
        createdByUserId: context.user.id
      })
    );
  } catch (error) {
    if (error instanceof StockReservedByBuildError || error instanceof StockChangedDuringCountError) {
      return { ok: false, error: error.code, errorDetails: error.details, submittedAt: Date.now() };
    }
    return getErrorState(getInventoryActionError(error));
  }
}

async function getAuthorizedInventoryContext({
  workspaceSlug,
  permission
}: {
  workspaceSlug: string;
  permission: "inventory:read" | "inventory:write";
}) {
  return getAuthorizedSessionActor(workspaceSlug, permission);
}

function getSuccessState<T>(data: T): InventoryActionResult<T> {
  return {
    ok: true,
    data,
    submittedAt: Date.now()
  };
}

function getErrorState(error: string): InventoryActionResult<never> {
  return {
    ok: false,
    error,
    submittedAt: Date.now()
  };
}

/** A domain code is passed on; anything else is logged and reported as `internal-error` (#379). */
function getInventoryActionError(error: unknown) {
  return toActionErrorCode(error, "internal-error");
}
