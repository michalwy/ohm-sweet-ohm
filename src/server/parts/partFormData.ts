import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { actorHasPermission, type WorkspaceActor } from "@/server/access-control/actor";
import { readWorkspace } from "@/server/db/prisma";
import { getStorageLocations } from "@/server/inventory/locationMutations";
import { getManufacturerSuggestionsForPartForm } from "@/server/organizations/organizations";
import {
  getEffectiveAttributesByCategoryId,
  getEffectiveWorkspaceAttributes
} from "@/server/parts/attributes";
import { getWorkspaceAttributes } from "@/server/parts/attributeMutations";
import { getPartCategoriesForPartForm } from "@/server/parts/categories";
import { getUnitsForWorkspace } from "@/server/units/getUnits";

/**
 * What the dialogs of the parts page choose from. Two groups of reads side by side, each in one
 * transaction (#579); what the person may not read is empty.
 */
export async function getPartFormData(actor: WorkspaceActor) {
  const workspaceId = actor.workspace.id;
  const [choices, attributesByCategoryId] = await Promise.all([
    readWorkspace(workspaceId, async (db) => ({
      partCategories: await orNothing(getPartCategoriesForPartForm(actor, db)),
      manufacturerSuggestions: await orNothing(
        getManufacturerSuggestionsForPartForm({ userId: actor.user.id, workspaceId, db })
      ),
      units: await getUnitsForWorkspace(workspaceId, db),
      locations: actorHasPermission(actor, "locations:read") ? await getStorageLocations(workspaceId, db) : [],
      ...(await readAttributes(workspaceId, db))
    })),
    getEffectiveAttributesByCategoryId({ workspaceId })
  ]);

  return {
    ...choices,
    categoryAttributesByCategoryId: Object.fromEntries(
      choices.partCategories.map((category) => [
        category.id,
        (category.isAssignable && attributesByCategoryId.get(category.id)) || []
      ])
    )
  };
}

async function readAttributes(workspaceId: string, db: Prisma.TransactionClient) {
  const workspaceAttributes = await getWorkspaceAttributes(workspaceId, db);
  const everywhere = await getEffectiveWorkspaceAttributes({ workspaceId, db });

  return {
    workspaceAttributes,
    globalWorkspaceAttributesForMatching: everywhere.map(({ attribute }) => ({
      id: attribute.id,
      name: attribute.name,
      description: attribute.description,
      type: attribute.type,
      baseUnitSymbol: attribute.baseUnitSymbol,
      displayUnitSymbol: attribute.displayUnitSymbol,
      allowsSeveralOptions: attribute.allowsSeveralOptions,
      choiceOptions: attribute.choiceOptions
    }))
  };
}

/** A refused permission leaves the list empty; anything else is a failure of the whole group. */
async function orNothing<T>(rows: Promise<T[]>): Promise<T[]> {
  try {
    return await rows;
  } catch (error) {
    if (error instanceof Error && error.message === "workspace-permission-denied") {
      return [];
    }

    throw error;
  }
}
