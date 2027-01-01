import "server-only";

import { Prisma } from "@/generated/prisma/client";
import {
  LOCATION_GENERATOR_MAX_NEW,
  normalizeLocationName as normalizeLocationNameKey,
  planLocationHierarchy,
  resolvePlannedLocations,
  validateLocationGeneratorLevels,
  type LocationGeneratorLevel
} from "@/lib/locationGenerator";
import { workspaceDb } from "@/server/db/prisma";

export type StorageLocationListItem = {
  id: string;
  parentId: string | null;
  name: string;
  isAssignable: boolean;
  isArchived: boolean;
};

export const STORAGE_LOCATION_PATH_SEPARATOR = " / ";

export async function getStorageLocations(
  workspaceId: string,
  db: Prisma.TransactionClient = workspaceDb(workspaceId)
) {
  return db.storageLocation.findMany({
    where: {
      workspaceId
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: {
      id: true,
      parentId: true,
      name: true,
      isAssignable: true,
      isArchived: true
    }
  });
}

/** Build each location's full ancestor path (e.g. "Warehouse / Shelf A / Drawer 5"), by id. */
export function buildStorageLocationPaths(
  locations: Array<{ id: string; parentId: string | null; name: string }>
): Map<string, string> {
  const locationsById = new Map(locations.map((location) => [location.id, location]));
  const pathsById = new Map<string, string>();

  function getPath(locationId: string, seen: Set<string>): string {
    const existingPath = pathsById.get(locationId);
    if (existingPath) return existingPath;

    const location = locationsById.get(locationId);
    if (!location) return "";

    if (!location.parentId || seen.has(location.parentId)) {
      pathsById.set(locationId, location.name);
      return location.name;
    }

    const parentPath = getPath(location.parentId, new Set(seen).add(locationId));
    const path = parentPath
      ? `${parentPath}${STORAGE_LOCATION_PATH_SEPARATOR}${location.name}`
      : location.name;

    pathsById.set(locationId, path);
    return path;
  }

  for (const location of locations) {
    getPath(location.id, new Set());
  }

  return pathsById;
}

export async function createStorageLocation(input: {
  workspaceId: string;
  parentId?: string | null;
  name: string;
  isAssignable: boolean;
}) {
  const normalizedName = normalizeLocationName(input.name);
  await assertParentLocation(input.workspaceId, input.parentId ?? null);

  const duplicate = await workspaceDb(input.workspaceId).storageLocation.findFirst({
    where: {
      workspaceId: input.workspaceId,
      parentId: input.parentId ?? null,
      normalizedName
    },
    select: {
      id: true
    }
  });

  if (duplicate) {
    throw new Error("duplicate-location-name");
  }

  return workspaceDb(input.workspaceId).storageLocation.create({
    data: {
      workspaceId: input.workspaceId,
      parentId: input.parentId ?? null,
      name: input.name.trim(),
      normalizedName,
      isAssignable: input.isAssignable
    },
    select: {
      id: true,
      parentId: true,
      name: true,
      isAssignable: true,
      isArchived: true
    }
  });
}

export async function updateStorageLocation(input: {
  workspaceId: string;
  locationId: string;
  parentId?: string | null;
  name: string;
  isAssignable: boolean;
  isArchived: boolean;
}) {
  const current = await workspaceDb(input.workspaceId).storageLocation.findFirst({
    where: {
      id: input.locationId,
      workspaceId: input.workspaceId
    },
    select: {
      id: true,
      isAssignable: true,
      isArchived: true
    }
  });

  if (!current) {
    throw new Error("location-not-found");
  }

  await assertParentLocation(
    input.workspaceId,
    input.parentId ?? null,
    input.locationId
  );

  const normalizedName = normalizeLocationName(input.name);
  const duplicate = await workspaceDb(input.workspaceId).storageLocation.findFirst({
    where: {
      workspaceId: input.workspaceId,
      parentId: input.parentId ?? null,
      normalizedName,
      id: {
        not: input.locationId
      }
    },
    select: {
      id: true
    }
  });

  if (duplicate) {
    throw new Error("duplicate-location-name");
  }

  return workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // The row is locked before its stock is read (#499): a movement into it holds it `FOR SHARE`
    // until it commits (`assertMovementLocations`), so the stock read here includes it, and a
    // movement that comes later waits and then sees the location archived.
    const [locked] = await tx.$queryRaw<Array<{ isAssignable: boolean; isArchived: boolean }>>`
      SELECT "isAssignable", "isArchived"
      FROM "StorageLocation"
      WHERE id = ${input.locationId} AND "workspaceId" = ${input.workspaceId}
      FOR UPDATE
    `;
    if (!locked) {
      throw new Error("location-not-found");
    }

    // An organizational location never holds stock itself (#376): stock left in it could no longer
    // be issued, transferred or adjusted, because only assignable locations take movements.
    const becomesOrganizational = locked.isAssignable && !input.isAssignable;
    const becomesArchived = !locked.isArchived && input.isArchived;

    if (becomesOrganizational || becomesArchived) {
      await assertLocationHasZeroStock(tx, input.workspaceId, input.locationId);
      await assertLocationHasNoEquipment(tx, input.workspaceId, input.locationId);
    }

    // Archived and organizational locations take no new movements (ADR 0013), so a build that will
    // still issue from or assemble into this location could not finish (#376, #390).
    if (becomesArchived || becomesOrganizational) {
      await assertLocationNotUsedByActiveBuild(tx, input.workspaceId, input.locationId);
    }

    return updateLocationRow(tx, input, normalizedName);
  });
}

function updateLocationRow(
  tx: Prisma.TransactionClient,
  input: { locationId: string; parentId?: string | null; name: string; isAssignable: boolean; isArchived: boolean },
  normalizedName: string
) {
  return tx.storageLocation.update({
    where: {
      id: input.locationId
    },
    data: {
      parentId: input.parentId ?? null,
      name: input.name.trim(),
      normalizedName,
      isAssignable: input.isAssignable,
      isArchived: input.isArchived
    },
    select: {
      id: true,
      parentId: true,
      name: true,
      isAssignable: true,
      isArchived: true
    }
  });
}

/**
 * Change only the fields given (#280): an omitted field keeps its value, `parentId: null` moves the
 * location to the top level. The form sends every field; the API and MCP send what changes.
 */
export async function patchStorageLocation(input: {
  workspaceId: string;
  id: string;
  parentId?: string | null;
  name?: string;
  isAssignable?: boolean;
  isArchived?: boolean;
}) {
  const current = await workspaceDb(input.workspaceId).storageLocation.findFirst({
    where: { id: input.id, workspaceId: input.workspaceId },
    select: { parentId: true, name: true, isAssignable: true, isArchived: true }
  });

  if (!current) {
    throw new Error("location-not-found");
  }

  return updateStorageLocation({
    workspaceId: input.workspaceId,
    locationId: input.id,
    parentId: input.parentId === undefined ? current.parentId : input.parentId,
    name: input.name ?? current.name,
    isAssignable: input.isAssignable ?? current.isAssignable,
    isArchived: input.isArchived ?? current.isArchived
  });
}

async function assertLocationHasZeroStock(
  db: Prisma.TransactionClient,
  workspaceId: string,
  locationId: string
) {
  // The stored per-location balances (#378), not the movement history.
  const nonZero = await db.partLocationStock.findFirst({
    where: { workspaceId, locationId, quantity: { not: 0 } },
    select: { partId: true }
  });

  if (nonZero) {
    throw new Error("location-has-stock");
  }
}

/**
 * Equipment kept there (#893). What was sold, retired or returned holds no location, so its record does not
 * stand in the way.
 */
async function assertLocationHasNoEquipment(
  db: Prisma.TransactionClient,
  workspaceId: string,
  locationId: string
) {
  if (await db.equipment.findFirst({ where: { workspaceId, locationId }, select: { id: true } })) {
    throw new Error("location-has-equipment");
  }
}

/** Build states in which a build will still move stock from or into its locations. */
const ACTIVE_BUILD_STATES = ["ALLOCATING", "STARTED", "IN_PROGRESS"] as const;

async function assertLocationNotUsedByActiveBuild(
  db: Prisma.TransactionClient,
  workspaceId: string,
  locationId: string
) {
  const activeBuild = { workspaceId, state: { in: [...ACTIVE_BUILD_STATES] } };
  const [asOutput, asAllocationSource, asAssignmentSource] = await Promise.all([
    db.build.count({
      where: { ...activeBuild, outputLocationId: locationId }
    }),
    db.buildLineAllocation.count({
      where: { workspaceId, sourceLocationId: locationId, buildLineItem: { build: activeBuild } }
    }),
    db.buildDesignatorAssignment.count({
      where: { workspaceId, sourceLocationId: locationId, buildLineItem: { build: activeBuild } }
    })
  ]);

  if (asOutput + asAllocationSource + asAssignmentSource > 0) {
    throw new Error("location-used-by-active-build");
  }
}

async function countBuildReferences(db: Prisma.TransactionClient, workspaceId: string, locationId: string) {
  const [asOutput, asAllocationSource, asAssignmentSource] = await Promise.all([
    db.build.count({ where: { workspaceId, outputLocationId: locationId } }),
    db.buildLineAllocation.count({ where: { workspaceId, sourceLocationId: locationId } }),
    db.buildDesignatorAssignment.count({ where: { workspaceId, sourceLocationId: locationId } })
  ]);
  return asOutput + asAllocationSource + asAssignmentSource;
}

export async function deleteStorageLocation(input: {
  workspaceId: string;
  locationId: string;
}) {
  return workspaceDb(input.workspaceId).$transaction(async (tx) => {
    // Locked first (#499): a movement into it in flight holds it `FOR SHARE` and is counted below
    // once it commits; one that comes later waits, then finds no location.
    const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "StorageLocation"
      WHERE id = ${input.locationId} AND "workspaceId" = ${input.workspaceId}
      FOR UPDATE
    `;
    if (!locked) {
      throw new Error("location-not-found");
    }

    const [
      childrenCount,
      partDefaultsCount,
      workspaceDefaultsCount,
      inventoryUsageCount,
      buildUsageCount,
      equipmentHistoryCount
    ] = await Promise.all([
        tx.storageLocation.count({
          where: {
            workspaceId: input.workspaceId,
            parentId: input.locationId
          }
        }),
        tx.part.count({
          where: {
            workspaceId: input.workspaceId,
            defaultLocationId: input.locationId
          }
        }),
        tx.workspace.count({
          where: {
            id: input.workspaceId,
            defaultLocationId: input.locationId
          }
        }),
        tx.inventoryEntry.count({
          where: {
            workspaceId: input.workspaceId,
            OR: [{ fromLocationId: input.locationId }, { toLocationId: input.locationId }]
          }
        }),
        // A build in any state that names the location, as its output or as the source of an
        // allocation or a designator, keeps it (#465): the database would refuse the delete anyway.
        countBuildReferences(tx, input.workspaceId, input.locationId),
        // Where equipment once was stays readable in its history, as with stock movements (#893).
        tx.equipmentHistoryEntry.count({
          where: {
            workspaceId: input.workspaceId,
            OR: [{ fromLocationId: input.locationId }, { toLocationId: input.locationId }]
          }
        })
      ]);

    if (childrenCount > 0) {
      throw new Error("location-has-children");
    }

    await assertLocationHasNoEquipment(tx, input.workspaceId, input.locationId);

    if (
      partDefaultsCount > 0 ||
      workspaceDefaultsCount > 0 ||
      inventoryUsageCount > 0 ||
      buildUsageCount > 0 ||
      equipmentHistoryCount > 0
    ) {
      throw new Error("location-in-use");
    }

    const deleted = await tx.storageLocation.deleteMany({
      where: {
        id: input.locationId,
        workspaceId: input.workspaceId
      }
    });

    if (deleted.count === 0) {
      throw new Error("location-not-found");
    }
  });
}

/**
 * Create a whole location hierarchy under one parent (or at root) in one transaction. A planned
 * location whose name already exists under the same parent is reused, untouched, and the levels
 * below it are generated inside it — which is how an existing structure is extended.
 */
export async function generateStorageLocations(input: {
  workspaceId: string;
  parentId: string | null;
  levels: LocationGeneratorLevel[];
}): Promise<{ created: StorageLocationListItem[]; reusedCount: number }> {
  if (validateLocationGeneratorLevels(input.levels).length > 0) {
    throw new Error("invalid-location-generator");
  }
  const plan = planLocationHierarchy(input.levels);

  try {
    return await workspaceDb(input.workspaceId).$transaction(async (tx) => {
      if (input.parentId) {
        const parent = await tx.storageLocation.findFirst({
          where: { id: input.parentId, workspaceId: input.workspaceId },
          select: { id: true }
        });
        if (!parent) {
          throw new Error("invalid-parent-location");
        }
      }

      const existing = await tx.storageLocation.findMany({
        where: { workspaceId: input.workspaceId },
        select: { id: true, parentId: true, normalizedName: true }
      });
      const resolved = resolvePlannedLocations(plan, input.parentId, existing);
      const toCreate = plan.filter((planned) => resolved.get(planned.key) === null);

      if (toCreate.length > LOCATION_GENERATOR_MAX_NEW) {
        throw new Error("too-many-generated-locations");
      }

      const idsByKey = new Map<string, string>();
      for (const [key, existingId] of resolved) {
        if (existingId) idsByKey.set(key, existingId);
      }

      // One insert per level: every parent a level needs was resolved or created by the one above.
      const created: StorageLocationListItem[] = [];
      const maxDepth = Math.max(-1, ...toCreate.map((planned) => planned.depth));
      for (let depth = 0; depth <= maxDepth; depth += 1) {
        const levelRows = toCreate
          .filter((planned) => planned.depth === depth)
          .map((planned) => ({
            planned,
            parentId: planned.parentKey === null ? input.parentId : idsByKey.get(planned.parentKey)!
          }));
        if (levelRows.length === 0) continue;

        const rows = await tx.storageLocation.createManyAndReturn({
          data: levelRows.map(({ planned, parentId }) => ({
            workspaceId: input.workspaceId,
            parentId,
            name: planned.name,
            normalizedName: planned.normalizedName,
            isAssignable: planned.isAssignable
          })),
          select: {
            id: true,
            parentId: true,
            name: true,
            normalizedName: true,
            isAssignable: true,
            isArchived: true
          }
        });

        // Match rows back by parent and name, unique among siblings, rather than by return order.
        const rowIdsByParentAndName = new Map(
          rows.map((row) => [`${row.parentId ?? ""} ${row.normalizedName}`, row.id])
        );
        for (const { planned, parentId } of levelRows) {
          idsByKey.set(
            planned.key,
            rowIdsByParentAndName.get(`${parentId ?? ""} ${planned.normalizedName}`)!
          );
        }
        created.push(
          ...rows.map((row) => ({
            id: row.id,
            parentId: row.parentId,
            name: row.name,
            isAssignable: row.isAssignable,
            isArchived: row.isArchived
          }))
        );
      }

      return { created, reusedCount: plan.length - toCreate.length };
    });
  } catch (error) {
    // A concurrent create of the same sibling name loses the race on the unique index.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new Error("duplicate-location-name");
    }
    throw error;
  }
}

async function assertParentLocation(
  workspaceId: string,
  parentId: string | null,
  locationId?: string
) {
  if (!parentId) {
    return;
  }

  if (locationId && parentId === locationId) {
    throw new Error("location-parent-cycle");
  }

  const parent = await workspaceDb(workspaceId).storageLocation.findFirst({
    where: {
      id: parentId,
      workspaceId
    },
    select: {
      id: true
    }
  });

  if (!parent) {
    throw new Error("invalid-parent-location");
  }

  // Moving a location under one of its own descendants would cut the subtree off the tree (#280:
  // the API reaches this without the form's picker, which only offers valid parents).
  if (locationId) {
    const locations = await workspaceDb(workspaceId).storageLocation.findMany({
      where: { workspaceId },
      select: { id: true, parentId: true }
    });
    const parentIdById = new Map(locations.map((location) => [location.id, location.parentId]));
    const seen = new Set<string>();

    for (
      let ancestorId: string | null = parentId;
      ancestorId && !seen.has(ancestorId);
      ancestorId = parentIdById.get(ancestorId) ?? null
    ) {
      if (ancestorId === locationId) {
        throw new Error("location-parent-cycle");
      }
      seen.add(ancestorId);
    }
  }
}

function normalizeLocationName(value: string) {
  const normalized = normalizeLocationNameKey(value);

  if (!normalized) {
    throw new Error("missing-required-fields");
  }

  return normalized;
}
