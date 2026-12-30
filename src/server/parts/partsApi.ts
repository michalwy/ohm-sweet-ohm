import "server-only";

import type { WorkspaceActor } from "@/server/access-control/actor";
import { executeOperation, implementOperation } from "@/server/api/execute";
import { workspaceDb } from "@/server/db/prisma";
import type { OperationInput } from "@/server/api/operations";
import { getPartsListPage, type PartsListItem } from "@/server/parts/getParts";
import { IGNORE_SUPPLIER_ATTRIBUTE } from "@/server/integrations/matchingKeys";
import { assertTargetsInWorkspace } from "@/server/integrations/matchingManagement";
import { createPartFromSupplierForActor } from "@/server/parts/createPartFromSupplier";
import { getLowStockPartsPage } from "@/server/parts/lowStock";
import {
  createPartForActor,
  deletePartForActor,
  updatePartForActor,
  type SupplierMatchingPayload
} from "@/server/parts/partMutations";
import {
  createPartsOperation,
  createPartFromSupplierOperation,
  createPartOperation,
  deletePartOperation,
  deletePartsOperation,
  getPartOperation,
  listLowStockPartsOperation,
  listPartsOperation,
  updatePartOperation
} from "@/server/parts/partOperations";

/**
 * Parts in the API and MCP (#277). The parts list's query (`getPartsListPage`) and the parts
 * dialog's domain code (`partMutations.ts`) serve the UI, REST and MCP alike; this module only maps
 * the operations' inputs and outputs onto them.
 */

export const listPartsImplementation = implementOperation(
  listPartsOperation,
  async (actor, input) => {
    const page = await getPartsListPage(actor, {
      cursor: input.cursor,
      pageSize: input.pageSize,
      sortBy: input.sortBy,
      sortDirection: input.sortDir,
      searchQuery: input.search,
      categoryFilterId: input.categoryId,
      manufacturerFilter: input.manufacturer,
      locationFilterId: input.locationId,
      stockQuantityFilter: input.stockFilter,
      archivedFilter: input.archived,
      lifecycleFilter: input.lifecycleStatus,
      attributeFilters: toAttributeFilterRecord(input.attributeFilters)
    });

    return { ...page, items: await withAttributeNames(actor, page.items) };
  }
);

export const getPartImplementation = implementOperation(getPartOperation, (actor, input) =>
  readPart(actor, input.id)
);

export const createPartImplementation = implementOperation(
  createPartOperation,
  async (actor, input) => {
    const { id } = await createPartForActor(actor, {
      catalogNumber: input.catalogNumber,
      manufacturerName: input.manufacturerName,
      unitId: input.unitId,
      description: emptyToNull(input.description),
      primaryCategoryId: emptyToNull(input.primaryCategoryId),
      secondaryCategoryId: emptyToNull(input.secondaryCategoryId),
      defaultLocationId: emptyToNull(input.defaultLocationId),
      divisible: input.divisible,
      minimumStock: input.minimumStock,
      lifecycleStatus: input.lifecycleStatus,
      replacedById: emptyToNull(input.replacedById),
      attributeValues: { values: toAttributeValueMap(input.attributeValues), mode: "patch" },
      supplierMatching: input.supplierMatching
        ? await toSupplierMatchingPayload(actor, input.supplierMatching)
        : null
    });

    return readPart(actor, id);
  }
);

/** A part from a supplier catalog number (#510), through the dialog's own lookup and matching. */
export const createPartFromSupplierImplementation = implementOperation(
  createPartFromSupplierOperation,
  (actor, input) => createPartFromSupplierForActor(actor, input)
);

/**
 * Up to 50 parts in one call (#511). Each item runs as its own `create_part` or
 * `create_part_from_supplier` call — permission, input check, its own transaction, the same error
 * codes — so an item that fails leaves the others as they are.
 */
export const createPartsImplementation = implementOperation(
  createPartsOperation,
  async (actor, input) => {
    const results = [];
    let created = 0;

    for (const [index, item] of input.items.entries()) {
      const { fromSupplier, ...fields } = item;
      const outcome = fromSupplier
        ? await executeOperation(actor, createPartFromSupplierImplementation, fields)
        : await executeOperation(actor, createPartImplementation, fields);

      if (outcome.ok) {
        const partId = "partId" in outcome.data ? outcome.data.partId : outcome.data.id;
        created += partId ? 1 : 0;
        results.push({
          index,
          ok: true,
          partId,
          ...("warnings" in outcome.data ? { warnings: outcome.data.warnings } : {})
        });
        continue;
      }

      results.push({
        index,
        ok: false,
        partId: null,
        error: outcome.error
      });

      if (input.stopOnError) {
        break;
      }
    }

    return { created, results };
  }
);

export const updatePartImplementation = implementOperation(
  updatePartOperation,
  async (actor, input) => {
    await updatePartForActor(actor, {
      id: input.id,
      catalogNumber: input.catalogNumber,
      manufacturerName: input.manufacturerName,
      unitId: input.unitId,
      description: optionalEmptyToNull(input.description),
      primaryCategoryId: optionalEmptyToNull(input.primaryCategoryId),
      secondaryCategoryId: optionalEmptyToNull(input.secondaryCategoryId),
      defaultLocationId: optionalEmptyToNull(input.defaultLocationId),
      divisible: input.divisible,
      minimumStock: input.minimumStock,
      lifecycleStatus: input.lifecycleStatus,
      replacedById: optionalEmptyToNull(input.replacedById),
      attributeValues: { values: toAttributeValueMap(input.attributeValues), mode: "patch" },
      isArchived: input.isArchived,
      confirmUnitChange: input.confirmUnitChange
    });

    return readPart(actor, input.id);
  }
);

export const listLowStockPartsImplementation = implementOperation(
  listLowStockPartsOperation,
  (actor, input) => getLowStockPartsPage(actor, { cursor: input.cursor, pageSize: input.pageSize })
);

export const deletePartImplementation = implementOperation(deletePartOperation, (actor, input) =>
  deletePartForActor(actor, input.id)
);

/**
 * Up to 50 parts in one call (#687). Each runs as its own `delete_part` call, with the same checks,
 * made when its turn comes, and the same errors, so a refused part leaves the others to be deleted.
 * An id sent twice is handled once. A result names its part by the position in the list sent, and by
 * its id too, unless the part was not found: an answer never repeats an id that is no part of the
 * workspace, so the isolation suite can take any such id for a leak.
 */
export const deletePartsImplementation = implementOperation(
  deletePartsOperation,
  async (actor, input) => {
    const results = [];
    let deleted = 0;

    for (const [index, id] of input.ids.entries()) {
      if (input.ids.indexOf(id) !== index) {
        continue;
      }

      const outcome = await executeOperation(actor, deletePartImplementation, { id });

      deleted += outcome.ok ? 1 : 0;
      results.push(
        outcome.ok
          ? { index, id, ok: true }
          : {
              index,
              ...(outcome.error.code === "part-not-found" ? {} : { id }),
              ok: false,
              error: outcome.error
            }
      );
    }

    return { deleted, results };
  }
);

/** One part as the parts list shows it, or `part-not-found` (also for another workspace's part). */
async function readPart(actor: WorkspaceActor, id: string) {
  const page = await getPartsListPage(actor, { pinnedId: id });
  const [part] = await withAttributeNames(actor, page.items);

  if (!part) {
    throw new Error("part-not-found");
  }

  return part;
}

/** The list item's attribute values, each with its attribute's name, sorted by that name. */
async function withAttributeNames(actor: WorkspaceActor, items: PartsListItem[]) {
  const attributeIds = [
    ...new Set(items.flatMap((item) => item.attributeValues.map((value) => value.attributeId)))
  ];
  const attributes =
    attributeIds.length === 0
      ? []
      : await workspaceDb(actor.workspace.id).attribute.findMany({
          where: { id: { in: attributeIds }, workspaceId: actor.workspace.id },
          select: { id: true, name: true }
        });
  const namesById = new Map(attributes.map((attribute) => [attribute.id, attribute.name]));

  return items.map((item) => ({
    ...item,
    attributeValues: item.attributeValues
      .map((value) => ({
        attributeId: value.attributeId,
        attributeName: namesById.get(value.attributeId) ?? "",
        displayValue: value.displayValue,
        options: value.options
      }))
      .sort((a, b) => a.attributeName.localeCompare(b.attributeName, "en"))
  }));
}

function toAttributeFilterRecord(filters: string[] | undefined) {
  if (!filters?.length) {
    return null;
  }

  return Object.fromEntries(
    filters.map((filter) => {
      const separator = filter.indexOf("=");
      return [filter.slice(0, separator), filter.slice(separator + 1)];
    })
  );
}

function toAttributeValueMap(values: Record<string, string | string[] | null> | undefined) {
  return new Map(Object.entries(values ?? {}).map(([id, value]) => [id, value ?? ""]));
}

function emptyToNull(value: string | null | undefined) {
  return value ? value : null;
}

function optionalEmptyToNull(value: string | null | undefined) {
  return value === undefined ? undefined : emptyToNull(value);
}

/**
 * `create_part`'s accepted supplier matches (#285), as the add-part dialog submits them; a
 * `targetAttributeId` of "ignore" marks the supplier attribute ignored (#509). The category,
 * attributes and options they name must be the workspace's own (`assertTargetsInWorkspace`).
 */
async function toSupplierMatchingPayload(
  actor: WorkspaceActor,
  matching: NonNullable<OperationInput<typeof createPartOperation>["supplierMatching"]>
): Promise<SupplierMatchingPayload> {
  const targetCategoryId = matching.targetCategoryId || null;
  const ignored = (item: { targetAttributeId: string }) =>
    item.targetAttributeId === IGNORE_SUPPLIER_ATTRIBUTE;

  await assertTargetsInWorkspace(actor.workspace.id, {
    categoryId: targetCategoryId,
    attributeIds: matching.attributeMappings
      .filter((item) => !ignored(item))
      .map((item) => item.targetAttributeId),
    optionIds: (matching.valueMappings ?? []).map((item) => item.targetOptionId)
  });

  return {
    mode: "create-from-suggestion",
    provider: matching.provider,
    sourceCategoryKey: matching.sourceCategoryKey,
    sourceManufacturerKey: matching.sourceManufacturerKey,
    targetCategoryId,
    attributeMappings: matching.attributeMappings
      .filter((item) => !ignored(item))
      .map((item) => ({
        sourceAttributeKey: item.sourceAttributeKey,
        targetAttributeId: item.targetAttributeId
      })),
    ignoredSourceAttributeKeys: matching.attributeMappings
      .filter(ignored)
      .map((item) => item.sourceAttributeKey),
    valueMappings: matching.valueMappings
  };
}
