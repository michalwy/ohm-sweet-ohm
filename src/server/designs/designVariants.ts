import "server-only";

import { createHash } from "node:crypto";

import { authorizeWorkspacePermission } from "@/server/access-control/authorize";
import { Prisma } from "@/generated/prisma/client";
import {
  defaultParameterValues,
  designParameterOrder,
  designParameterSelect,
  resolveParameterValues,
  toAttributeColumns,
  toParameterValue,
  type DesignParameterRow,
  type GivenParameterValues,
  type ParameterValue,
  type ParameterValues,
  type StoredParameterValue
} from "@/server/designs/designParameters";
import { DesignRuleError } from "@/server/designs/designRuleError";
import { workspaceDb } from "@/server/db/prisma";
import { updatePartValueSortNumber } from "@/server/parts/partValueSort";

/**
 * The variants of a design with parameters (#827, ADR 0055): one for each set of values it is built with,
 * each with an output part of its own, so that stock and cost tell a 0.3 m cord from a 2 m one.
 *
 * The design's own part is a variant too, that of the values that were the defaults when the design got its
 * parameters. A build names its variant; one that names none makes the design's own part (`buildOutput.ts`).
 *
 * Whatever adds a variant, or changes the values of one, holds the design's row for update.
 */

// --- Reading ---

export const variantValuesSelect = {
  values: {
    select: {
      value: true,
      choiceOptionId: true,
      choiceOption: { select: { label: true } },
      parameter: {
        select: { symbol: true, sortOrder: true, attribute: { select: { baseUnitSymbol: true, displayUnitSymbol: true } } }
      }
    }
  }
} as const satisfies Prisma.DesignVariantSelect;

type WithValues = Prisma.DesignVariantGetPayload<{ select: typeof variantValuesSelect }>;

const inOrder = ({ values }: WithValues) =>
  [...values].sort((a, b) => a.parameter.sortOrder - b.parameter.sortOrder || (a.parameter.symbol < b.parameter.symbol ? -1 : 1));

export const variantValues = (variant: WithValues): Map<string, ParameterValue> =>
  new Map(
    inOrder(variant).map((stored) => [
      stored.parameter.symbol,
      toParameterValue(stored.parameter.attribute, stored, stored.choiceOption?.label)
    ])
  );

/** Values as they are shown and given everywhere, `SYMBOL=value`. */
export const describeValues = (values: Iterable<[symbol: string, value: Pick<ParameterValue, "shown">]>) =>
  Array.from(values, ([symbol, { shown }]) => `${symbol}=${shown}`);

/** A variant's values; none for a build without a variant. */
export const describeVariant = (variant: WithValues | null | undefined): string[] =>
  variant ? describeValues(variantValues(variant)) : [];

export type DesignVariantSummary = {
  outputPart: { id: string; catalogNumber: string; currentStock: string };
  parameterValues: string[];
};

export const designVariantSelect = {
  outputPart: { select: { id: true, catalogNumber: true, currentStock: true } },
  ...variantValuesSelect
} as const satisfies Prisma.DesignVariantSelect;

/** Oldest first, so the design's own part leads. */
export const designVariantOrder = [{ createdAt: "asc" }, { id: "asc" }] as const satisfies
  Prisma.DesignVariantOrderByWithRelationInput[];

export const toVariantSummary = (
  variant: Prisma.DesignVariantGetPayload<{ select: typeof designVariantSelect }>
): DesignVariantSummary => ({
  outputPart: { ...variant.outputPart, currentStock: variant.outputPart.currentStock.toString() },
  parameterValues: describeVariant(variant)
});

// --- Which one ---

type VariantValue = StoredParameterValue & { parameterId: string };

/**
 * What makes two sets of values the same one, however they were typed: `2` and `2.0` are, and so is a choice
 * whose option was renamed. A digest, for an index.
 */
const toValuesKey = (values: VariantValue[]) =>
  createHash("sha256")
    .update(values.map(({ parameterId, value, choiceOptionId }) => `${parameterId}=${choiceOptionId ?? value.toFixed()}`).sort().join())
    .digest("hex");

const lockDesign = (tx: Prisma.TransactionClient, workspaceId: string, designId: string) =>
  tx.$queryRaw`SELECT id FROM "Design" WHERE id = ${designId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;

async function createVariant(
  tx: Prisma.TransactionClient,
  data: { workspaceId: string; designId: string; outputPartId: string },
  values: VariantValue[],
  parameters: DesignParameterRow[]
): Promise<{ id: string; outputPartId: string }> {
  const { workspaceId } = data;
  const variant = await tx.designVariant.create({
    data: {
      ...data,
      valuesKey: toValuesKey(values),
      values: { create: values.map((value) => ({ ...value, workspaceId })) }
    },
    select: { id: true, outputPartId: true }
  });
  const linked = parameters.filter(({ attributeId }) => attributeId !== null);
  if (linked.length > 0) await giveAttributeValues(tx, { workspaceId, id: variant.id }, linked.map(({ id }) => id));
  return variant;
}

/**
 * Gives the parts of variants the values of these parameters, as values of the attributes they are linked to
 * (#829), so that the parts list shows and filters them. A part that has a value of its own keeps it, and of
 * two parameters with one attribute the first counts.
 */
export async function giveAttributeValues(
  tx: Prisma.TransactionClient,
  where: { workspaceId: string; id: string } | { workspaceId: string; designId: string },
  parameterIds: string[]
): Promise<void> {
  const { workspaceId } = where;
  const stored = await tx.designVariantValue.findMany({
    where: { workspaceId, variant: where, parameterId: { in: parameterIds } },
    orderBy: [{ variant: { outputPartId: "asc" } }, { parameter: { sortOrder: "asc" } }, { parameterId: "asc" }],
    select: {
      value: true,
      choiceOptionId: true,
      choiceOption: { select: { label: true } },
      parameter: { select: { attribute: { select: { id: true, type: true, baseUnitSymbol: true, displayUnitSymbol: true } } } },
      variant: { select: { outputPart: { select: { id: true, primaryCategoryId: true } } } }
    }
  });
  await tx.partAttributeValue.createMany({
    data: stored.flatMap((one) => {
      const { attribute } = one.parameter;
      if (!attribute) return [];
      const columns = toAttributeColumns(attribute.type, toParameterValue(attribute, one, one.choiceOption?.label));
      return [{ workspaceId, partId: one.variant.outputPart.id, attributeId: attribute.id, ...columns }];
    }),
    skipDuplicates: true
  });
  // Where the attribute is what a category's parts are sorted by.
  for (const { id: partId, primaryCategoryId } of new Map(stored.map(({ variant }) => [variant.outputPart.id, variant.outputPart])).values()) {
    if (primaryCategoryId) await updatePartValueSortNumber({ tx, workspaceId, partId, primaryCategoryId });
  }
}

const toDefaultValue = ({ id: parameterId, defaultValue: value, defaultChoiceOptionId: choiceOptionId }: AddedParameter): VariantValue => ({
  parameterId,
  value,
  choiceOptionId
});
type AddedParameter = Pick<DesignParameterRow, "id" | "defaultValue" | "defaultChoiceOptionId">;

/** The design's own part as a variant of these parameters' defaults, unless it is one already. */
export async function ensureOwnVariant(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  designId: string,
  parameters: DesignParameterRow[]
): Promise<void> {
  const design = await tx.design.findFirstOrThrow({
    where: { id: designId, workspaceId },
    select: { outputPartId: true, outputPart: { select: { variantOfDesign: { select: { id: true } } } } }
  });
  if (design.outputPart.variantOfDesign) return;
  await createVariant(
    tx,
    { workspaceId, designId, outputPartId: design.outputPartId },
    parameters.map(toDefaultValue),
    parameters
  );
}

/**
 * The variant of these values, made with its part when there is none yet. Null for a design without
 * parameters, which has its own part only. `values` are checked ones (`resolveParameterValues`), and the
 * parameters are read again under the lock: `concurrent-change-try-again` when they are no longer what the
 * values were made from.
 */
export async function findOrCreateVariant(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  designId: string,
  given: GivenParameterValues | undefined,
  expected?: ParameterValues
): Promise<{ id: string; outputPartId: string } | null> {
  await lockDesign(tx, workspaceId, designId);
  const parameters = await tx.designParameter.findMany({
    where: { workspaceId, designId },
    orderBy: [...designParameterOrder],
    select: designParameterSelect
  });
  const resolved = resolveParameterValues(parameters, given);
  if (expected && describeValues(expected).join() !== describeValues(resolved).join()) {
    throw new Error("concurrent-change-try-again");
  }
  if (parameters.length === 0) return null;

  await ensureOwnVariant(tx, workspaceId, designId, parameters);
  const values = parameters.map(({ id, symbol }): VariantValue => {
    const { number, choiceOptionId } = resolved.get(symbol)!;
    return { parameterId: id, value: new Prisma.Decimal(number), choiceOptionId };
  });
  const existing = await tx.designVariant.findUnique({
    where: { designId_valuesKey: { designId, valuesKey: toValuesKey(values) } },
    select: { id: true, outputPartId: true }
  });
  if (existing) return existing;

  const { outputPart } = await tx.design.findUniqueOrThrow({
    where: { id: designId },
    select: {
      outputPart: {
        select: {
          catalogNumber: true,
          manufacturerId: true,
          unitId: true,
          divisible: true,
          description: true,
          primaryCategoryId: true,
          secondaryCategoryId: true,
          defaultLocationId: true
        }
      }
    }
  });
  const catalogNumber = await findFreeCatalogNumber(
    tx,
    workspaceId,
    outputPart.manufacturerId,
    [outputPart.catalogNumber, ...describeValues(resolved)].join(" ")
  );
  const part = await tx.part.create({ data: { ...outputPart, workspaceId, catalogNumber }, select: { id: true } });
  return createVariant(tx, { workspaceId, designId, outputPartId: part.id }, values, parameters);
}

/**
 * A name is taken when the parameters changed since a variant got it, for a part keeps its catalog number
 * then, or when somebody gave it to a part by hand.
 */
async function findFreeCatalogNumber(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  manufacturerId: string,
  wanted: string
): Promise<string> {
  const taken = new Set(
    (
      await tx.part.findMany({
        where: { workspaceId, manufacturerId, catalogNumber: { startsWith: wanted } },
        select: { catalogNumber: true }
      })
    ).map(({ catalogNumber }) => catalogNumber)
  );
  let free = wanted;
  for (let next = 2; taken.has(free); next += 1) free = `${wanted} (${next})`;
  return free;
}

/**
 * A variant before it is built, so that another design's BOM line can be pinned to its part. Answers the one
 * there is when there is one.
 */
export async function createDesignVariant({
  userId,
  workspaceId,
  designId,
  parameterValues
}: {
  userId: string;
  workspaceId: string;
  designId: string;
  parameterValues: GivenParameterValues | undefined;
}): Promise<DesignVariantSummary> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:write" });

  return workspaceDb(workspaceId).$transaction(async (tx) => {
    if ((await tx.design.count({ where: { id: designId, workspaceId } })) === 0) throw new Error("design-not-found");
    const variant = await findOrCreateVariant(tx, workspaceId, designId, parameterValues);
    if (!variant) throw new Error("design-has-no-parameters");
    return toVariantSummary(await tx.designVariant.findUniqueOrThrow({ where: { id: variant.id }, select: designVariantSelect }));
  });
}

// --- When the parameters change ---

/**
 * Refuses to remove a parameter that tells two variants apart (`parameter-has-variants`, naming two of their
 * parts): without it they would be the same variant with two parts.
 */
export async function assertNoVariantsDiffer(
  tx: Prisma.TransactionClient,
  removed: Array<{ id: string; symbol: string }>
): Promise<void> {
  if (removed.length === 0) return;
  const values = await tx.designVariantValue.findMany({
    where: { parameterId: { in: removed.map(({ id }) => id) } },
    orderBy: [{ variant: { createdAt: "asc" } }, { variantId: "asc" }],
    select: { parameterId: true, value: true, choiceOptionId: true, variant: { select: { outputPart: { select: { catalogNumber: true } } } } }
  });
  for (const { id, symbol } of removed) {
    const [first, ...others] = values.filter(({ parameterId }) => parameterId === id);
    const other = others.find((one) => !one.value.equals(first!.value) || one.choiceOptionId !== first!.choiceOptionId);
    if (!other) continue;
    const parts = [first!, other].map(({ variant }) => variant.outputPart.catalogNumber).join(", ");
    throw new DesignRuleError("parameter-has-variants", { symbol, parts });
  }
}

/** Gives every variant the default of the parameters added, and what it is found by what it consists of now. */
export async function updateVariantValues(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  designId: string,
  added: AddedParameter[]
): Promise<void> {
  const where = { workspaceId, designId };
  if (added.length > 0) {
    const variants = await tx.designVariant.findMany({ where, select: { id: true } });
    await tx.designVariantValue.createMany({
      data: variants.flatMap(({ id: variantId }) =>
        added.map((parameter) => ({ workspaceId, variantId, ...toDefaultValue(parameter) }))
      )
    });
  }
  const variants = await tx.designVariant.findMany({
    where,
    select: { id: true, values: { select: { parameterId: true, value: true, choiceOptionId: true } } }
  });
  await tx.$executeRaw`
    UPDATE "DesignVariant" variant
    SET "valuesKey" = change.key
    FROM UNNEST(
      ${variants.map(({ id }) => id)}::text[],
      ${variants.map(({ values }) => toValuesKey(values))}::text[]
    ) AS change(id, key)
    WHERE variant.id = change.id
  `;
}

// --- A design inside another one ---

/** What each output part of a design is made with, for the parts of its variants and for its own. */
export function valuesByOutputPart(design: {
  outputPartId: string;
  parameters: DesignParameterRow[];
  variants: Array<WithValues & { outputPartId: string }>;
}): Map<string, Map<string, ParameterValue>> {
  return new Map([
    [design.outputPartId, defaultParameterValues(design.parameters)],
    ...design.variants.map((variant) => [variant.outputPartId, variantValues(variant)] as const)
  ]);
}
