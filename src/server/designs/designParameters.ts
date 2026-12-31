import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import type { FormulaValues } from "@/lib/quantityFormula";
import { DesignRuleError } from "@/server/designs/designRuleError";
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

export function readParameterValue(text: string, symbol: string): Prisma.Decimal {
  try {
    return parseDecimalInput(text, "invalid-parameter-value");
  } catch {
    throw new DesignRuleError("invalid-parameter-value", { symbol });
  }
}

export function assertParameterValueAllowed(value: Prisma.Decimal, symbol: string, limits: Limits) {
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
    const value = readParameterValue(text, symbol);
    assertParameterValueAllowed(value, symbol, parameter);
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
