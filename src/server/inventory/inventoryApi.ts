import "server-only";

import { implementOperation } from "@/server/api/execute";
import { bookOnce } from "@/server/db/appliedRequests";
import {
  assertPartInWorkspace,
  countStockAdded,
  createInventoryEntryWithinTx,
  getInventoryEntryDetail,
  getPartInventoryHistoryPage,
  getPartStockBreakdown
} from "@/server/inventory/entryMutations";
import {
  createInventoryEntryOperation,
  getLocationStockOperation,
  getPartStockBalancesOperation,
  getStockIntegrityReportOperation,
  getStockValueReportOperation,
  listInventoryEntriesOperation,
  postStockTakeOperation
} from "@/server/inventory/inventoryOperations";
import {
  buildStorageLocationPaths,
  getStorageLocations
} from "@/server/inventory/locationMutations";
import { getLocationStock } from "@/server/inventory/locationStock";
import { getStockIntegrityReport } from "@/server/inventory/stockIntegrity";
import { getStockValueReport } from "@/server/inventory/stockValue";
import { postStockTake, previewStockTake } from "@/server/inventory/stockTake";
import { requireUserWorkspaceAdmin } from "@/server/workspaces/workspaceLifecycle";

/**
 * The inventory operations (#280), over the same domain functions as the server actions in
 * `entryActions.ts`. Every call is scoped to the actor's workspace; the permission is checked by
 * `executeOperation` before the function runs.
 */

export const createInventoryEntryImplementation = implementOperation(
  createInventoryEntryOperation,
  async (actor, input) => {
    const { requestId, ...request } = input;
    const { unitCost, occurredAt, ...movement } = request;
    // Booked once per request id (#469): a repeat answers with the movement the first call booked.
    let isBooked = false;
    const { entryId } = await bookOnce(
      { workspaceId: actor.workspace.id, requestId, operation: createInventoryEntryOperation.name, request },
      async (tx) => {
        const entry = await createInventoryEntryWithinTx(tx, {
          workspaceId: actor.workspace.id,
          ...movement,
          salvagedUnitCost: unitCost,
          occurredAt: occurredAt ? new Date(occurredAt) : null,
          createdByUserId: actor.user.id
        });
        isBooked = true;
        return { entryId: entry.id };
      }
    );

    if (isBooked) countStockAdded(actor.workspace.id, entryId, input.entryType);

    return getInventoryEntryDetail({ workspaceId: actor.workspace.id, entryId });
  }
);

export const listInventoryEntriesImplementation = implementOperation(
  listInventoryEntriesOperation,
  async (actor, input) => getPartInventoryHistoryPage({ workspaceId: actor.workspace.id, ...input })
);

export const getPartStockBalancesImplementation = implementOperation(
  getPartStockBalancesOperation,
  async (actor, input) => {
    const scope = { workspaceId: actor.workspace.id, partId: input.partId };

    await assertPartInWorkspace(scope);

    const [{ balances, conditions }, locations] = await Promise.all([
      getPartStockBreakdown(scope),
      getStorageLocations(actor.workspace.id)
    ]);
    const paths = buildStorageLocationPaths(locations);
    const items = balances.map((balance) => ({
      ...balance,
      locationPath: paths.get(balance.locationId) ?? ""
    }));

    items.sort((left, right) =>
      left.locationPath.localeCompare(right.locationPath, "en", { numeric: true })
    );

    return { items, conditions };
  }
);

export const getLocationStockImplementation = implementOperation(
  getLocationStockOperation,
  async (actor, input) => ({
    items: await getLocationStock({
      workspaceId: actor.workspace.id,
      locationId: input.id,
      includeSublocations: input.includeSublocations ?? false
    })
  })
);

export const getStockValueReportImplementation = implementOperation(
  getStockValueReportOperation,
  async (actor, input) =>
    getStockValueReport({
      workspaceId: actor.workspace.id,
      includeParts: input.includeParts ?? false
    })
);

/**
 * The workspace's stock integrity report (#547): for the user's administrators of the workspace
 * only, as its settings are (`workspace-requires-admin`); a token also needs `workspace:read`.
 */
export const getStockIntegrityReportImplementation = implementOperation(
  getStockIntegrityReportOperation,
  async (actor) => {
    await requireUserWorkspaceAdmin(actor.user.id, actor.workspace.id);

    return getStockIntegrityReport({ workspaceId: actor.workspace.id });
  }
);

export const postStockTakeImplementation = implementOperation(
  postStockTakeOperation,
  async (actor, input) => {
    const scope = { workspaceId: actor.workspace.id, locationId: input.id, counts: input.counts };

    const result = input.previewOnly
      ? await previewStockTake(scope)
      : await postStockTake({ ...scope, note: input.note ?? null, createdByUserId: actor.user.id });

    // The tool returns what an agent needs per line; get_location_stock has the rest.
    return {
      ...result,
      lines: result.lines.map((line) => ({
        partId: line.partId,
        condition: line.condition,
        catalogNumber: line.catalogNumber,
        recordedQuantity: line.recordedQuantity,
        countedQuantity: line.countedQuantity,
        difference: line.difference,
        reservedQuantity: line.reservedQuantity,
        problem: line.problem
      }))
    };
  }
);
