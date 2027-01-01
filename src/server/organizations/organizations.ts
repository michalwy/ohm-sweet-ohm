import "server-only";

import { Prisma } from "@/generated/prisma/client";

import { authorizeWorkspacePermission } from "@/server/access-control/authorize";
import { readWorkspace, workspaceDb } from "@/server/db/prisma";
import {
  decodeListCursor,
  encodeListCursor,
  getListPageSize,
  type ListPage
} from "@/server/pagination";

import {
  ORGANIZATION_ROLE_MANUFACTURER,
  ORGANIZATION_ROLE_SUPPLIER
} from "@/server/organizations/organizationOperations";

export {
  ORGANIZATION_ROLE_MANUFACTURER,
  ORGANIZATION_ROLE_SUPPLIER,
  ORGANIZATION_ROLES,
  type OrganizationRole
} from "@/server/organizations/organizationOperations";

export type OrganizationSummary = {
  id: string;
  name: string;
  roles: string[];
  currency: string | null;
  defaultPriceEntryMode: string | null;
  defaultTaxRate: string | null;
  defaultPlatform: string | null;
  createdAt: Date;
};

type NameCursor = { name: string; id: string };

const organizationSummarySelect = {
  id: true,
  name: true,
  currency: true,
  defaultPriceEntryMode: true,
  defaultTaxRate: true,
  defaultPlatform: true,
  createdAt: true,
  roles: { select: { role: true } }
} satisfies Prisma.OrganizationSelect;

function toOrganizationSummary(
  row: Prisma.OrganizationGetPayload<{ select: typeof organizationSummarySelect }>
): OrganizationSummary {
  return {
    id: row.id,
    name: row.name,
    currency: row.currency,
    defaultPriceEntryMode: row.defaultPriceEntryMode,
    defaultTaxRate: row.defaultTaxRate?.toString() ?? null,
    defaultPlatform: row.defaultPlatform,
    createdAt: row.createdAt,
    roles: row.roles.map((role) => role.role)
  };
}

export function normalizeOrganizationName(name: string) {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * The workspace's organization of this name with this role, created on first use (a part's
 * manufacturer, a price lookup's supplier). Calls naming the same new organization at the same
 * moment all succeed and share it (#497): an upsert that loses the race to create it fails on the
 * unique name, and then reads the row the winner created; the role likewise.
 */
export async function ensureOrganizationWithRole({
  workspaceId,
  name,
  role
}: {
  workspaceId: string;
  name: string;
  role: string;
}) {
  const displayName = name.trim().replace(/\s+/g, " ");
  const normalizedName = normalizeOrganizationName(displayName);
  const byName = { workspaceId_normalizedName: { workspaceId, normalizedName } };

  const organization = await createdOnce(
    () =>
      workspaceDb(workspaceId).organization.upsert({
        where: byName,
        update: {},
        create: { workspaceId, name: displayName, normalizedName },
        select: { id: true }
      }),
    () => workspaceDb(workspaceId).organization.findUniqueOrThrow({ where: byName, select: { id: true } })
  );

  const byRole = { organizationId_role: { organizationId: organization.id, role } };
  await createdOnce(
    () =>
      workspaceDb(workspaceId).organizationRole.upsert({
        where: byRole,
        update: {},
        create: { organizationId: organization.id, role }
      }),
    () => workspaceDb(workspaceId).organizationRole.findUniqueOrThrow({ where: byRole })
  );

  return organization;
}

/** Runs `create`; when another call created the same unique row first, reads that row instead. */
async function createdOnce<T>(create: () => Promise<T>, read: () => Promise<T>): Promise<T> {
  try {
    return await create();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return read();
    }
    throw error;
  }
}

export type ManufacturerSuggestion = {
  id: string;
  name: string;
};

export async function getOrganizationsForWorkspace(
  input: Parameters<typeof readOrganizations>[1]
): Promise<ListPage<OrganizationSummary>> {
  return readWorkspace(input.workspaceId, (db) => readOrganizations(db, input));
}

async function readOrganizations(
  db: Prisma.TransactionClient,
  {
    userId,
    workspaceId,
    cursor,
    pageSize,
    sortDir = "asc",
    searchQuery,
    roleFilter
  }: {
    userId: string;
    workspaceId: string;
    cursor?: string | null;
    pageSize?: number | null;
    sortDir?: "asc" | "desc";
    searchQuery?: string | null;
    roleFilter?: string | null;
  }
): Promise<ListPage<OrganizationSummary>> {
  await authorizeWorkspacePermission({
    userId,
    workspaceId,
    permission: "organizations:read",
    db
  });

  const limit = getListPageSize(pageSize);
  const baseWhere: Prisma.OrganizationWhereInput = { workspaceId, isInternal: false };
  const whereClauses: Prisma.OrganizationWhereInput[] = [baseWhere];
  if (searchQuery) {
    whereClauses.push({ name: { contains: searchQuery, mode: "insensitive" } });
  }
  if (roleFilter) {
    whereClauses.push({ roles: { some: { role: roleFilter } } });
  }
  const filteredWhere: Prisma.OrganizationWhereInput =
    whereClauses.length > 1 ? { AND: whereClauses } : baseWhere;
  const hasFilters = whereClauses.length > 1;

  const totalCount = await db.organization.count({ where: baseWhere });
  const filteredCount = hasFilters
    ? await db.organization.count({ where: filteredWhere })
    : totalCount;

  const decoded = decodeListCursor<NameCursor>(cursor);
  const dir = sortDir === "asc" ? "asc" : "desc";

  const rows = await db.organization.findMany({
    where: decoded
      ? {
          AND: [
            filteredWhere,
            {
              OR: [
                { name: dir === "asc" ? { gt: decoded.name } : { lt: decoded.name } },
                { name: decoded.name, id: dir === "asc" ? { gt: decoded.id } : { lt: decoded.id } }
              ]
            }
          ]
        }
      : filteredWhere,
    orderBy: [{ name: dir }, { id: dir }],
    take: limit + 1,
    select: organizationSummarySelect
  });

  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).map(toOrganizationSummary);

  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last ? encodeListCursor<NameCursor>({ name: last.name, id: last.id }) : null;

  return { items, nextCursor, totalCount, filteredCount };
}

/**
 * One organization of the workspace, or null. The workspace's internal organization (the
 * workspace itself as manufacturer of its own designs) is never listed, so it is not found here
 * either (#279).
 */
export async function getOrganizationForWorkspace({
  userId,
  workspaceId,
  id
}: {
  userId: string;
  workspaceId: string;
  id: string;
}): Promise<OrganizationSummary | null> {
  await authorizeWorkspacePermission({
    userId,
    workspaceId,
    permission: "organizations:read"
  });

  const row = await workspaceDb(workspaceId).organization.findFirst({
    where: { id, workspaceId, isInternal: false },
    select: organizationSummarySelect
  });

  return row ? toOrganizationSummary(row) : null;
}

export async function createOrganizationForWorkspace({
  userId,
  workspaceId,
  name,
  roles,
  currency,
  defaultPriceEntryMode,
  defaultTaxRate,
  defaultPlatform
}: {
  userId: string;
  workspaceId: string;
  name: string;
  roles: string[];
  currency?: string | null;
  defaultPriceEntryMode?: string | null;
  defaultTaxRate?: string | null;
  defaultPlatform?: string | null;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  await authorizeWorkspacePermission({
    userId,
    workspaceId,
    permission: "organizations:write"
  });

  if (!name.trim()) {
    return { ok: false, error: "name_required" };
  }
  if (roles.length === 0) {
    return { ok: false, error: "role_required" };
  }

  const displayName = name.trim().replace(/\s+/g, " ");
  const normalizedName = normalizeOrganizationName(displayName);

  const existing = await workspaceDb(workspaceId).organization.findUnique({
    where: { workspaceId_normalizedName: { workspaceId, normalizedName } },
    select: { id: true }
  });
  if (existing) {
    return { ok: false, error: "name_taken" };
  }

  const parsedDefaultTaxRate =
    defaultTaxRate && defaultTaxRate.trim()
      ? new Prisma.Decimal(defaultTaxRate.trim())
      : null;

  const org = await workspaceDb(workspaceId).organization.create({
    data: {
      workspaceId,
      name: displayName,
      normalizedName,
      currency: currency || null,
      defaultPriceEntryMode: defaultPriceEntryMode || null,
      defaultTaxRate: parsedDefaultTaxRate,
      defaultPlatform: defaultPlatform?.trim() || null,
      roles: {
        create: roles.map((role) => ({ role }))
      }
    },
    select: { id: true }
  });

  return { ok: true, id: org.id };
}

/**
 * Changes an organization. A field left undefined keeps its value, so the API can change one field
 * (#279); the form sends every field. `null` clears a default.
 */
export async function updateOrganizationForWorkspace({
  userId,
  workspaceId,
  id,
  name,
  roles,
  currency,
  defaultPriceEntryMode,
  defaultTaxRate,
  defaultPlatform
}: {
  userId: string;
  workspaceId: string;
  id: string;
  name?: string;
  roles?: string[];
  currency?: string | null;
  defaultPriceEntryMode?: string | null;
  defaultTaxRate?: string | null;
  defaultPlatform?: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  await authorizeWorkspacePermission({
    userId,
    workspaceId,
    permission: "organizations:write"
  });

  const org = await workspaceDb(workspaceId).organization.findUnique({
    where: { id },
    select: { workspaceId: true, isInternal: true }
  });
  if (!org || org.workspaceId !== workspaceId || org.isInternal) {
    return { ok: false, error: "not_found" };
  }

  if (name !== undefined && !name.trim()) {
    return { ok: false, error: "name_required" };
  }
  if (roles !== undefined && roles.length === 0) {
    return { ok: false, error: "role_required" };
  }

  let nameData: { name: string; normalizedName: string } | undefined;
  if (name !== undefined) {
    const displayName = name.trim().replace(/\s+/g, " ");
    const normalizedName = normalizeOrganizationName(displayName);

    const existing = await workspaceDb(workspaceId).organization.findUnique({
      where: { workspaceId_normalizedName: { workspaceId, normalizedName } },
      select: { id: true }
    });
    if (existing && existing.id !== id) {
      return { ok: false, error: "name_taken" };
    }
    nameData = { name: displayName, normalizedName };
  }

  const parsedUpdateTaxRate =
    defaultTaxRate === undefined
      ? undefined
      : defaultTaxRate && defaultTaxRate.trim()
        ? new Prisma.Decimal(defaultTaxRate.trim())
        : null;

  await workspaceDb(workspaceId).$transaction(async (tx) => {
    await tx.organization.update({
      where: { id },
      data: {
        ...nameData,
        currency: currency === undefined ? undefined : currency || null,
        defaultPriceEntryMode:
          defaultPriceEntryMode === undefined ? undefined : defaultPriceEntryMode || null,
        defaultTaxRate: parsedUpdateTaxRate,
        defaultPlatform: defaultPlatform === undefined ? undefined : defaultPlatform?.trim() || null
      }
    });

    if (roles !== undefined) {
      await tx.organizationRole.deleteMany({ where: { organizationId: id } });
      await tx.organizationRole.createMany({
        data: roles.map((role) => ({ organizationId: id, role }))
      });
    }
  });

  return { ok: true };
}

export async function deleteOrganizationForWorkspace({
  userId,
  workspaceId,
  id
}: {
  userId: string;
  workspaceId: string;
  id: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  await authorizeWorkspacePermission({
    userId,
    workspaceId,
    permission: "organizations:write"
  });

  return workspaceDb(workspaceId).$transaction(async (tx) => {
    // Locked before it is counted (#893): the database would clear the name from equipment instead of
    // refusing, and equipment that is being saved holds the row `FOR SHARE` until it commits.
    await tx.$queryRaw`
      SELECT id FROM "Organization" WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE
    `;
    const org = await tx.organization.findUnique({
      where: { id },
      select: {
        workspaceId: true,
        isInternal: true,
        _count: {
          select: {
            manufacturedParts: true,
            purchaseOrders: true,
            equipmentManufactured: true,
            equipmentSupplied: true
          }
        }
      }
    });

    if (!org || org.workspaceId !== workspaceId || org.isInternal) {
      return { ok: false, error: "not_found" };
    }
    if (org._count.manufacturedParts > 0) {
      return { ok: false, error: "referenced_by_parts" };
    }
    if (org._count.purchaseOrders > 0) {
      return { ok: false, error: "referenced_by_purchase_orders" };
    }
    if (org._count.equipmentManufactured + org._count.equipmentSupplied > 0) {
      return { ok: false, error: "referenced_by_equipment" };
    }

    await tx.organization.delete({ where: { id } });
    return { ok: true };
  });
}

export type SupplierSummary = {
  id: string;
  name: string;
  currency: string | null;
  defaultPriceEntryMode: string | null;
  defaultTaxRate: string | null;
  defaultPlatform: string | null;
};

const supplierSummarySelect = {
  id: true,
  name: true,
  currency: true,
  defaultPriceEntryMode: true,
  defaultTaxRate: true,
  defaultPlatform: true
} satisfies Prisma.OrganizationSelect;

function toSupplierSummary(
  row: Prisma.OrganizationGetPayload<{ select: typeof supplierSummarySelect }>
): SupplierSummary {
  return { ...row, defaultTaxRate: row.defaultTaxRate?.toString() ?? null };
}

export async function getSupplierOrganizationsForWorkspace({
  userId,
  workspaceId,
  searchQuery
}: {
  userId: string;
  workspaceId: string;
  searchQuery?: string;
}): Promise<SupplierSummary[]> {
  await authorizeWorkspacePermission({
    userId,
    workspaceId,
    permission: "purchase-orders:read"
  });

  const rows = await workspaceDb(workspaceId).organization.findMany({
    where: {
      workspaceId,
      roles: { some: { role: ORGANIZATION_ROLE_SUPPLIER } },
      ...(searchQuery ? { name: { contains: searchQuery, mode: "insensitive" } } : {})
    },
    orderBy: { name: "asc" },
    take: searchQuery ? 20 : undefined,
    select: supplierSummarySelect
  });

  return rows.map(toSupplierSummary);
}

/**
 * What a supplier field may offer for a typed name no supplier has (#775): a new organization, or
 * the one that already has the name in another role. Null when there is nothing to offer: no name, a
 * supplier of that name, or the workspace's internal organization.
 */
export type SupplierToAdd = { name: string; organizationExists: boolean };

export async function findSupplierToAdd(input: {
  userId: string;
  workspaceId: string;
  name: string;
}): Promise<SupplierToAdd | null> {
  await authorizeWorkspacePermission({ ...input, permission: "organizations:write" });

  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) return null;

  const existing = await findOrganizationByName(input.workspaceId, name);
  if (!existing) return { name, organizationExists: false };
  if (existing.isInternal || existing.roles.some(({ role }) => role === ORGANIZATION_ROLE_SUPPLIER)) {
    return null;
  }
  return { name: existing.name, organizationExists: true };
}

/**
 * Makes the organization of this name a supplier, creating it when there is none (#775). An existing
 * one keeps its roles and defaults, so two people adding the same supplier at once share it.
 */
export async function addSupplierByName(input: {
  userId: string;
  workspaceId: string;
  name: string;
}): Promise<{ ok: true; supplier: SupplierSummary } | { ok: false; error: string }> {
  const { workspaceId, name } = input;
  await authorizeWorkspacePermission({ ...input, permission: "organizations:write" });

  if (!name.trim()) return { ok: false, error: "name_required" };
  if ((await findOrganizationByName(workspaceId, name))?.isInternal) {
    return { ok: false, error: "name_taken" };
  }

  const { id } = await ensureOrganizationWithRole({ workspaceId, name, role: ORGANIZATION_ROLE_SUPPLIER });
  const row = await workspaceDb(workspaceId).organization.findUniqueOrThrow({
    where: { id },
    select: supplierSummarySelect
  });
  return { ok: true, supplier: toSupplierSummary(row) };
}

function findOrganizationByName(workspaceId: string, name: string) {
  return workspaceDb(workspaceId).organization.findUnique({
    where: { workspaceId_normalizedName: { workspaceId, normalizedName: normalizeOrganizationName(name) } },
    select: { name: true, isInternal: true, roles: { select: { role: true } } }
  });
}

export async function getManufacturerSuggestionsForPartForm({
  userId,
  workspaceId,
  db = workspaceDb(workspaceId)
}: {
  userId: string;
  workspaceId: string;
  db?: Prisma.TransactionClient;
}) {
  await authorizeWorkspacePermission({
    userId,
    workspaceId,
    permission: "parts:read",
    db
  });

  return db.organization.findMany({
    where: {
      workspaceId,
      isInternal: false,
      roles: {
        some: {
          role: ORGANIZATION_ROLE_MANUFACTURER
        }
      }
    },
    orderBy: {
      name: "asc"
    },
    select: {
      id: true,
      name: true
    }
  });
}

export async function ensureInternalOrganizationForWorkspace({
  workspaceId,
  workspaceName
}: {
  workspaceId: string;
  workspaceName: string;
}): Promise<{ id: string }> {
  const existing = await workspaceDb(workspaceId).organization.findFirst({
    where: { workspaceId, isInternal: true },
    select: { id: true }
  });
  if (existing) return existing;

  const displayName = workspaceName.trim().replace(/\s+/g, " ") || "Internal";
  const normalizedName = normalizeOrganizationName(displayName);

  const org = await workspaceDb(workspaceId).organization.create({
    data: {
      workspaceId,
      name: displayName,
      normalizedName: `__internal__${normalizedName}`,
      isInternal: true,
      roles: { create: [{ role: ORGANIZATION_ROLE_MANUFACTURER }] }
    },
    select: { id: true }
  });

  return org;
}
