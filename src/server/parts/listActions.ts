"use server";

import { actorHasPermission } from "@/server/access-control/actor";
import { resolveWorkspaceActor } from "@/server/auth/currentActor";
import {
  getPartsListPage,
  type PartsListPageInput
} from "@/server/parts/getParts";
import type { PartsListItem } from "@/server/parts/getParts";
import { getUnreadablePartFigures, type PartFigure } from "@/server/parts/partFigurePermissions";
import type { ListPage } from "@/server/pagination";
import {
  getPartCategories,
  type PartCategoryListItem
} from "@/server/parts/categories";
import { getManufacturerSuggestionsForPartForm } from "@/server/organizations/organizations";

export type PartsListFilterDataResult =
  | {
      ok: true;
      categories: PartCategoryListItem[];
      manufacturerNames: string[];
      /** The columns that this person gets no figures for. */
      unreadableFigures: PartFigure[];
    }
  | { ok: false; error: string };

export async function getPartsListFilterDataForWorkspace(input: {
  workspaceSlug: string;
}): Promise<PartsListFilterDataResult> {
  try {
    const context = await resolveWorkspaceActor({
      kind: "session",
      workspaceSlug: input.workspaceSlug
    });

    if (!context || !actorHasPermission(context, "parts:read")) {
      return { ok: false, error: "database-unavailable" };
    }

    const [categories, manufacturers] = await Promise.all([
      getPartCategories(context.workspace.id),
      getManufacturerSuggestionsForPartForm({
        userId: context.user.id,
        workspaceId: context.workspace.id
      })
    ]);

    return {
      ok: true,
      categories,
      manufacturerNames: manufacturers.map((m) => m.name),
      unreadableFigures: getUnreadablePartFigures(context)
    };
  } catch {
    return { ok: false, error: "database-unavailable" };
  }
}

export type PartsListPageActionResult =
  | {
      ok: true;
      page: ListPage<PartsListItem>;
    }
  | {
      ok: false;
      error: string;
    };

export async function getPartsListPageForWorkspace(input: {
  workspaceSlug: string;
} & PartsListPageInput): Promise<PartsListPageActionResult> {
  try {
    const context = await resolveWorkspaceActor({
      kind: "session",
      workspaceSlug: input.workspaceSlug
    });

    if (!context || !actorHasPermission(context, "parts:read")) {
      return {
        ok: false,
        error: "database-unavailable"
      };
    }

    return {
      ok: true,
      page: await getPartsListPage(context, input)
    };
  } catch {
    return {
      ok: false,
      error: "database-unavailable"
    };
  }
}
