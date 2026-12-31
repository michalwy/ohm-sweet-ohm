import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { requireActorPermission, type WorkspaceActor } from "@/server/access-control/actor";
import { isPartLifecycleStatus, type PartLifecycleStatus } from "@/lib/partLifecycle";
import type { InputIssue } from "@/server/api/operations";
import { workspaceDb } from "@/server/db/prisma";
import { lockPartsInIdOrder } from "@/server/inventory/partLocks";
import { couldUndoBringBackFraction } from "@/server/parts/fractionalReceipts";
import { parseDecimalInput } from "@/server/numbers";
import { learnSupplierMatching, type SupplierValueMapping } from "@/server/integrations/matchingLearning";
import type { SupplierProviderKey } from "@/server/integrations/types";
import {
  ensureOrganizationWithRole,
  normalizeOrganizationName,
  ORGANIZATION_ROLE_MANUFACTURER
} from "@/server/organizations/organizations";
import {
  getEffectivePartCategoryAttributes,
  type EffectiveCategoryAttribute
} from "@/server/parts/attributes";
import { findChoiceOptions, parseAttributeValue } from "@/server/parts/attributeValues";
import { updatePartValueSortNumber } from "@/server/parts/partValueSort";
import { getUnitChangeUses, UnitChangeNotConfirmedError } from "@/server/parts/unitChange";
import { countUse } from "@/server/telemetry/usage";

/**
 * Creating, changing and deleting a part, for an actor (#277). The one domain code behind the parts
 * dialog's server actions (`createPart.ts`) and the API's `create_part`, `update_part` and
 * `delete_part` (`partsApi.ts`). Kept out of the `"use server"` module so these functions are not
 * themselves callable from the browser (#295).
 *
 * Every read and write is scoped to `actor.workspace.id`. Failures throw `Error("<kebab-code>")`:
 * `part-not-found`, `duplicate-part`, `part-in-use` (a `PartInUseError`, whose details offer
 * archiving), `invalid-unit`, `invalid-category`,
 * `secondary-without-primary`, `duplicate-categories`, `invalid-default-location`,
 * `part-has-fractional-stock` (a part holding a fractional quantity cannot stop being divisible),
 * `part-pinned-by-fractional-bom-line` (nor a part a BOM line pins with a fractional amount, #504),
 * `invalid-minimum-stock` (not a number, negative, or a fraction for a part that is not divisible),
 * `invalid-lifecycle-status`,
 * `invalid-replacement-part` (not a part of the workspace), `part-replacement-loop` (the part would
 * replace itself, directly or through a chain, #629),
 * `invalid-attribute-value` (an `InvalidAttributeValueError`, which names every refused value),
 * `invalid-attribute`; anything else is unexpected and rethrown as it is.
 *
 * Part attribute values survive category changes (`docs/agents/inventory.md`): only attributes
 * effective for the part's categories are ever written or cleared, so a value of an attribute that
 * stops being effective stays stored and comes back when the attribute does.
 */

export type PartFields = {
  unitId: string;
  catalogNumber: string;
  description: string | null;
  manufacturerName: string;
  primaryCategoryId: string | null;
  secondaryCategoryId: string | null;
  defaultLocationId: string | null;
  /**
   * Whether the part takes fractional quantities (#418). Left out (`undefined` or `null`) on
   * create, it comes from the unit's `allowsFraction`; on update the part keeps its setting.
   */
  divisible?: boolean | null;
  /**
   * The minimum stock (#415), as a decimal string; `null` or an empty string means none. Left out
   * (`undefined`), a new part has none and a changed part keeps its own.
   */
  minimumStock?: string | null;
  /**
   * The lifecycle status (#628), one of `PART_LIFECYCLE_STATUSES`; `null` means unknown. Left out
   * (`undefined`), a new part's is unknown and a changed part keeps its own.
   */
  lifecycleStatus?: string | null;
  /**
   * The part that replaces this one (#629), a part of the workspace; `null` means none. Left out
   * (`undefined`), a new part has none and a changed part keeps its own.
   */
  replacedById?: string | null;
};

/**
 * Submitted attribute values, by attribute id; an empty string or list clears the value. A list is for
 * a choice attribute that allows several options (#762), one label each; a text is one value, never
 * divided. A list of one is that value, whatever the attribute.
 *
 * Only the attributes in the map change, the others keep their values. An id that is not effective for
 * the part's categories is:
 *
 * - ignored in `"form"` (the parts dialog). The dialog sends every attribute it shows, an emptied one
 *   as an empty string; one it does not send was created after its page was opened (#768);
 * - refused with `invalid-attribute` in `"patch"` (the API).
 */
export type PartAttributeValuesInput = {
  values: Map<string, string | string[]>;
  mode: "form" | "patch";
};

export type SupplierMatchingPayload = {
  mode: "create-from-suggestion";
  provider: SupplierProviderKey;
  sourceCategoryKey: string;
  sourceManufacturerKey: string;
  targetCategoryId: string | null;
  attributeMappings: Array<{
    sourceAttributeKey: string;
    targetAttributeId: string;
  }>;
  /** Supplier attributes marked "ignore" (#509), so they are not asked about again. */
  ignoredSourceAttributeKeys?: string[];
  /** Options chosen for supplier values that matched none (#695), remembered if the part is saved with them. */
  valueMappings?: SupplierValueMapping[];
};

export async function createPartForActor(
  actor: WorkspaceActor,
  input: PartFields & {
    attributeValues: PartAttributeValuesInput;
    supplierMatching?: SupplierMatchingPayload | null;
    /** The supplier whose data the part was made from, when that is known without a matching. */
    supplier?: SupplierProviderKey;
  }
): Promise<{ id: string }> {
  requireActorPermission(actor, "parts:write");

  const workspaceId = actor.workspace.id;
  const { divisible, minimumStock, lifecycleStatus, attributeValueWrites } = await validateNewPart(
    workspaceId,
    input
  );
  const manufacturer = await ensureOrganizationWithRole({
    workspaceId,
    name: input.manufacturerName,
    role: ORGANIZATION_ROLE_MANUFACTURER
  });
  const supplierMatching = input.supplierMatching ?? null;
  const replacedById = input.replacedById ?? null;

  try {
    const created = await workspaceDb(workspaceId).$transaction(async (tx) => {
      if (replacedById) {
        await assertReplacementAllowed({ tx, workspaceId, partId: null, replacedById });
      }

      const part = await tx.part.create({
        data: {
          workspaceId,
          unitId: input.unitId,
          catalogNumber: input.catalogNumber,
          description: input.description,
          manufacturerId: manufacturer.id,
          primaryCategoryId: input.primaryCategoryId,
          secondaryCategoryId: input.secondaryCategoryId,
          defaultLocationId: input.defaultLocationId,
          divisible,
          minimumStock,
          lifecycleStatus,
          replacedById
        },
        select: { id: true }
      });

      await syncPartAttributeValues({ tx, workspaceId, partId: part.id, attributeValueWrites });
      await updatePartValueSortNumber({
        tx,
        workspaceId,
        partId: part.id,
        primaryCategoryId: input.primaryCategoryId
      });

      if (supplierMatching) {
        await learnSupplierMatching({
          tx,
          workspaceId,
          provider: supplierMatching.provider,
          sourceCategoryKey: supplierMatching.sourceCategoryKey,
          targetCategoryId: supplierMatching.targetCategoryId,
          attributeMappings: supplierMatching.attributeMappings,
          ignoredSourceAttributeKeys: supplierMatching.ignoredSourceAttributeKeys,
          valueMappings: supplierMatching.valueMappings,
          savedOptionIds: attributeValueWrites.flatMap(({ data, furtherOptionIds }) => [
            ...(data?.choiceOptionId ? [data.choiceOptionId] : []),
            ...furtherOptionIds
          ]),
          sourceManufacturerKey: supplierMatching.sourceManufacturerKey,
          targetManufacturerId: manufacturer.id
        });
      }

      return part;
    });

    countUse("part_created", {
      workspaceId,
      work: created.id,
      source: input.supplier ?? supplierMatching?.provider ?? "by_hand"
    });

    return created;
  } catch (error) {
    throw toPartWriteError(error);
  }
}

/**
 * Refuses what `createPartForActor` would refuse for the same input, with the same error, and
 * writes nothing: a dry run (#624). The duplicate comes last, as it does when the row is written.
 */
export async function assertPartCanBeCreated(
  actor: WorkspaceActor,
  input: Omit<PartFields, "replacedById"> & { attributeValues: PartAttributeValuesInput }
): Promise<void> {
  requireActorPermission(actor, "parts:write");

  const workspaceId = actor.workspace.id;

  await validateNewPart(workspaceId, input);

  const existing = await workspaceDb(workspaceId).part.findFirst({
    where: {
      workspaceId,
      catalogNumber: input.catalogNumber,
      manufacturer: {
        normalizedName: normalizeOrganizationName(input.manufacturerName.trim().replace(/\s+/g, " "))
      }
    },
    select: { id: true }
  });

  if (existing) {
    throw new Error("duplicate-part");
  }
}

/** Every check of a new part's fields, and what they are stored as. Reads only. */
async function validateNewPart(
  workspaceId: string,
  input: PartFields & { attributeValues: PartAttributeValuesInput }
) {
  await validatePartCategoryAssignment({
    workspaceId,
    primaryCategoryId: input.primaryCategoryId,
    secondaryCategoryId: input.secondaryCategoryId
  });
  const unit = await validatePartUnit({ workspaceId, unitId: input.unitId });
  const divisible = input.divisible ?? unit.allowsFraction;
  const minimumStock = parseMinimumStock(input.minimumStock, divisible);
  const lifecycleStatus = parseLifecycleStatus(input.lifecycleStatus);

  const attributeValueWrites = await getAttributeValueWrites({
    workspaceId,
    primaryCategoryId: input.primaryCategoryId,
    secondaryCategoryId: input.secondaryCategoryId,
    attributeValues: input.attributeValues
  });

  await validateDefaultLocation({ workspaceId, defaultLocationId: input.defaultLocationId });

  return { divisible, minimumStock, lifecycleStatus, attributeValueWrites };
}

/**
 * Changes a part. A field left `undefined` keeps its current value and is not validated again (so
 * a part whose default location was archived since can still have its description changed); the
 * parts dialog always sends every field.
 *
 * Another unit converts nothing: 100 pieces become 100 metres. For a part that has stock, or whose
 * numbers stand somewhere else that is still used (`getUnitChangeUses`), that must be confirmed
 * (`confirmUnitChange`), else it is refused with `unit-change-not-confirmed` (the owner, 2026-12-25,
 * #709, and 2026-12-30, #747: allowed with a warning).
 */
export async function updatePartForActor(
  actor: WorkspaceActor,
  input: { id: string } & Partial<PartFields> & {
    attributeValues: PartAttributeValuesInput;
    /** Archives (true) or unarchives (false) the part (#410); `undefined` leaves it as it is. */
    isArchived?: boolean;
    /** Changes the unit of a part whose numbers stay the same (#709, #747). */
    confirmUnitChange?: boolean;
  }
): Promise<{ id: string }> {
  requireActorPermission(actor, "parts:write");

  const workspaceId = actor.workspace.id;
  const current = await workspaceDb(workspaceId).part.findFirst({
    where: { id: input.id, workspaceId },
    select: {
      unitId: true,
      unit: { select: { symbol: true } },
      currentStock: true,
      catalogNumber: true,
      description: true,
      manufacturer: { select: { name: true } },
      primaryCategoryId: true,
      secondaryCategoryId: true,
      defaultLocationId: true,
      divisible: true,
      minimumStock: true
    }
  });

  if (!current) {
    throw new Error("part-not-found");
  }

  const divisible = typeof input.divisible === "boolean" ? input.divisible : current.divisible;
  const minimumStock =
    input.minimumStock !== undefined
      ? parseMinimumStock(input.minimumStock, divisible)
      : parseMinimumStock(current.minimumStock?.toString() ?? null, divisible);

  const lifecycleStatus = parseLifecycleStatus(input.lifecycleStatus);

  const categoriesChanged =
    input.primaryCategoryId !== undefined || input.secondaryCategoryId !== undefined;
  const primaryCategoryId =
    input.primaryCategoryId !== undefined ? input.primaryCategoryId : current.primaryCategoryId;
  const secondaryCategoryId =
    input.secondaryCategoryId !== undefined
      ? input.secondaryCategoryId
      : current.secondaryCategoryId;

  if (categoriesChanged) {
    await validatePartCategoryAssignment({ workspaceId, primaryCategoryId, secondaryCategoryId });
  }

  if (input.unitId !== undefined) {
    const unit = await validatePartUnit({ workspaceId, unitId: input.unitId });

    if (input.unitId !== current.unitId && !input.confirmUnitChange) {
      const uses = await getUnitChangeUses(actor, input.id);
      // A minimum changed in the same call is meant in the new unit already.
      const keptMinimum =
        minimumStock && !minimumStock.isZero() && current.minimumStock?.equals(minimumStock)
          ? minimumStock.toFixed()
          : null;

      if (!current.currentStock.isZero() || keptMinimum || uses.length > 0) {
        throw new UnitChangeNotConfirmedError({
          stock: current.currentStock.toFixed(),
          unit: current.unit.symbol,
          newUnit: unit.symbol,
          minimumStock: keptMinimum,
          uses
        });
      }
    }
  }

  const attributeValueWrites = await getAttributeValueWrites({
    workspaceId,
    primaryCategoryId,
    secondaryCategoryId,
    attributeValues: input.attributeValues
  });

  if (input.defaultLocationId !== undefined) {
    await validateDefaultLocation({ workspaceId, defaultLocationId: input.defaultLocationId });
  }

  const manufacturerName = input.manufacturerName ?? current.manufacturer.name;
  const manufacturer = await ensureOrganizationWithRole({
    workspaceId,
    name: manufacturerName,
    role: ORGANIZATION_ROLE_MANUFACTURER
  });

  try {
    const updated = await workspaceDb(workspaceId).$transaction(async (tx) => {
      if (input.replacedById) {
        await assertReplacementAllowed({
          tx,
          workspaceId,
          partId: input.id,
          replacedById: input.replacedById
        });
      }

      if (input.divisible === false) {
        await assertCanStopBeingDivisible({ tx, workspaceId, partId: input.id });
      }

      const result = await tx.part.updateMany({
        where: { id: input.id, workspaceId },
        data: {
          unitId: input.unitId ?? current.unitId,
          catalogNumber: input.catalogNumber ?? current.catalogNumber,
          description: input.description !== undefined ? input.description : current.description,
          manufacturerId: manufacturer.id,
          primaryCategoryId,
          secondaryCategoryId,
          defaultLocationId:
            input.defaultLocationId !== undefined
              ? input.defaultLocationId
              : current.defaultLocationId,
          ...(typeof input.divisible === "boolean" ? { divisible: input.divisible } : {}),
          ...(input.minimumStock !== undefined ? { minimumStock } : {}),
          ...(input.lifecycleStatus !== undefined ? { lifecycleStatus } : {}),
          ...(input.replacedById !== undefined ? { replacedById: input.replacedById } : {}),
          ...(input.isArchived !== undefined ? { isArchived: input.isArchived } : {})
        }
      });

      if (result.count > 0) {
        await syncPartAttributeValues({ tx, workspaceId, partId: input.id, attributeValueWrites });
        await updatePartValueSortNumber({ tx, workspaceId, partId: input.id, primaryCategoryId });
      }

      return result.count > 0;
    });

    if (!updated) {
      throw new Error("part-not-found");
    }
  } catch (error) {
    throw toPartWriteError(error);
  }

  return { id: input.id };
}

/**
 * A minimum stock as stored (#415): `null` for none (null, undefined or blank), otherwise a number
 * of 0 or more, whole unless the part is divisible; anything else is `invalid-minimum-stock`.
 */
function parseMinimumStock(raw: string | null | undefined, divisible: boolean) {
  const text = raw?.trim();

  if (!text) {
    return null;
  }

  // A plain decimal only (#456).
  const value = parseDecimalInput(text, "invalid-minimum-stock");

  if (value.isNegative() || (!divisible && !value.isInteger())) {
    throw new Error("invalid-minimum-stock");
  }

  return value;
}

/** A lifecycle status as stored (#628): `null` for unknown; anything not in the list is refused. */
function parseLifecycleStatus(raw: string | null | undefined): PartLifecycleStatus | null {
  if (!raw) {
    return null;
  }

  if (!isPartLifecycleStatus(raw)) {
    throw new Error("invalid-lifecycle-status");
  }

  return raw;
}

/**
 * Whether a part may be recorded as replaced by another (#629): that one is a part of the workspace
 * (`invalid-replacement-part`), and following the replacements from it never comes back to the part
 * (`part-replacement-loop`). Replacements are written one at a time in a workspace, held until the
 * transaction ends, so two changes made at once cannot close a loop between them. `partId` is null
 * for a part being created, which nothing refers to yet.
 */
async function assertReplacementAllowed({
  tx,
  workspaceId,
  partId,
  replacedById
}: {
  tx: Prisma.TransactionClient;
  workspaceId: string;
  partId: string | null;
  replacedById: string;
}) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`part-replacement:${workspaceId}`}, 0))`;

  // UNION drops a part already met, so the walk ends even if the stored parts held a loop.
  const chain = await tx.$queryRaw<Array<{ id: string }>>`
    WITH RECURSIVE chain AS (
      SELECT "id", "replacedById" FROM "Part"
      WHERE "id" = ${replacedById} AND "workspaceId" = ${workspaceId}
      UNION
      SELECT p."id", p."replacedById" FROM "Part" p
      JOIN chain ON p."id" = chain."replacedById"
      WHERE p."workspaceId" = ${workspaceId}
    )
    SELECT "id" FROM chain
  `;

  if (chain.length === 0) {
    throw new Error("invalid-replacement-part");
  }

  if (chain.some((part) => part.id === partId)) {
    throw new Error("part-replacement-loop");
  }
}

/**
 * Archives or unarchives a part (#410). An archived part is hidden from the parts list, search and
 * pickers; its stock, movement history and every record that refers to it stay as they are, and it
 * can still be opened by its id. A part with stock may be archived too.
 */
export async function setPartArchivedForActor(
  actor: WorkspaceActor,
  id: string,
  isArchived: boolean
): Promise<{ id: string }> {
  requireActorPermission(actor, "parts:write");

  const result = await workspaceDb(actor.workspace.id).part.updateMany({
    where: { id, workspaceId: actor.workspace.id },
    data: { isArchived }
  });

  if (result.count === 0) {
    throw new Error("part-not-found");
  }

  return { id };
}

/**
 * A part that cannot be deleted (`part-in-use`, #410). Its details say why and offer archiving,
 * which keeps the part and its history and hides it from lists and search.
 */
export class PartInUseError extends Error {
  readonly reason: "stock-or-history" | "referenced";

  constructor(reason: "stock-or-history" | "referenced") {
    super("part-in-use");
    this.reason = reason;
  }

  /** Passed on by the API, so a caller learns why and what to do instead. */
  get details(): Record<string, string> {
    return {
      reason: this.reason,
      suggestion:
        this.reason === "stock-or-history"
          ? "The part has stock or stock movement history, which deleting would lose. Archive it instead: an archived part is hidden from lists and search and keeps its history."
          : "Purchase orders, shopping lists, designs or builds still refer to the part. Archive it instead: an archived part is hidden from lists and search and keeps its history."
    };
  }
}

/** What stands in the way of deleting a part: its stock and history, and the records that refer to it. */
const deletionCheckSelect = {
  currentStock: true,
  _count: {
    select: {
      inventoryEntries: true,
      locationStock: true,
      shoppingListItems: true,
      purchaseOrderItems: true,
      buildLineAllocations: true,
      buildDesignatorAssignments: true,
      pinnedByBomLineItems: true
    }
  },
  assembledByDesign: { select: { id: true } },
  variantOfDesign: { select: { id: true } }
} satisfies Prisma.PartSelect;

/** Why a part cannot be deleted (#410, #696), or null when nothing stands in the way. */
function getDeletionRefusal({
  currentStock,
  _count: { inventoryEntries, locationStock, ...references },
  assembledByDesign,
  variantOfDesign
}: Prisma.PartGetPayload<{ select: typeof deletionCheckSelect }>): PartInUseError["reason"] | null {
  if (!currentStock.isZero() || inventoryEntries > 0 || locationStock > 0) {
    return "stock-or-history";
  }

  return assembledByDesign || variantOfDesign || Object.values(references).some((count) => count > 0) ? "referenced" : null;
}

/**
 * Deletes a part with its attribute values (#410). A part with stock or any stock movement history
 * is refused with `part-in-use` (reason `stock-or-history`): it can only be archived. So is a part
 * that purchase orders, shopping lists, designs or builds refer to (reason `referenced`), a BOM line
 * pinned to it included (#696).
 *
 * The part's row is locked first: a record that refers to it, saved at the same moment, is either
 * seen by the check or cannot be saved. The database refuses the deletion for most of them as well
 * (RESTRICT), but not for a BOM line, whose pin it would clear.
 */
export async function deletePartForActor(actor: WorkspaceActor, id: string): Promise<{ id: string }> {
  requireActorPermission(actor, "parts:write");

  const workspaceId = actor.workspace.id;

  try {
    await workspaceDb(workspaceId).$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Part" WHERE "id" = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;

      const part = await tx.part.findFirst({ where: { id, workspaceId }, select: deletionCheckSelect });

      if (!part) {
        throw new Error("part-not-found");
      }

      const refusal = getDeletionRefusal(part);

      if (refusal) {
        throw new PartInUseError(refusal);
      }

      await tx.part.deleteMany({ where: { id, workspaceId } });
    });
  } catch (error) {
    throw toPartWriteError(error);
  }

  return { id };
}

/** What deleting one part would come to, as far as can be told before it is tried (#687). */
export type PartDeletionPreview = {
  id: string;
  /** Null for an id that is no part of the workspace. */
  part: { manufacturerName: string; catalogNumber: string; stock: string; unitSymbol: string } | null;
  /** Why `deletePartForActor` would refuse it; null when nothing known stands in its way. */
  refusal: "not-found" | PartInUseError["reason"] | null;
};

/**
 * The parts a call wants deleted, in the order given, each with what the user needs to recognise it
 * and whether it can be deleted (#687). It only informs the question put to the user: the deletion
 * itself checks every part again.
 */
export async function previewPartDeletions(
  actor: WorkspaceActor,
  ids: readonly string[]
): Promise<PartDeletionPreview[]> {
  requireActorPermission(actor, "parts:write");

  const workspaceId = actor.workspace.id;
  const uniqueIds = [...new Set(ids)];
  const parts = await workspaceDb(workspaceId).part.findMany({
    where: { id: { in: uniqueIds }, workspaceId },
    select: {
      id: true,
      catalogNumber: true,
      manufacturer: { select: { name: true } },
      unit: { select: { symbol: true } },
      ...deletionCheckSelect
    }
  });
  const partsById = new Map(parts.map((part) => [part.id, part]));

  return uniqueIds.map((id) => {
    const part = partsById.get(id);

    if (!part) {
      return { id, part: null, refusal: "not-found" };
    }

    return {
      id,
      part: {
        manufacturerName: part.manufacturer.name,
        catalogNumber: part.catalogNumber,
        stock: part.currentStock.toString(),
        unitSymbol: part.unit.symbol
      },
      refusal: getDeletionRefusal(part)
    };
  });
}

function toPartWriteError(error: unknown) {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") {
      return new Error("duplicate-part");
    }

    if (error.code === "P2003") {
      return new PartInUseError(
        referencesStockOrHistory(`${error.message} ${JSON.stringify(error.meta ?? {})}`)
          ? "stock-or-history"
          : "referenced"
      );
    }
  }

  return error;
}

/** Whether a foreign-key violation came from the part's movements or per-location stock. */
function referencesStockOrHistory(message: string) {
  return message.includes("InventoryEntry") || message.includes("PartLocationStock");
}

async function validatePartCategoryAssignment({
  workspaceId,
  primaryCategoryId,
  secondaryCategoryId
}: {
  workspaceId: string;
  primaryCategoryId: string | null;
  secondaryCategoryId: string | null;
}) {
  if (secondaryCategoryId && !primaryCategoryId) {
    throw new Error("secondary-without-primary");
  }

  if (primaryCategoryId && secondaryCategoryId && primaryCategoryId === secondaryCategoryId) {
    throw new Error("duplicate-categories");
  }

  const categoryIds = [primaryCategoryId, secondaryCategoryId].filter(
    (categoryId): categoryId is string => Boolean(categoryId)
  );

  if (categoryIds.length === 0) {
    return;
  }

  const assignableCategories = await workspaceDb(workspaceId).partCategory.findMany({
    where: { id: { in: categoryIds }, workspaceId, isAssignable: true },
    select: { id: true }
  });

  if (assignableCategories.length !== categoryIds.length) {
    throw new Error("invalid-category");
  }
}

async function validatePartUnit({ workspaceId, unitId }: { workspaceId: string; unitId: string }) {
  const unit = await workspaceDb(workspaceId).unit.findFirst({
    where: { id: unitId, workspaceId },
    select: { id: true, symbol: true, allowsFraction: true }
  });

  if (!unit) {
    throw new Error("invalid-unit");
  }

  return unit;
}

/**
 * Refuses to switch Divisible off while anything can still put a fraction of the part somewhere. Runs
 * in the transaction that changes the part, under the part's lock, which every stock movement and
 * delivery takes too, so none slips in between the check and the change (#738).
 */
async function assertCanStopBeingDivisible({
  tx,
  workspaceId,
  partId
}: {
  tx: Prisma.TransactionClient;
  workspaceId: string;
  partId: string;
}) {
  await lockPartsInIdOrder(tx, workspaceId, [partId]);
  const part = await tx.part.findFirst({ where: { id: partId, workspaceId }, select: { divisible: true } });

  if (!part?.divisible) {
    return;
  }

  await assertNoFractionalStock({ tx, workspaceId, partId });
  await assertNoFractionalPinnedBomLine({ tx, workspaceId, partId });
}

/**
 * A part that holds a fractional quantity anywhere — in stock at a location or in one condition there,
 * allocated or reserved by a build, on a shopping list or on a purchase order — cannot stop being
 * divisible (#418, #461, #738): whole-number movements could never take that stock out again, nor
 * receive that order line in full. `part-has-fractional-stock` otherwise.
 *
 * A build that is not finished counts by what each designator takes, not by the total (#598): two
 * designators of 0.5 are allocated as 1, but are assembled as two issues of 0.5. While it is being
 * allocated that is its allocation's line; once started, its rows not assembled yet. A completed or
 * cancelled build takes nothing more and does not count.
 *
 * On a draft or ordered purchase order the ordered, received and dropped quantities of a line count,
 * and so what it still waits for; so do the replacements of returns, awaited or received. A received
 * or closed order counts only through a delivery that can still be undone.
 */
async function assertNoFractionalStock({
  tx,
  workspaceId,
  partId
}: {
  tx: Prisma.TransactionClient;
  workspaceId: string;
  partId: string;
}) {
  const rows = await tx.$queryRaw<Array<{ found: boolean }>>`
    SELECT (
      EXISTS (
        SELECT 1 FROM "PartLocationStock"
        WHERE "workspaceId" = ${workspaceId} AND "partId" = ${partId}
          AND ("quantity" <> trunc("quantity")
            OR "newQuantity" <> trunc("newQuantity")
            OR "nosQuantity" <> trunc("nosQuantity")
            OR "usedQuantity" <> trunc("usedQuantity")
            OR "salvagedQuantity" <> trunc("salvagedQuantity"))
      )
      OR EXISTS (
        SELECT 1 FROM "BuildLineAllocation" a
        JOIN "BuildLineItem" l ON l.id = a."buildLineItemId"
        JOIN "Build" b ON b.id = l."buildId"
        WHERE a."workspaceId" = ${workspaceId} AND a."partId" = ${partId}
          AND b."state" = 'ALLOCATING'
          AND l."quantityPerDesignator" <> trunc(l."quantityPerDesignator")
      )
      OR EXISTS (
        SELECT 1 FROM "BuildDesignatorAssignment" a
        JOIN "BuildLineItem" l ON l.id = a."buildLineItemId"
        JOIN "Build" b ON b.id = l."buildId"
        WHERE a."workspaceId" = ${workspaceId} AND a."partId" = ${partId}
          AND b."state" IN ('STARTED', 'IN_PROGRESS')
          AND a."assembled" = false AND a."quantity" <> trunc(a."quantity")
      )
      OR EXISTS (
        SELECT 1 FROM "ShoppingListItem" i
        JOIN "ShoppingList" l ON l.id = i."shoppingListId"
        WHERE l."workspaceId" = ${workspaceId} AND i."partId" = ${partId}
          AND i."quantity" <> trunc(i."quantity")
      )
      OR EXISTS (
        SELECT 1 FROM "PurchaseOrderItem" i
        JOIN "PurchaseOrder" o ON o.id = i."purchaseOrderId"
        WHERE o."workspaceId" = ${workspaceId} AND i."partId" = ${partId}
          AND o."status" IN ('DRAFT', 'ORDERED')
          AND (i."quantity" <> trunc(i."quantity")
            OR i."receivedQuantity" <> trunc(i."receivedQuantity")
            OR i."undeliveredQuantity" <> trunc(i."undeliveredQuantity"))
      )
      OR EXISTS (
        SELECT 1 FROM "PurchaseOrderReturn" r
        JOIN "PurchaseOrderItem" i ON i.id = r."purchaseOrderItemId"
        JOIN "PurchaseOrder" o ON o.id = i."purchaseOrderId"
        WHERE o."workspaceId" = ${workspaceId} AND i."partId" = ${partId}
          AND (r."awaitedQuantity" <> trunc(r."awaitedQuantity")
            OR (o."status" = 'ORDERED' AND r."replacedQuantity" <> trunc(r."replacedQuantity")))
      )
    ) AS found
  `;

  if (rows[0]?.found || (await couldUndoBringBackFraction(tx, workspaceId, partId))) {
    throw new Error("part-has-fractional-stock");
  }
}

/**
 * A part that a BOM line pins with a fractional amount per designator cannot stop being divisible
 * (#504): the line would no longer match its own pinned part, and a build of that design could
 * never be allocated. `part-pinned-by-fractional-bom-line` otherwise; the line is neither rounded
 * nor unpinned (the owner's delegated decision, 2026-12-17).
 */
async function assertNoFractionalPinnedBomLine({
  tx,
  workspaceId,
  partId
}: {
  tx: Prisma.TransactionClient;
  workspaceId: string;
  partId: string;
}) {
  const rows = await tx.$queryRaw<Array<{ found: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM "BomLineItem"
      WHERE "workspaceId" = ${workspaceId} AND "pinnedPartId" = ${partId}
        AND "quantityPerDesignator" <> trunc("quantityPerDesignator")
    ) AS found
  `;

  if (rows[0]?.found) {
    throw new Error("part-pinned-by-fractional-bom-line");
  }
}

async function validateDefaultLocation({
  workspaceId,
  defaultLocationId
}: {
  workspaceId: string;
  defaultLocationId: string | null;
}) {
  if (!defaultLocationId) {
    return;
  }

  const location = await workspaceDb(workspaceId).storageLocation.findFirst({
    where: { id: defaultLocationId, workspaceId, isArchived: false },
    select: { id: true }
  });

  if (!location) {
    throw new Error("invalid-default-location");
  }
}

/**
 * The part's effective attributes: the primary category's plus the secondary category's,
 * deduplicated by attribute id, the primary category's configuration winning.
 */
export async function getEffectivePartAttributesForCategories({
  workspaceId,
  primaryCategoryId,
  secondaryCategoryId
}: {
  workspaceId: string;
  primaryCategoryId: string | null;
  secondaryCategoryId: string | null;
}) {
  const [primaryAttributes, secondaryAttributes] = await Promise.all([
    primaryCategoryId
      ? getEffectivePartCategoryAttributes({ workspaceId, categoryId: primaryCategoryId })
      : [],
    secondaryCategoryId
      ? getEffectivePartCategoryAttributes({ workspaceId, categoryId: secondaryCategoryId })
      : []
  ]);
  const primaryAttributeIds = new Set(primaryAttributes.map((attribute) => attribute.attribute.id));

  return [
    ...primaryAttributes,
    ...secondaryAttributes.filter((attribute) => !primaryAttributeIds.has(attribute.attribute.id))
  ];
}

export type RefusedAttributeValue = { attributeId: string; attributeName: string; value: string };

/** Values their attributes cannot take (`invalid-attribute-value`, #624): all of them, not the first. */
export class InvalidAttributeValueError extends Error {
  readonly refused: RefusedAttributeValue[];
  /** Passed on by the API: the attribute's id in the path, its name and the value in the message. */
  readonly issues: InputIssue[];

  constructor(refused: Array<{ attribute: EffectiveCategoryAttribute["attribute"]; value: string }>) {
    super("invalid-attribute-value");
    this.refused = refused.map(({ attribute, value }) => ({
      attributeId: attribute.id,
      attributeName: attribute.name,
      value
    }));
    this.issues = refused.map(({ attribute, value }) => ({
      path: `attributeValues.${attribute.id}`,
      code: "invalid-attribute-value",
      message: `${attribute.name}: "${value}" is not ${describeExpectedValue(attribute)}.`
    }));
  }
}

function describeExpectedValue({
  type,
  baseUnitSymbol,
  allowsSeveralOptions
}: EffectiveCategoryAttribute["attribute"]) {
  switch (type) {
    case "QUANTITY":
      return `a quantity in ${baseUnitSymbol ?? "the attribute's unit"}`;
    case "NUMBER":
      return "a number";
    case "BOOLEAN":
      return "yes or no";
    case "CHOICE":
      return allowsSeveralOptions
        ? "one of the attribute's options (send several as a list)"
        : "one of the attribute's options";
    case "TEXT":
      return "a text";
  }
}

type AttributeValueWrite = {
  attribute: EffectiveCategoryAttribute["attribute"];
  data: ReturnType<typeof getPartAttributeValueData> | null;
  /** The options beside `data.choiceOptionId`, for an attribute that allows several (#762). */
  furtherOptionIds: string[];
};

async function getAttributeValueWrites({
  workspaceId,
  primaryCategoryId,
  secondaryCategoryId,
  attributeValues
}: {
  workspaceId: string;
  primaryCategoryId: string | null;
  secondaryCategoryId: string | null;
  attributeValues: PartAttributeValuesInput;
}): Promise<AttributeValueWrite[]> {
  const { values, mode } = attributeValues;

  if (values.size === 0) {
    return [];
  }

  const effectiveAttributes = await getEffectivePartAttributesForCategories({
    workspaceId,
    primaryCategoryId,
    secondaryCategoryId
  });

  if (mode === "patch") {
    const effectiveIds = new Set(effectiveAttributes.map((attribute) => attribute.attribute.id));

    if ([...values.keys()].some((attributeId) => !effectiveIds.has(attributeId))) {
      throw new Error("invalid-attribute");
    }
  }

  const targets = effectiveAttributes.filter((attribute) => values.has(attribute.attribute.id));

  const writes: AttributeValueWrite[] = [];
  const refused: ConstructorParameters<typeof InvalidAttributeValueError>[0] = [];

  for (const effectiveAttribute of targets) {
    const { attribute } = effectiveAttribute;
    const rawValues = [values.get(attribute.id) ?? []]
      .flat()
      .map((value) => value.trim())
      .filter(Boolean);

    if (attribute.type === "CHOICE" && attribute.allowsSeveralOptions) {
      const { options, unknown } = findChoiceOptions(rawValues, attribute.choiceOptions);

      refused.push(...unknown.map((value) => ({ attribute, value })));
      writes.push({
        attribute,
        // The first option in the attribute's order: the one a reader of one option gets.
        data: options[0] ? getPartAttributeValueData({ effectiveAttribute, rawValue: options[0].label }) : null,
        furtherOptionIds: options.slice(1).map((option) => option.id)
      });
      continue;
    }

    const rawValue = rawValues.join(", ");

    try {
      if (rawValues.length > 1) {
        throw new Error("one-value-expected");
      }

      writes.push({
        attribute,
        data: rawValue ? getPartAttributeValueData({ effectiveAttribute, rawValue }) : null,
        furtherOptionIds: []
      });
    } catch {
      refused.push({ attribute, value: rawValue });
    }
  }

  if (refused.length > 0) {
    throw new InvalidAttributeValueError(refused);
  }

  return writes;
}

function getPartAttributeValueData({
  effectiveAttribute,
  rawValue
}: {
  effectiveAttribute: EffectiveCategoryAttribute;
  rawValue: string;
}) {
  const emptyValue = {
    textValue: null,
    numberValue: null,
    quantityBaseValue: null,
    booleanValue: null,
    choiceOptionId: null,
    displayValue: null
  };
  const parsedValue = parseAttributeValue({
    type: effectiveAttribute.attribute.type,
    rawValue,
    baseUnitSymbol: effectiveAttribute.attribute.baseUnitSymbol,
    displayUnitSymbol: effectiveAttribute.attribute.displayUnitSymbol,
    choiceOptions: effectiveAttribute.attribute.choiceOptions
  });

  switch (parsedValue.type) {
    case "TEXT":
      return {
        ...emptyValue,
        textValue: parsedValue.textValue,
        displayValue: parsedValue.displayValue
      };
    case "NUMBER":
      return {
        ...emptyValue,
        numberValue: new Prisma.Decimal(parsedValue.numberValue),
        displayValue: parsedValue.displayValue
      };
    case "QUANTITY":
      return {
        ...emptyValue,
        quantityBaseValue: new Prisma.Decimal(parsedValue.quantityBaseValue),
        displayValue: parsedValue.displayValue
      };
    case "BOOLEAN":
      return {
        ...emptyValue,
        booleanValue: parsedValue.booleanValue,
        displayValue: parsedValue.displayValue
      };
    case "CHOICE":
      return {
        ...emptyValue,
        choiceOptionId: parsedValue.choiceOptionId,
        displayValue: parsedValue.displayValue
      };
  }
}

async function syncPartAttributeValues({
  tx,
  workspaceId,
  partId,
  attributeValueWrites
}: {
  tx: Prisma.TransactionClient;
  workspaceId: string;
  partId: string;
  attributeValueWrites: AttributeValueWrite[];
}) {
  for (const { attribute, data, furtherOptionIds } of attributeValueWrites) {
    const attributeId = attribute.id;

    if (!data) {
      await tx.partAttributeValue.deleteMany({ where: { workspaceId, partId, attributeId } });
      continue;
    }

    const { id: partAttributeValueId } = await tx.partAttributeValue.upsert({
      where: {
        partId_attributeId: { partId, attributeId }
      },
      create: {
        workspaceId,
        partId,
        attributeId,
        ...data
      },
      update: data,
      select: { id: true }
    });

    if (!attribute.allowsSeveralOptions) {
      continue;
    }

    await tx.partAttributeFurtherOption.deleteMany({ where: { workspaceId, partAttributeValueId } });

    if (furtherOptionIds.length > 0) {
      const optionIds = [data.choiceOptionId, ...furtherOptionIds];
      const labels = attribute.choiceOptions.filter(({ id }) => optionIds.includes(id)).map(({ label }) => label);

      await assertStillAllowsSeveralOptions({ tx, workspaceId, attribute, labels });
      await tx.partAttributeFurtherOption.createMany({
        data: furtherOptionIds.map((choiceOptionId) => ({ workspaceId, partAttributeValueId, choiceOptionId }))
      });
    }
  }
}

/** Waits for a change of the attribute under way, and holds off the next until the part is saved (#762). */
async function assertStillAllowsSeveralOptions({
  tx,
  workspaceId,
  attribute,
  labels
}: {
  tx: Prisma.TransactionClient;
  workspaceId: string;
  attribute: EffectiveCategoryAttribute["attribute"];
  labels: string[];
}) {
  const [current] = await tx.$queryRaw<Array<{ allowsSeveralOptions: boolean }>>`
    SELECT "allowsSeveralOptions" FROM "Attribute"
    WHERE "id" = ${attribute.id} AND "workspaceId" = ${workspaceId}
    FOR SHARE
  `;

  if (!current?.allowsSeveralOptions) {
    throw new InvalidAttributeValueError([
      { attribute: { ...attribute, allowsSeveralOptions: false }, value: labels.join(", ") }
    ]);
  }
}
