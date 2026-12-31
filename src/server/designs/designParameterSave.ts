import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { formulaSymbols, isParameterSymbol, parseFormula, type FormulaValues } from "@/lib/quantityFormula";
import {
  assertParameterValueAllowed,
  defaultParameterValues,
  designParameterSelect,
  readParameterValue,
  type DesignParameterInput,
  type DesignParameterRow
} from "@/server/designs/designParameters";
import { DesignRuleError } from "@/server/designs/designRuleError";
import { assertNoVariantsDiffer, ensureOwnVariant, updateVariantValues } from "@/server/designs/designVariants";
import { defaultLineQuantity } from "@/server/designs/lineQuantities";
import { createAscendingIds } from "@/server/db/ascendingIds";
import { numericArray } from "@/server/db/numericArray";

/** Saving a design's parameters (#826), with what hangs on them: formulas and variants (#827). */

export function readParameter(input: DesignParameterInput): Omit<DesignParameterRow, "id"> {
  const symbol = input.symbol.trim();
  if (!isParameterSymbol(symbol)) throw new DesignRuleError("invalid-parameter-symbol", { symbol });
  const name = input.name.trim();
  if (!name) throw new DesignRuleError("parameter-name-required", { symbol });

  const readLimit = (text: string | null | undefined) => (text?.trim() ? readParameterValue(text, symbol) : null);
  const allowedValues = (input.allowedValues ?? [])
    .map((text) => readParameterValue(text, symbol))
    .filter((value, index, all) => all.findIndex((other) => other.equals(value)) === index);
  const minValue = readLimit(input.minValue);
  const maxValue = readLimit(input.maxValue);
  if ((allowedValues.length > 0 && (minValue || maxValue)) || (minValue && maxValue?.lessThan(minValue))) {
    throw new DesignRuleError("invalid-parameter-limits", { symbol });
  }

  const defaultValue = readParameterValue(input.defaultValue, symbol);
  assertParameterValueAllowed(defaultValue, symbol, { minValue, maxValue, allowedValues });
  return { name, symbol, unit: input.unit?.trim() || null, defaultValue, minValue, maxValue, allowedValues };
}

/**
 * Makes these the design's parameters, in this order. Run it in the transaction that changes the design.
 * One that is left out goes, unless a formula of any revision uses it, and so does an old symbol
 * (`parameter-in-use`, naming the line). Nor does one go that tells two variants apart
 * (`parameter-has-variants`).
 *
 * With its first parameters the design's own part becomes the variant of the default values (#827). Variants
 * keep their values when a default changes, and get the default of a parameter that is added.
 */
export async function saveDesignParameters(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  designId: string,
  inputs: DesignParameterInput[]
): Promise<void> {
  const parameters = inputs.map(readParameter);
  const symbols = new Set<string>();
  for (const { symbol } of parameters) {
    if (symbols.has(symbol)) throw new DesignRuleError("duplicate-parameter-symbol", { symbol });
    symbols.add(symbol);
  }

  await tx.$queryRaw`SELECT id FROM "Design" WHERE id = ${designId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
  const stored = await tx.designParameter.findMany({ where: { workspaceId, designId }, select: designParameterSelect });
  const saved = matchStored(inputs.map(({ id }, index) => ({ id, data: parameters[index]! })), stored);
  const lines = await tx.bomLineItem.findMany({
    where: { workspaceId, revision: { designId }, quantityFormula: { not: null } },
    // The refusal names the first line that uses a parameter.
    orderBy: [{ revision: { revisionNumber: "asc" } }, { sortOrder: "asc" }, { id: "asc" }],
    select: { id: true, designators: true, quantityFormula: true, revision: { select: { revisionNumber: true } } }
  });

  const symbolNow = new Map(saved.map(({ row, data }) => [row?.id, data.symbol]));
  const renamed = stored.filter(({ id, symbol }) => symbolNow.has(id) && symbolNow.get(id) !== symbol);
  const removed = stored.filter(({ id }) => !symbolNow.has(id));
  for (const { symbol } of [...removed, ...renamed]) {
    const line = lines.find(({ quantityFormula }) => usesSymbol(quantityFormula!, symbol));
    if (line) {
      const { designators, revision } = line;
      throw new DesignRuleError("parameter-in-use", { symbol, designators, revision: String(revision.revisionNumber) });
    }
  }

  await assertNoVariantsDiffer(tx, removed);
  if (stored.length > 0 || saved.length > 0) await ensureOwnVariant(tx, workspaceId, designId, stored);

  if (removed.length > 0) await tx.designParameter.deleteMany({ where: { id: { in: removed.map(({ id }) => id) } } });
  // Out of the way first, so that two parameters can change places.
  for (const { id } of renamed) await tx.designParameter.update({ where: { id }, data: { symbol: `#${id}` } });
  const ids = createAscendingIds(saved.length);
  for (const [sortOrder, { row, data }] of saved.entries()) {
    if (row) await tx.designParameter.update({ where: { id: row.id }, data: { ...data, sortOrder } });
    else await tx.designParameter.create({ data: { ...data, id: ids[sortOrder]!, workspaceId, designId, sortOrder } });
  }

  const added = saved.flatMap(({ row, data }, index) =>
    row ? [] : [{ id: ids[index]!, defaultValue: data.defaultValue }]
  );
  if (added.length > 0 || removed.length > 0) await updateVariantValues(tx, workspaceId, designId, added);
  await writeDefaultQuantities(tx, lines, defaultParameterValues(parameters));
}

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
