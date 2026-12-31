import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { formulaSymbols, isParameterSymbol, parseFormula, type FormulaValues } from "@/lib/quantityFormula";
import { DesignRuleError } from "@/server/designs/designRuleError";
import { defaultLineQuantity } from "@/server/designs/lineQuantities";
import { createAscendingIds } from "@/server/db/ascendingIds";
import { numericArray } from "@/server/db/numericArray";
import { parseDecimalInput } from "@/server/numbers";

/**
 * A design's parameters (#826, ADR 0055): the numbers it is built with, which the formulas of its BOM lines
 * use by their symbol. They belong to the design, so every revision has the same ones.
 *
 * Whatever changes the parameters or writes a formula takes the design's row first, before the revision,
 * its lines and any part: the parameters exclusively, a formula with a share. So neither sees the other half
 * done.
 */

export type DesignParameterInput = {
  /** One the design has. Left out, its symbol says which one it is, and a new symbol is a new parameter. */
  id?: string;
  name: string;
  symbol: string;
  unit?: string | null;
  defaultValue: string;
  /** A range, either end of which may be left open, or a list of values; neither when any number will do. */
  minValue?: string | null;
  maxValue?: string | null;
  allowedValues?: string[] | null;
};

export type DesignParameterSummary = {
  id: string;
  name: string;
  symbol: string;
  unit: string | null;
  defaultValue: string;
  minValue: string | null;
  maxValue: string | null;
  allowedValues: string[];
};

/** Values somebody gave, by symbol, as they were typed. */
export type GivenParameterValues = Readonly<Record<string, string>>;

export const designParameterSelect = {
  id: true,
  name: true,
  symbol: true,
  unit: true,
  defaultValue: true,
  minValue: true,
  maxValue: true,
  allowedValues: true
} as const satisfies Prisma.DesignParameterSelect;

export const designParameterOrder = [{ sortOrder: "asc" }, { id: "asc" }] as const satisfies
  Prisma.DesignParameterOrderByWithRelationInput[];

export type DesignParameterRow = Prisma.DesignParameterGetPayload<{ select: typeof designParameterSelect }>;

export const toParameterSummary = (row: DesignParameterRow): DesignParameterSummary => ({
  id: row.id,
  name: row.name,
  symbol: row.symbol,
  unit: row.unit,
  defaultValue: row.defaultValue.toFixed(),
  minValue: row.minValue?.toFixed() ?? null,
  maxValue: row.maxValue?.toFixed() ?? null,
  allowedValues: row.allowedValues.map((value) => value.toFixed())
});

type Limits = Pick<DesignParameterRow, "minValue" | "maxValue" | "allowedValues">;

function isAllowed(value: Prisma.Decimal, { minValue, maxValue, allowedValues }: Limits): boolean {
  if (allowedValues.length > 0) return allowedValues.some((allowed) => allowed.equals(value));
  return !(minValue && value.lessThan(minValue)) && !(maxValue && value.greaterThan(maxValue));
}

function describeLimits({ minValue, maxValue, allowedValues }: Limits): Record<string, string> {
  if (allowedValues.length > 0) return { allowed: allowedValues.map((value) => value.toFixed()).join(", ") };
  return {
    ...(minValue && { min: minValue.toFixed() }),
    ...(maxValue && { max: maxValue.toFixed() })
  };
}

function readValue(text: string, symbol: string): Prisma.Decimal {
  try {
    return parseDecimalInput(text, "invalid-parameter-value");
  } catch {
    throw new DesignRuleError("invalid-parameter-value", { symbol });
  }
}

function assertAllowed(value: Prisma.Decimal, symbol: string, limits: Limits) {
  if (isAllowed(value, limits)) return;
  throw new DesignRuleError("parameter-value-not-allowed", { symbol, value: value.toFixed(), ...describeLimits(limits) });
}

// --- Values ---

export const defaultParameterValues = (parameters: Array<Pick<DesignParameterRow, "symbol" | "defaultValue">>) =>
  new Map(parameters.map(({ symbol, defaultValue }) => [symbol, defaultValue.toFixed()])) satisfies FormulaValues;

/**
 * A value for every parameter: the one given, or its default. Refuses, naming the parameter, a value that is
 * no number (`invalid-parameter-value`), one outside the range or the list (`parameter-value-not-allowed`),
 * and one for a symbol the design does not have (`parameter-not-found`).
 */
export function resolveParameterValues(
  parameters: DesignParameterRow[],
  given: GivenParameterValues = {}
): Map<string, string> {
  const values = defaultParameterValues(parameters);
  const bySymbol = new Map(parameters.map((parameter) => [parameter.symbol, parameter]));
  for (const [symbol, text] of Object.entries(given)) {
    const parameter = bySymbol.get(symbol);
    if (!parameter) throw new DesignRuleError("parameter-not-found", { symbol });
    const value = readValue(text, symbol);
    assertAllowed(value, symbol, parameter);
    values.set(symbol, value.toFixed());
  }
  return values;
}

// --- Reading and locking ---

/**
 * The parameters of a revision's design, which stay as they are until the transaction ends. Before the
 * revision's own lock. None for a revision that is not one of the workspace's.
 */
export async function lockParametersOfRevision(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  revisionId: string
): Promise<DesignParameterRow[]> {
  await tx.$queryRaw`
    SELECT design.id FROM "Design" design
    JOIN "DesignRevision" revision ON revision."designId" = design.id
    WHERE revision.id = ${revisionId} AND design."workspaceId" = ${workspaceId}
    FOR SHARE OF design
  `;
  return readParametersOfRevision(tx, workspaceId, revisionId);
}

export async function readParametersOfRevision(
  db: Pick<Prisma.TransactionClient, "designParameter">,
  workspaceId: string,
  revisionId: string
): Promise<DesignParameterRow[]> {
  return db.designParameter.findMany({
    where: { workspaceId, design: { revisions: { some: { id: revisionId } } } },
    orderBy: [...designParameterOrder],
    select: designParameterSelect
  });
}

// --- Saving ---

function readParameter(input: DesignParameterInput): Omit<DesignParameterRow, "id"> {
  const symbol = input.symbol.trim();
  if (!isParameterSymbol(symbol)) throw new DesignRuleError("invalid-parameter-symbol", { symbol });
  const name = input.name.trim();
  if (!name) throw new DesignRuleError("parameter-name-required", { symbol });

  const readLimit = (text: string | null | undefined) => (text?.trim() ? readValue(text, symbol) : null);
  const allowedValues = (input.allowedValues ?? [])
    .map((text) => readValue(text, symbol))
    .filter((value, index, all) => all.findIndex((other) => other.equals(value)) === index);
  const minValue = readLimit(input.minValue);
  const maxValue = readLimit(input.maxValue);
  if ((allowedValues.length > 0 && (minValue || maxValue)) || (minValue && maxValue?.lessThan(minValue))) {
    throw new DesignRuleError("invalid-parameter-limits", { symbol });
  }

  const defaultValue = readValue(input.defaultValue, symbol);
  assertAllowed(defaultValue, symbol, { minValue, maxValue, allowedValues });
  return { name, symbol, unit: input.unit?.trim() || null, defaultValue, minValue, maxValue, allowedValues };
}

/**
 * Makes these the design's parameters, in this order. Run it in the transaction that changes the design.
 * One that is left out goes, unless a formula of any revision uses it, and so does an old symbol
 * (`parameter-in-use`, naming the line).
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

  if (removed.length > 0) await tx.designParameter.deleteMany({ where: { id: { in: removed.map(({ id }) => id) } } });
  // Out of the way first, so that two parameters can change places.
  for (const { id } of renamed) await tx.designParameter.update({ where: { id }, data: { symbol: `#${id}` } });
  const ids = createAscendingIds(saved.length);
  for (const [sortOrder, { row, data }] of saved.entries()) {
    if (row) await tx.designParameter.update({ where: { id: row.id }, data: { ...data, sortOrder } });
    else await tx.designParameter.create({ data: { ...data, id: ids[sortOrder]!, workspaceId, designId, sortOrder } });
  }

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
