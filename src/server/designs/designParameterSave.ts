import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { PARAMETER_ATTRIBUTE_TYPES } from "@/lib/designParameterValues";
import { formulaSymbols, isParameterSymbol, parseFormula, type FormulaValues } from "@/lib/quantityFormula";
import {
  defaultFormulaValues,
  defaultOf,
  designParameterSelect,
  isChoice,
  parameterAttributeSelect,
  readParameterDecimal,
  readParameterValue,
  toAttributeColumns,
  type DesignParameterInput,
  type DesignParameterRow
} from "@/server/designs/designParameters";
import { DesignRuleError } from "@/server/designs/designRuleError";
import {
  assertNoVariantsDiffer,
  ensureOwnVariant,
  giveAttributeValues,
  updateVariantValues
} from "@/server/designs/designVariants";
import { defaultLineQuantity } from "@/server/designs/lineQuantities";
import { createAscendingIds } from "@/server/db/ascendingIds";
import { numericArray } from "@/server/db/numericArray";

/** Saving a design's parameters (#826), with what hangs on them: formulas, matchers (#829) and variants (#827). */

/** The workspace's attributes that parameters name, by id. */
export type ParameterAttributes = ReadonlyMap<string, NonNullable<DesignParameterRow["attribute"]>>;

export async function loadParameterAttributes(
  db: Pick<Prisma.TransactionClient, "attribute">,
  workspaceId: string,
  parameters: Array<Pick<DesignParameterInput, "attributeId">>
): Promise<ParameterAttributes> {
  const ids = [...new Set(parameters.flatMap(({ attributeId }) => attributeId || []))];
  if (ids.length === 0) return new Map();
  const attributes = await db.attribute.findMany({ where: { workspaceId, id: { in: ids } }, select: parameterAttributeSelect });
  return new Map(attributes.map((attribute) => [attribute.id, attribute]));
}

/** The attribute a parameter is linked to. Refuses one of another type (`parameter-attribute-type`). */
export function findParameterAttribute(
  { attributeId, symbol }: Pick<DesignParameterInput, "attributeId" | "symbol">,
  attributes: ParameterAttributes
): DesignParameterRow["attribute"] {
  if (!attributeId) return null;
  const attribute = attributes.get(attributeId);
  if (!attribute) throw new Error("attribute-not-found");
  if (!PARAMETER_ATTRIBUTE_TYPES.some((type) => type === attribute.type)) {
    throw new DesignRuleError("parameter-attribute-type", { symbol: symbol.trim() });
  }
  return attribute;
}

export function readParameter(input: DesignParameterInput, attributes: ParameterAttributes): Omit<DesignParameterRow, "id"> {
  const symbol = input.symbol.trim();
  if (!isParameterSymbol(symbol)) throw new DesignRuleError("invalid-parameter-symbol", { symbol });
  const name = input.name.trim();
  if (!name) throw new DesignRuleError("parameter-name-required", { symbol });
  const attribute = findParameterAttribute(input, attributes);
  const limits = isChoice({ attribute }) ? readChoiceLimits(input, attribute!) : readLimits(input, attribute);

  const { value: defaultValue, choiceOptionId: defaultChoiceOptionId } = readParameterValue(input.defaultValue, symbol, {
    attribute,
    ...limits
  });
  // Where a value has a unit, it is the attribute's: the one a formula counts in.
  const unit = attribute && attribute.type !== "NUMBER" ? attribute.baseUnitSymbol : input.unit?.trim() || null;
  return { name, symbol, unit, attributeId: attribute?.id ?? null, attribute, defaultValue, defaultChoiceOptionId, ...limits };
}

type StoredLimits = Pick<DesignParameterRow, "minValue" | "maxValue" | "allowedValues">;

function readLimits(input: DesignParameterInput, attribute: DesignParameterRow["attribute"]): StoredLimits {
  const symbol = input.symbol.trim();
  const readLimit = (text: string | null | undefined) => (text?.trim() ? readParameterDecimal(text, symbol, attribute) : null);
  const allowedValues = (input.allowedValues ?? [])
    .map((text) => readParameterDecimal(text, symbol, attribute))
    .filter((value, index, all) => all.findIndex((other) => other.equals(value)) === index);
  const minValue = readLimit(input.minValue);
  const maxValue = readLimit(input.maxValue);
  if ((allowedValues.length > 0 && (minValue || maxValue)) || (minValue && maxValue?.lessThan(minValue))) {
    throw new DesignRuleError("invalid-parameter-limits", { symbol });
  }
  return { minValue, maxValue, allowedValues };
}

/** A choice takes every option there is, which is how its list is read; so only that list can be sent back. */
function readChoiceLimits(
  { symbol, minValue, maxValue, allowedValues }: DesignParameterInput,
  { choiceOptions }: NonNullable<DesignParameterRow["attribute"]>
): StoredLimits {
  const isEveryOption = choiceOptions.every(({ label }) => allowedValues?.includes(label));
  if (minValue?.trim() || maxValue?.trim() || (allowedValues?.length && !isEveryOption)) {
    throw new DesignRuleError("invalid-parameter-limits", { symbol: symbol.trim() });
  }
  return { minValue: null, maxValue: null, allowedValues: [] };
}

/**
 * Makes these the design's parameters, in this order. Run it in the transaction that changes the design.
 * One that is left out goes, unless a formula or a matcher of any revision uses it, and so does an old symbol
 * that a formula has (`parameter-in-use`, naming the line). Nor does one go that tells two variants apart
 * (`parameter-has-variants`).
 *
 * No number becomes a choice, and no option one of another attribute: such a change is the old parameter gone
 * and a new one with its symbol (#829). A number can get, change or lose its attribute while no matcher
 * compares with it.
 *
 * With its first parameters the design's own part becomes the variant of the default values (#827). Variants
 * keep their values when a default changes, and get the default of a parameter that is added. Their parts get
 * the value of an attribute that a parameter is linked to, unless they have one.
 */
export async function saveDesignParameters(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  designId: string,
  inputs: DesignParameterInput[]
): Promise<void> {
  const attributes = await loadParameterAttributes(tx, workspaceId, inputs);
  const parameters = inputs.map((input) => readParameter(input, attributes));
  const symbols = new Set<string>();
  for (const { symbol } of parameters) {
    if (symbols.has(symbol)) throw new DesignRuleError("duplicate-parameter-symbol", { symbol });
    symbols.add(symbol);
  }

  await tx.$queryRaw`SELECT id FROM "Design" WHERE id = ${designId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
  const stored = await tx.designParameter.findMany({ where: { workspaceId, designId }, select: designParameterSelect });
  const saved = matchStored(inputs.map(({ id }, index) => ({ id, data: parameters[index]! })), stored).map(({ data, row }) => ({
    data,
    row: row && choiceAttributeId(row) === choiceAttributeId(data) ? row : undefined
  }));
  // The refusal names the first line that uses a parameter.
  const inOrder = [{ revision: { revisionNumber: "asc" } }, { sortOrder: "asc" }, { id: "asc" }] as const;
  const lineSelect = { designators: true, revision: { select: { revisionNumber: true } } } as const;
  const lines = await tx.bomLineItem.findMany({
    where: { workspaceId, revision: { designId }, quantityFormula: { not: null } },
    orderBy: [...inOrder],
    select: { id: true, quantityFormula: true, ...lineSelect }
  });
  const matchers = await tx.bomMatcher.findMany({
    where: { workspaceId, parameter: { designId } },
    orderBy: inOrder.map((lineItem) => ({ lineItem })),
    select: { id: true, parameterId: true, lineItem: { select: lineSelect } }
  });

  const now = new Map(saved.map(({ row, data }) => [row?.id, data]));
  const renamed = stored.filter(({ id, symbol }) => now.has(id) && now.get(id)!.symbol !== symbol);
  const relinked = stored.filter(({ id, attributeId }) => now.has(id) && now.get(id)!.attributeId !== attributeId);
  const removed = stored.filter(({ id }) => !now.has(id));
  for (const [line, { symbol }] of [
    ...[...removed, ...renamed].map((row) => [lines.find((one) => usesSymbol(one.quantityFormula!, row.symbol)), row] as const),
    ...[...removed, ...relinked].map((row) => [matchers.find((one) => one.parameterId === row.id)?.lineItem, row] as const)
  ]) {
    if (!line) continue;
    const { designators, revision } = line;
    throw new DesignRuleError("parameter-in-use", { symbol, designators, revision: String(revision.revisionNumber) });
  }

  await assertNoVariantsDiffer(tx, removed);
  if (stored.length > 0 || saved.length > 0) await ensureOwnVariant(tx, workspaceId, designId, stored);

  if (removed.length > 0) await tx.designParameter.deleteMany({ where: { id: { in: removed.map(({ id }) => id) } } });
  // Out of the way first, so that two parameters can change places.
  for (const { id } of renamed) await tx.designParameter.update({ where: { id }, data: { symbol: `#${id}` } });
  const newIds = createAscendingIds(saved.length);
  const current = saved.map(({ row, data }, sortOrder) => ({ id: row?.id ?? newIds[sortOrder]!, isNew: !row, sortOrder, data }));
  for (const { id, isNew, sortOrder, data } of current) {
    // The row it is linked to by `attributeId` is not written with it.
    const columns = { ...data, attribute: undefined, sortOrder };
    if (isNew) await tx.designParameter.create({ data: { ...columns, id, workspaceId, designId } });
    else await tx.designParameter.update({ where: { id }, data: columns });
  }

  const added = current.filter(({ isNew }) => isNew);
  if (added.length > 0 || removed.length > 0) {
    await updateVariantValues(tx, workspaceId, designId, added.map(({ id, data }) => ({ id, ...data })));
  }
  const relinkedIds = new Set(relinked.map(({ id }) => id));
  const linked = current.filter(({ id, isNew, data }) => data.attributeId !== null && (isNew || relinkedIds.has(id)));
  if (linked.length > 0) await giveAttributeValues(tx, { workspaceId, designId }, linked.map(({ id }) => id));
  await writeDefaultQuantities(tx, lines, defaultFormulaValues(parameters));
  await writeDefaultMatchers(tx, matchers, new Map(current.map(({ id, data }) => [id, data])));
}

/** The attribute a choice is one of; null for a number, whatever it is linked to. */
const choiceAttributeId = (parameter: Pick<DesignParameterRow, "attribute" | "attributeId">) =>
  isChoice(parameter) ? parameter.attributeId : null;

/** Which stored parameter each one is: by its id, or by its symbol. */
function matchStored(
  parameters: Array<{ id: string | undefined; data: Omit<DesignParameterRow, "id"> }>,
  stored: DesignParameterRow[]
) {
  const byId = new Map(stored.map((row) => [row.id, row]));
  const named = new Set<string>();
  for (const { id, data } of parameters) {
    if (id === undefined) continue;
    if (!byId.has(id) || named.has(id)) throw new DesignRuleError("parameter-not-found", { symbol: data.symbol });
    named.add(id);
  }
  // No symbol comes twice, so what has no id of its own finds a row that nothing else takes.
  return parameters.map(({ id, data }) => ({
    data,
    row: id === undefined ? stored.find((row) => row.symbol === data.symbol && !named.has(row.id)) : byId.get(id)
  }));
}

function usesSymbol(text: string, symbol: string): boolean {
  const formula = parseFormula(text);
  return formula !== null && formulaSymbols(formula).has(symbol);
}

/** Keeps what the lines with a formula hold beside it up to date (`BomLineItem.quantityPerDesignator`). */
async function writeDefaultQuantities(
  tx: Prisma.TransactionClient,
  lines: Array<{ id: string; quantityFormula: string | null }>,
  defaults: FormulaValues
) {
  if (lines.length === 0) return;
  await tx.$executeRaw`
    UPDATE "BomLineItem" line
    SET "quantityPerDesignator" = change.quantity
    FROM UNNEST(
      ${lines.map(({ id }) => id)}::text[],
      ${numericArray(lines.map(({ quantityFormula }) => defaultLineQuantity(parseFormula(quantityFormula!), defaults)))}
    ) AS change(id, quantity)
    WHERE line.id = change.id AND line."quantityFormula" IS NOT NULL AND line."quantityPerDesignator" <> change.quantity
  `;
}

/** The same for the matchers that compare with a parameter: they hold the value of its default (#829). */
async function writeDefaultMatchers(
  tx: Prisma.TransactionClient,
  matchers: Array<{ id: string; parameterId: string | null }>,
  parameters: Map<string, Omit<DesignParameterRow, "id">>
) {
  if (matchers.length === 0) return;
  const columns = matchers.map(({ parameterId }) => {
    const parameter = parameters.get(parameterId!)!;
    return toAttributeColumns(parameter.attribute!.type, defaultOf(parameter));
  });
  await tx.$executeRaw`
    UPDATE "BomMatcher" matcher
    SET "numberValue" = change.number,
        "quantityBaseValue" = change.quantity,
        "choiceOptionId" = change.option_id,
        "displayValue" = change.shown
    FROM UNNEST(
      ${matchers.map(({ id }) => id)}::text[],
      ${columns.map(({ numberValue }) => numberValue)}::numeric[],
      ${columns.map(({ quantityBaseValue }) => quantityBaseValue)}::numeric[],
      ${columns.map(({ choiceOptionId }) => choiceOptionId)}::text[],
      ${columns.map(({ displayValue }) => displayValue)}::text[]
    ) AS change(id, number, quantity, option_id, shown)
    WHERE matcher.id = change.id
  `;
}
