import "server-only";

import { randomBytes } from "crypto";

import { Prisma } from "@/generated/prisma/client";

import {
  defaultWorkspaceRoles,
  OWNER_ROLE_NAME,
  permissionDescriptions,
  PERMISSIONS
} from "@/server/access-control/permissions";
import { prisma, workspaceDb } from "@/server/db/prisma";
import { ensureDefaultUnitsForWorkspace } from "@/server/units/defaultUnits";
import { countUse } from "@/server/telemetry/usage";

type CreateWorkspaceInput = {
  /** The workspace's id, made by the caller: the transaction acts for it before its row exists. */
  id: string;
  name: string;
  slug: string;
  primaryCurrency: string;
};

const SLUG_ATTEMPTS = 10;

/**
 * An id for a new workspace, in the shape of the ids the database client makes for every other
 * row. The app makes this one itself because the creating transaction has to act for the workspace
 * (#554): the database accepts a workspace's rows only from a session that does, the row of the
 * workspace itself included.
 */
export function newWorkspaceId() {
  let value = BigInt(`0x${randomBytes(16).toString("hex")}`).toString(36);

  while (value.length < 24) {
    value = `0${value}`;
  }

  return `c${value.slice(-24)}`;
}

/** True when a write was refused because another workspace already has that address. */
export function isWorkspaceSlugConflict(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002" &&
    JSON.stringify(error.meta ?? {}).includes("slug")
  );
}

/**
 * Creates a workspace owned by the user, at an address made from its name. When another workspace
 * has that address already, the creation is tried again with a random ending. The other workspaces
 * are not searched first: a session that acts for the new workspace cannot see them (#554), and the
 * unique index is what decides in any case.
 */
export async function createWorkspaceForOwner(input: {
  userId: string;
  name: string;
  primaryCurrency: string;
}) {
  const baseSlug = slugifyWorkspaceName(input.name);
  let slug = baseSlug;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await createOwnedWorkspace({ ...input, slug });
    } catch (error) {
      if (!isWorkspaceSlugConflict(error)) {
        throw error;
      }

      if (attempt >= SLUG_ATTEMPTS) {
        throw new Error("workspace-slug-unavailable");
      }

      slug = `${baseSlug}-${createSlugSuffix()}`;
    }
  }
}

/**
 * Creates a workspace under `slug` with its default roles and the user as its owner, in one
 * transaction that acts for the new workspace. The slug is the caller's: generated from the name
 * (local mode) or fixed by the provider's grant (external mode, ADR 0045 § 6).
 *
 * `first` runs in the same transaction before anything is created: what has to stand or fall with
 * the workspace, such as recording a grant as spent.
 */
export async function createOwnedWorkspace(
  input: { userId: string; name: string; slug: string; primaryCurrency: string },
  first?: (tx: Prisma.TransactionClient) => Promise<unknown>
) {
  const id = newWorkspaceId();

  const workspace = await workspaceDb(id).$transaction(async (tx) => {
    await first?.(tx);

    return createOwnedWorkspaceTx(tx, { ...input, id });
  });

  countUse("workspace_created", { workspaceId: id, work: id });

  return workspace;
}

async function createOwnedWorkspaceTx(
  tx: Prisma.TransactionClient,
  input: { id: string; userId: string; name: string; slug: string; primaryCurrency: string }
) {
  const workspace = await createWorkspaceWithDefaultRolesTx(tx, {
    id: input.id,
    name: input.name,
    slug: input.slug,
    primaryCurrency: input.primaryCurrency
  });
  const ownerRole = await tx.role.findUniqueOrThrow({
    where: {
      workspaceId_name: {
        workspaceId: workspace.id,
        name: OWNER_ROLE_NAME
      }
    },
    select: {
      id: true
    }
  });
  const member = await tx.workspaceMember.create({
    data: {
      userId: input.userId,
      workspaceId: workspace.id
    },
    select: {
      id: true
    }
  });

  await tx.workspaceMemberRole.create({
    data: {
      workspaceMemberId: member.id,
      roleId: ownerRole.id
    }
  });

  return workspace;
}

/** The workspace's row, its default roles and units, in a transaction that acts for `input.id`. */
async function createWorkspaceWithDefaultRolesTx(tx: Prisma.TransactionClient, input: CreateWorkspaceInput) {
  const workspace = await tx.workspace.create({
    data: {
      id: input.id,
      name: input.name,
      slug: input.slug,
      primaryCurrency: input.primaryCurrency
    }
  });

  await ensurePermissions(tx);

  for (const role of defaultWorkspaceRoles) {
    await tx.role.create({
      data: {
        workspaceId: workspace.id,
        name: role.name,
        isSystem: true,
        permissions: {
          create: role.permissions.map((permissionKey) => ({
            permissionKey
          }))
        }
      }
    });
  }

  await ensureDefaultUnitsForWorkspace(tx, workspace.id);

  return workspace;
}

export async function ensurePermissions(tx: Pick<Prisma.TransactionClient, "permission"> = prisma) {
  for (const permission of PERMISSIONS) {
    await tx.permission.upsert({
      where: { key: permission },
      update: {
        description: permissionDescriptions[permission]
      },
      create: {
        key: permission,
        description: permissionDescriptions[permission]
      }
    });
  }
}

function slugifyWorkspaceName(name: string) {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

  return slug || "workspace";
}

function createSlugSuffix() {
  return randomBytes(4).toString("base64url").toLowerCase().slice(0, 6);
}
