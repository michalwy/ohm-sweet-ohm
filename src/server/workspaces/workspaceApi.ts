import "server-only";

import type { Workspace } from "@/generated/prisma/client";
import { actorHasPermission, type UserActor } from "@/server/access-control/actor";
import type { EffectivePermissions } from "@/server/access-control/effectivePermissions";
import { implementOperation, implementUserOperation } from "@/server/api/execute";
import { API_TOKEN_PERMISSION_KEYS } from "@/server/api-tokens/apiTokenPermissions";
import { workspaceDb } from "@/server/db/prisma";
import { setWorkspaceActiveSupplierProvider } from "@/server/integrations/providerSettings";
import type { SupplierProviderKey } from "@/server/integrations/types";
import {
  getDisplayPreferencesForUser,
  updateDisplayPreferencesForUser
} from "@/server/user/displayPreferenceMutations";
import { applyStarterDictionaries } from "@/server/workspaces/applyStarterDictionaries";
import {
  archiveUserWorkspace,
  createWorkspaceWithPreset,
  getUserWorkspace,
  listUserWorkspaces,
  requireUserWorkspaceAdmin,
  restoreUserWorkspace
} from "@/server/workspaces/workspaceLifecycle";
import {
  archiveWorkspaceOperation,
  createWorkspaceOperation,
  getDisplayPreferencesOperation,
  getWorkspaceOperation,
  listWorkspacesOperation,
  loadStarterDictionariesOperation,
  restoreWorkspaceOperation,
  updateDisplayPreferencesOperation,
  updateWorkspaceSettingsOperation,
  whoamiOperation
} from "@/server/workspaces/workspaceOperations";
import {
  parseDefaultTaxRate,
  updateWorkspaceDefaultLocationForWorkspace,
  updateWorkspaceOrderingDefaultsForWorkspace,
  type PriceEntryMode
} from "@/server/workspaces/workspaceSettings";

/**
 * The permission keys an actor holds, expanded: `admin` (a session wildcard; never a token's) is
 * listed as every key it grants, so a caller sees what it may actually do.
 */
export function listActorPermissions(actor: { permissions: EffectivePermissions }) {
  return API_TOKEN_PERMISSION_KEYS.filter((key) => actorHasPermission(actor, key)).sort();
}

/**
 * Who the caller is and where it can act (#348): every workspace it reaches, with its permissions
 * in each. `workspace` and `permissions` describe the one a call without the `workspace` argument
 * acts in; when there is none, `permissions` is the connection's own set, before any role.
 */
export const whoamiImplementation = implementUserOperation(whoamiOperation, async (actor) => {
  const workspaces = await Promise.all(
    actor.reachableWorkspaces.map(async (workspace) => ({
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      permissions: listActorPermissions({ permissions: await actor.permissionsIn(workspace.id) })
    }))
  );
  const defaultWorkspace = actor.defaultWorkspace
    ? workspaces.find(({ id }) => id === actor.defaultWorkspace?.id) ?? null
    : null;

  return {
    user: { id: actor.user.id, name: actor.user.name, email: actor.user.email },
    workspace: defaultWorkspace
      ? { id: defaultWorkspace.id, name: defaultWorkspace.name, slug: defaultWorkspace.slug }
      : null,
    permissions: defaultWorkspace ? defaultWorkspace.permissions : listActorPermissions(actor),
    allWorkspaces: actor.reachesAllWorkspaces,
    workspaces
  };
});

type WorkspaceDetailsSource = Pick<
  Workspace,
  | "id"
  | "name"
  | "slug"
  | "primaryCurrency"
  | "defaultPriceEntryMode"
  | "defaultTaxRate"
  | "activeSupplierProvider"
  | "defaultLocationId"
  | "createdAt"
  | "updatedAt"
>;

function toWorkspaceDetails(workspace: WorkspaceDetailsSource) {
  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    primaryCurrency: workspace.primaryCurrency,
    defaultPriceEntryMode: workspace.defaultPriceEntryMode,
    defaultTaxRate: workspace.defaultTaxRate === null ? null : workspace.defaultTaxRate.toString(),
    activeSupplierProvider: workspace.activeSupplierProvider,
    defaultLocationId: workspace.defaultLocationId,
    createdAt: workspace.createdAt.toISOString(),
    updatedAt: workspace.updatedAt.toISOString()
  };
}

/** Reads the actor's own workspace; the actor already carries it, scoped and authorized. */
export const getWorkspaceImplementation = implementOperation(
  getWorkspaceOperation,
  async (actor) => toWorkspaceDetails(actor.workspace)
);

type UserWorkspaceSource = {
  id: string;
  name: string;
  slug: string;
  primaryCurrency: string;
  archivedAt: Date | null;
  deletionScheduledAt: Date | null;
  createdAt: Date;
};

async function toUserWorkspace(actor: UserActor, workspace: UserWorkspaceSource) {
  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    primaryCurrency: workspace.primaryCurrency,
    archivedAt: workspace.archivedAt?.toISOString() ?? null,
    deletionScheduledAt: workspace.deletionScheduledAt?.toISOString() ?? null,
    createdAt: workspace.createdAt.toISOString(),
    isTokenWorkspace: workspace.id === actor.defaultWorkspace?.id,
    permissions: listActorPermissions({ permissions: await actor.permissionsIn(workspace.id) })
  };
}

/**
 * A workspace outside what the caller may see does not exist for it (#348: a connected app's scope
 * is a hard boundary, the owner, 2026-12-16).
 */
function requireVisibleWorkspace(actor: UserActor, workspaceId: string) {
  if (actor.visibleWorkspaceIds !== null && !actor.visibleWorkspaceIds.includes(workspaceId)) {
    throw new Error("workspace-not-found");
  }
}

/*
 * The user's workspaces (#286). These act for the user, not in a workspace: a connected app sees
 * and acts on the workspaces of its scope only (#348); a personal API token still sees every
 * workspace of its user, as the workspace picker does, until #349. Archiving and restoring also
 * need the user's administrative role in the workspace acted on, read from their roles (a token
 * never holds `admin`). Archiving a workspace the caller acts in is allowed: it then stops reaching
 * it.
 */

export const listWorkspacesImplementation = implementUserOperation(
  listWorkspacesOperation,
  async (actor, input) => {
    const workspaces = (
      await listUserWorkspaces(actor.user.id, { includeArchived: input.includeArchived })
    ).filter(
      ({ id }) => actor.visibleWorkspaceIds === null || actor.visibleWorkspaceIds.includes(id)
    );

    return { items: await Promise.all(workspaces.map((workspace) => toUserWorkspace(actor, workspace))) };
  }
);

export const createWorkspaceImplementation = implementUserOperation(
  createWorkspaceOperation,
  async (actor, input) => {
    const name = input.name.trim();

    if (!name) {
      throw new Error("missing-name");
    }

    const workspace = await createWorkspaceWithPreset({
      userId: actor.user.id,
      name,
      primaryCurrency: input.primaryCurrency,
      preset: input.preset ?? "empty"
    });

    return toUserWorkspace(actor, await getUserWorkspace(actor.user.id, workspace.id));
  }
);

export const archiveWorkspaceImplementation = implementUserOperation(
  archiveWorkspaceOperation,
  async (actor, { id }) => {
    requireVisibleWorkspace(actor, id);
    await archiveUserWorkspace(actor.user.id, id);
    return toUserWorkspace(actor, await getUserWorkspace(actor.user.id, id));
  }
);

export const restoreWorkspaceImplementation = implementUserOperation(
  restoreWorkspaceOperation,
  async (actor, { id }) => {
    requireVisibleWorkspace(actor, id);
    await restoreUserWorkspace(actor.user.id, id);
    return toUserWorkspace(actor, await getUserWorkspace(actor.user.id, id));
  }
);

const supplierProviderKeys: Record<"DIGIKEY" | "MOUSER" | "TME", SupplierProviderKey> = {
  DIGIKEY: "digikey",
  MOUSER: "mouser",
  TME: "tme"
};

/**
 * Settings → Ordering, Settings → Inventory and the supplier choice of Settings → Integrations, for the token's
 * workspace. Every input is checked before anything is written, so a bad tax rate changes nothing.
 */
export const updateWorkspaceSettingsImplementation = implementOperation(
  updateWorkspaceSettingsOperation,
  async (actor, input) => {
    const workspace = actor.workspace;

    await requireUserWorkspaceAdmin(actor.user.id, workspace.id);

    const defaultTaxRate =
      input.defaultTaxRate === undefined
        ? workspace.defaultTaxRate
        : parseDefaultTaxRate(input.defaultTaxRate);

    // Validated before it is written, so an unknown location changes nothing either.
    if (input.defaultLocationId !== undefined) {
      await updateWorkspaceDefaultLocationForWorkspace(workspace.id, input.defaultLocationId);
    }

    if (input.defaultPriceEntryMode !== undefined || input.defaultTaxRate !== undefined) {
      await updateWorkspaceOrderingDefaultsForWorkspace(workspace.id, {
        defaultPriceEntryMode:
          input.defaultPriceEntryMode ?? (workspace.defaultPriceEntryMode as PriceEntryMode),
        defaultTaxRate
      });
    }

    if (input.activeSupplierProvider !== undefined) {
      await setWorkspaceActiveSupplierProvider({
        workspaceId: workspace.id,
        provider: supplierProviderKeys[input.activeSupplierProvider]
      });
    }

    return toWorkspaceDetails(
      await workspaceDb(actor.workspace.id).workspace.findUniqueOrThrow({ where: { id: workspace.id } })
    );
  }
);

export const loadStarterDictionariesImplementation = implementOperation(
  loadStarterDictionariesOperation,
  async (actor) => {
    await requireUserWorkspaceAdmin(actor.user.id, actor.workspace.id);
    return applyStarterDictionaries(workspaceDb(actor.workspace.id), actor.workspace.id);
  }
);

/** The user's own display preferences; they are not the workspace's, and apply in every one. */
export const getDisplayPreferencesImplementation = implementUserOperation(
  getDisplayPreferencesOperation,
  async (actor) => getDisplayPreferencesForUser(actor.user.id)
);

export const updateDisplayPreferencesImplementation = implementUserOperation(
  updateDisplayPreferencesOperation,
  async (actor, input) => updateDisplayPreferencesForUser(actor.user.id, input)
);
