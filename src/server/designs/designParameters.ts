import "server-only";

import { Prisma } from "@/generated/prisma/client";
import {
  describeExpected,
  findChoice,
  PARAMETER_ATTRIBUTE_TYPES,
  readParameterNumber,
  showParameterNumber,
  type ParameterAttribute
} from "@/lib/designParameterValues";
import type { FormulaValues } from "@/lib/quantityFormula";
import { authorizeWorkspacePermission } from "@/server/access-control/authorize";
import { workspaceDb } from "@/server/db/prisma";
import { DesignRuleError } from "@/server/designs/designRuleError";
import { STORED_DECIMAL_PLACES } from "@/server/numbers";

/**
 * A design's parameters (#826, ADR 0055): what it is built with. They belong to the design, so every revision
 * has the same ones. A parameter is a number, which the formulas of the BOM lines use by its symbol, or its
 * values are those of an attribute (#829): a number, a quantity or a choice, with which a line's matchers can
 * compare a part.
 *
 * Whatever changes the parameters, or writes a formula or a matcher that uses one, takes the design's row
 * first, before the revision, its lines and any part: the parameters exclusively, the others with a share. So
 * neither sees the other half done.
 */

export type DesignParameterInput = {
  /** One the design has. Left out, its symbol says which one it is, and a new symbol is a new parameter. */
  id?: string;
  name: string;
  symbol: string;
  /** A quantity's is always the base unit of its attribute, and a choice has none. */
  unit?: string | null;
  /** The attribute whose values it has: a choice, a number or a quantity (#829). */
  attributeId?: string | null;
  defaultValue: string;
  /** A range, either end of which may be left open, or a list of values; neither when any number will do. */
  minValue?: string | null;
  maxValue?: string | null;
  allowedValues?: string[] | null;
};

/** Values are shown as the attribute's are, and read back as the same ones. */
export type DesignParameterSummary = {
  id: string;
  name: string;
  symbol: string;
  unit: string | null;
  attributeId: string | null;
  attribute: ParameterAttribute | null;
  defaultValue: string;
  minValue: string | null;
  maxValue: string | null;
  /** All options for a choice. */
  allowedValues: string[];
};

/** Values somebody gave, by symbol, as they were typed. */
export type GivenParameterValues = Readonly<Record<string, string>>;

export const parameterAttributeSelect = {
  id: true,
  name: true,
  type: true,
  baseUnitSymbol: true,
  displayUnitSymbol: true,
  choiceOptions: { orderBy: [{ sortOrder: "asc" }, { label: "asc" }, { id: "asc" }], select: { id: true, label: true } }
} as const satisfies Prisma.AttributeSelect;

export const designParameterSelect = {
  id: true,
  name: true,
  symbol: true,
  unit: true,
  attributeId: true,
  attribute: { select: parameterAttributeSelect },
  defaultValue: true,
  defaultChoiceOptionId: true,
  minValue: true,
  maxValue: true,
  allowedValues: true
} as const satisfies Prisma.DesignParameterSelect;

export const designParameterOrder = [{ sortOrder: "asc" }, { id: "asc" }] as const satisfies
  Prisma.DesignParameterOrderByWithRelationInput[];

export type DesignParameterRow = Prisma.DesignParameterGetPayload<{ select: typeof designParameterSelect }>;
type AttributeRow = NonNullable<DesignParameterRow["attribute"]>;

/** A parameter is linked to one of these types only (`readParameter`), and no attribute with values changes its type. */
const toParameterAttribute = (attribute: AttributeRow | null) => attribute as ParameterAttribute | null;

export const isChoice = ({ attribute }: Pick<DesignParameterRow, "attribute">) => attribute?.type === "CHOICE";

export function toParameterSummary(row: DesignParameterRow): DesignParameterSummary {
  const attribute = toParameterAttribute(row.attribute);
  const show = (value: Prisma.Decimal) => showParameterNumber(attribute, value.toFixed());
  return {
    id: row.id,
    name: row.name,
    symbol: row.symbol,
    unit: row.unit,
    attributeId: row.attributeId,
    attribute,
    defaultValue: defaultOf(row).shown,
    minValue: row.minValue && show(row.minValue),
    maxValue: row.maxValue && show(row.maxValue),
    allowedValues: isChoice(row) ? optionLabels(row) : row.allowedValues.map(show)
  };
}

const optionLabels = ({ attribute }: Pick<DesignParameterRow, "attribute">) =>
  attribute?.choiceOptions.map(({ label }) => label) ?? [];

// --- Values ---

/** A value of a parameter. */
export type ParameterValue = {
  /** A plain decimal, a quantity in its base unit; 0 for a choice. */
  number: string;
  choiceOptionId: string | null;
  /** As the attribute's values are shown: `300 mm`, or an option's label as it is now. */
  shown: string;
};
/** By symbol, in the parameters' order. */
export type ParameterValues = ReadonlyMap<string, ParameterValue>;

/** What stores a value: a parameter for its default, and a variant. */
export type StoredParameterValue = { value: Prisma.Decimal; choiceOptionId: string | null };

export const toParameterValue = (
  attribute: Pick<ParameterAttribute, "baseUnitSymbol" | "displayUnitSymbol"> | null,
  { value, choiceOptionId }: StoredParameterValue,
  label: string | undefined
): ParameterValue => ({
  number: value.toFixed(),
  choiceOptionId,
  shown: choiceOptionId === null ? showParameterNumber(attribute, value.toFixed()) : (label ?? "")
});

type WithDefault = Pick<DesignParameterRow, "attribute" | "defaultValue" | "defaultChoiceOptionId">;

export const defaultOf = ({ attribute, defaultValue: value, defaultChoiceOptionId: choiceOptionId }: WithDefault) =>
  toParameterValue(attribute, { value, choiceOptionId }, attribute?.choiceOptions.find(({ id }) => id === choiceOptionId)?.label);

export const defaultParameterValues = (parameters: Array<WithDefault & { symbol: string }>): Map<string, ParameterValue> =>
  new Map(parameters.map((parameter) => [parameter.symbol, defaultOf(parameter)]));

/** What a formula can use of them: a choice is no number, so a formula does not know its symbol. */
export const formulaValues = (values: ParameterValues): FormulaValues =>
  new Map(Array.from(values).flatMap(([symbol, { number, choiceOptionId }]) => (choiceOptionId === null ? [[symbol, number]] : [])));

export const defaultFormulaValues = (parameters: Array<WithDefault & { symbol: string }>): FormulaValues =>
  formulaValues(defaultParameterValues(parameters));

type Limits = Pick<DesignParameterRow, "attribute" | "minValue" | "maxValue" | "allowedValues">;

function isAllowed(value: Prisma.Decimal, { minValue, maxValue, allowedValues }: Limits): boolean {
  if (allowedValues.length > 0) return allowedValues.some((allowed) => allowed.equals(value));
  return !(minValue && value.lessThan(minValue)) && !(maxValue && value.greaterThan(maxValue));
}

function describeLimits({ attribute, minValue, maxValue, allowedValues }: Limits): Record<string, string> {
  const show = (value: Prisma.Decimal) => showParameterNumber(attribute, value.toFixed());
  if (allowedValues.length > 0) return { allowed: allowedValues.map(show).join(", ") };
  return {
    ...(minValue && { min: show(minValue) }),
    ...(maxValue && { max: show(maxValue) })
  };
}

/** A number, or a quantity in its base unit; `invalid-parameter-value` for a text that is none. */
export function readParameterDecimal(text: string, symbol: string, attribute: AttributeRow | null): Prisma.Decimal {
  const number = readParameterNumber(toParameterAttribute(attribute), text);
  if (number === null) {
    throw new DesignRuleError("invalid-parameter-value", { symbol, ...describeExpected(toParameterAttribute(attribute)) });
  }
  return new Prisma.Decimal(number).toDecimalPlaces(STORED_DECIMAL_PLACES);
}

/** A value that the parameter takes; `parameter-value-not-allowed` for another one, saying what it takes. */
export function readParameterValue(text: string, symbol: string, limits: Limits): StoredParameterValue {
  const { attribute } = limits;
  if (attribute?.type === "CHOICE") {
    const option = findChoice(attribute, text);
    if (option) return { value: new Prisma.Decimal(0), choiceOptionId: option.id };
    const allowed = optionLabels(limits).join(", ");
    throw new DesignRuleError("parameter-value-not-allowed", { symbol, value: text.trim(), allowed });
  }
  const value = readParameterDecimal(text, symbol, attribute);
  if (isAllowed(value, limits)) return { value, choiceOptionId: null };
  const shown = showParameterNumber(attribute, value.toFixed());
  throw new DesignRuleError("parameter-value-not-allowed", { symbol, value: shown, ...describeLimits(limits) });
}

/**
 * A value for every parameter: the one given, or its default. Refuses, naming the parameter, a value that
 * cannot be read (`invalid-parameter-value`), one outside the range, the list or the options
 * (`parameter-value-not-allowed`), and one for a symbol the design does not have (`parameter-not-found`).
 */
export function resolveParameterValues(
  parameters: DesignParameterRow[],
  given: GivenParameterValues = {}
): Map<string, ParameterValue> {
  const values = defaultParameterValues(parameters);
  const bySymbol = new Map(parameters.map((parameter) => [parameter.symbol, parameter]));
  for (const [symbol, text] of Object.entries(given)) {
    const parameter = bySymbol.get(symbol);
    if (!parameter) throw new DesignRuleError("parameter-not-found", { symbol });
    const { value: defaultValue, choiceOptionId: defaultChoiceOptionId } = readParameterValue(text, symbol, parameter);
    values.set(symbol, defaultOf({ attribute: parameter.attribute, defaultValue, defaultChoiceOptionId }));
  }
  return values;
}

/** The columns that hold a value of an attribute, in a part's value and in a BOM line's matcher alike. */
export const toAttributeColumns = (type: AttributeRow["type"], { number, choiceOptionId, shown }: ParameterValue) => ({
  numberValue: type === "NUMBER" ? number : null,
  quantityBaseValue: type === "QUANTITY" ? number : null,
  choiceOptionId,
  displayValue: shown
});

// --- Reading and locking ---

/** The attributes that a parameter can be linked to, by name. Authorized by `designs:read`, as the BOM dialog's are. */
export async function getParameterAttributes({
  userId,
  workspaceId
}: {
  userId: string;
  workspaceId: string;
}): Promise<ParameterAttribute[]> {
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:read" });
  const attributes = await workspaceDb(workspaceId).attribute.findMany({
    where: { workspaceId, type: { in: [...PARAMETER_ATTRIBUTE_TYPES] } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: parameterAttributeSelect
  });
  return attributes.map((attribute) => toParameterAttribute(attribute)!);
}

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
