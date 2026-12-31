import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { authorizeWorkspacePermission } from "@/server/access-control/authorize";
import { workspaceDb } from "@/server/db/prisma";
import {
  designParameterOrder,
  designParameterSelect,
  isChoice,
  readParameterDecimal,
  toParameterSummary,
  type DesignParameterInput,
  type DesignParameterRow,
  type DesignParameterSummary
} from "@/server/designs/designParameters";
import {
  findParameterAttribute,
  loadParameterAttributes,
  readParameter,
  saveDesignParameters,
  type ParameterAttributes
} from "@/server/designs/designParameterSave";
import { DesignRuleError, ruleDetails } from "@/server/designs/designRuleError";
import { createDesign } from "@/server/designs/designs";
import {
  CHANGED_MEANWHILE,
  findNamed,
  SaveRefusals,
  staleFields,
  type SavePlace,
  type SaveRefusal
} from "@/server/recordSave";

/**
 * Saves everything somebody changed on a design at once, or nothing (#828): its name and description and its
 * parameters. It also creates a design with them. For the app's design dialog; REST and MCP have
 * `createDesign` and `updateDesign`, whose rules these are (`designParameterSave.ts`). What it shares with the
 * other saves of whole records is in `recordSave.ts`.
 *
 * A change sends what the person saw (`seen`) beside what they typed (`set`), and is refused as
 * `changed-meanwhile` where the design now holds something else. A parameter that the save does not name is left
 * alone, and new ones come last.
 */

type SeenDesign = { name: string; description: string | null };
export type SeenParameter = Omit<DesignParameterSummary, "id" | "attribute" | "attributeId"> & {
  /** Left out by a page that was open before there was one (#829). */
  attributeId?: string | null;
};
type ParameterFields = Omit<DesignParameterInput, "id">;

export type SaveDesignInput = {
  workspaceId: string;
  userId: string;
  design:
    | { id: string; change?: { seen: SeenDesign; set: { name?: string; description?: string | null } } }
    | { create: { name: string; description?: string | null; catalogNumber: string } };
  parameters?: {
    added?: ParameterFields[];
    changed?: Array<{ id: string; seen: SeenParameter; set: Partial<ParameterFields> }>;
    removed?: Array<{ id: string; seen: SeenParameter }>;
  };
};

type On = "design" | "parameter";
type Place = SavePlace<On>;
export type DesignSaveRefusal = SaveRefusal<On>;

const ON_DESIGN: Place = { on: "design" };

const collectRefusals = () =>
  new SaveRefusals<On>((error) => ruleDetails(error).errorDetails);

const DESIGN_FIELDS = {
  name: ({ name }: SeenDesign) => name,
  description: ({ description }: SeenDesign) => description
};
const PARAMETER_FIELDS = {
  name: (parameter: SeenParameter) => parameter.name,
  symbol: (parameter: SeenParameter) => parameter.symbol,
  unit: (parameter: SeenParameter) => parameter.unit,
  attributeId: (parameter: SeenParameter) => parameter.attributeId ?? null,
  defaultValue: (parameter: SeenParameter) => parameter.defaultValue,
  minValue: (parameter: SeenParameter) => parameter.minValue,
  maxValue: (parameter: SeenParameter) => parameter.maxValue,
  allowedValues: (parameter: SeenParameter) => parameter.allowedValues.join()
};
const PARAMETER_FIELD_NAMES = Object.keys(PARAMETER_FIELDS) as Array<keyof typeof PARAMETER_FIELDS>;

/** `newPart` is what a new design's output part needs beside what somebody types. */
export async function saveDesign(
  input: SaveDesignInput,
  newPart: () => Promise<{ workspaceName: string; unitId: string }>
): Promise<{ designId: string }> {
  const { workspaceId, userId, design } = input;
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:write" });
  return "create" in design ? createWhole(input, design.create, await newPart()) : updateWhole(input, design);
}

async function createWhole(
  { workspaceId, userId, parameters }: SaveDesignInput,
  design: Extract<SaveDesignInput["design"], { create: unknown }>["create"],
  part: { workspaceName: string; unitId: string }
): Promise<{ designId: string }> {
  const refusals = collectRefusals();
  const added = parameters?.added ?? [];
  if (!design.name.trim()) refusals.add(ON_DESIGN, ["name"], "name-required");
  if (!design.catalogNumber.trim()) refusals.add(ON_DESIGN, ["catalogNumber"], "catalog-number-required");
  checkParameters(
    refusals,
    added.map((fields, index) => ({ fields, place: { on: "parameter", list: "added", index } })),
    await loadParameterAttributes(workspaceDb(workspaceId), workspaceId, added)
  );
  refusals.assertNone();

  const created = await createDesign({ workspaceId, userId, ...design, ...part, parameters: added });
  if (created.ok) return { designId: created.id };
  const isTaken = created.error === "catalog_number_taken";
  refusals.add(ON_DESIGN, isTaken ? ["catalogNumber"] : [], created.error.replaceAll("_", "-"));
  refusals.assertNone();
  throw new Error(created.error);
}

async function updateWhole(
  input: SaveDesignInput,
  { id, change }: Extract<SaveDesignInput["design"], { id: string }>
): Promise<{ designId: string }> {
  const { workspaceId } = input;
  return workspaceDb(workspaceId).$transaction(async (tx) => {
    const refusals = collectRefusals();
    await tx.$queryRaw`SELECT id FROM "Design" WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
    const design = await tx.design.findFirst({
      where: { id, workspaceId },
      select: { name: true, description: true, parameters: { orderBy: [...designParameterOrder], select: designParameterSelect } }
    });
    if (!design) {
      refusals.add(ON_DESIGN, [], "design-not-found");
      refusals.assertNone();
      throw new Error("design-not-found");
    }

    if (change) {
      const sent = (["name", "description"] as const).filter((field) => change.set[field] !== undefined);
      const stale = staleFields(DESIGN_FIELDS, sent, change.seen, design);
      if (stale.length > 0) refusals.add(ON_DESIGN, stale, CHANGED_MEANWHILE);
      if (change.set.name !== undefined && !change.set.name.trim()) refusals.add(ON_DESIGN, ["name"], "name-required");
    }
    const { added = [], changed = [] } = input.parameters ?? {};
    const named = [...added, ...changed.map(({ set }) => set), ...design.parameters];
    const attributes = await loadParameterAttributes(tx, workspaceId, named);
    const parameters = planParameters(refusals, input.parameters, design.parameters, attributes);
    refusals.assertNone();

    if (parameters) await saveParameters(tx, refusals, workspaceId, id, parameters);
    if (change) {
      const { name, description } = change.set;
      await tx.design.update({
        where: { id },
        data: { name: name?.trim(), description: description === undefined ? undefined : description?.trim() || null }
      });
    }
    return { designId: id };
  });
}

type PlannedParameter = { fields: DesignParameterInput; place: Place | null; stored: DesignParameterSummary | null };
/**
 * A stored parameter as if it had been typed. Numbers without a unit, which mean the same whatever the parameter
 * is linked to next.
 */
const asTyped = (row: DesignParameterRow): DesignParameterInput => ({
  id: row.id,
  name: row.name,
  symbol: row.symbol,
  unit: row.unit,
  attributeId: row.attributeId,
  defaultValue: isChoice(row) ? toParameterSummary(row).defaultValue : row.defaultValue.toFixed(),
  minValue: row.minValue?.toFixed(),
  maxValue: row.maxValue?.toFixed(),
  allowedValues: row.allowedValues.map((value) => value.toFixed())
});

type ParameterPlan = { kept: PlannedParameter[]; removed: Array<{ row: DesignParameterSummary; place: Place }> };

/** All parameters as they will be, in their order; null when nothing about them was sent. */
function planParameters(
  refusals: SaveRefusals<On>,
  sent: SaveDesignInput["parameters"],
  rows: DesignParameterRow[],
  attributes: ParameterAttributes
): ParameterPlan | null {
  const { added = [], changed = [], removed = [] } = sent ?? {};
  if (added.length + changed.length + removed.length === 0) return null;
  const stored = rows.map(toParameterSummary);
  const taken = new Set<string>();
  const find = <Named extends { id: string }>(list: "changed" | "removed", named: Named[]) =>
    findNamed(refusals, { on: "parameter", list, notFound: "parameter-not-found" }, stored, named, taken);

  const gone = find("removed", removed);
  for (const { row, named, place } of gone) {
    const stale = staleFields(PARAMETER_FIELDS, PARAMETER_FIELD_NAMES, named.seen, row);
    if (stale.length > 0) refusals.add(place, stale, CHANGED_MEANWHILE);
  }
  const edited = new Map(find("changed", changed).map((change) => [change.row.id, change]));
  for (const { row, named, place } of edited.values()) {
    const fields = PARAMETER_FIELD_NAMES.filter((field) => named.set[field] !== undefined);
    const stale = staleFields(PARAMETER_FIELDS, fields, named.seen, row);
    if (stale.length > 0) refusals.add(place, stale, CHANGED_MEANWHILE);
  }

  const goneIds = new Set(gone.map(({ row }) => row.id));
  const kept: PlannedParameter[] = [
    ...stored
      .filter(({ id }) => !goneIds.has(id))
      .map((row) => {
        const change = edited.get(row.id);
        return { fields: { ...asTyped(rows.find(({ id }) => id === row.id)!), ...change?.named.set }, place: change?.place ?? null, stored: row };
      }),
    ...added.map((fields, index) => ({ fields, place: { on: "parameter", list: "added", index } as const, stored: null }))
  ];
  checkParameters(refusals, kept, attributes);
  return { kept, removed: gone };
}

/** Which fields of a parameter a rule's refusal is about. */
const FIELDS_OF_CODE: Record<string, string[]> = {
  "invalid-parameter-symbol": ["symbol"],
  "parameter-name-required": ["name"],
  "parameter-attribute-type": ["attributeId"],
  "invalid-parameter-value": ["defaultValue"],
  "parameter-value-not-allowed": ["defaultValue"]
};

/** Every parameter that was sent, on its own, and that no symbol comes twice. One without a place was not sent. */
function checkParameters(
  refusals: SaveRefusals<On>,
  parameters: Array<{ fields: DesignParameterInput; place: Place | null }>,
  attributes: ParameterAttributes
) {
  const bySymbol = new Map<string, Place | null>();
  for (const { fields, place } of parameters) {
    const symbol = fields.symbol.trim();
    const twice = bySymbol.has(symbol) ? (place ?? bySymbol.get(symbol)) : null;
    if (twice) refusals.add(twice, ["symbol"], "duplicate-parameter-symbol", { symbol });
    bySymbol.set(symbol, place);
    if (!place) continue;

    const attribute = refusals.check(place, ["attributeId"], () => findParameterAttribute(fields, attributes));
    if (attribute === undefined) continue;
    const limits = { minValue: [fields.minValue], maxValue: [fields.maxValue], allowedValues: fields.allowedValues ?? [] };
    const areRead = Object.entries(limits).map(([field, texts]) =>
      refusals.check(place, [field], () => {
        for (const text of texts) if (text?.trim() && !isChoice({ attribute })) readParameterDecimal(text, symbol, attribute);
        return true;
      })
    );
    if (areRead.includes(undefined)) continue;
    try {
      readParameter(fields, attributes);
    } catch (error) {
      if (!(error instanceof DesignRuleError)) throw error;
      const given = Object.entries(limits).flatMap(([field, texts]) => (texts.some((text) => text?.trim()) ? [field] : []));
      refusals.add(place, FIELDS_OF_CODE[error.message] ?? given, error.message, error.details);
    }
  }
}

/** Writes them all, with a refusal for a formula or a variant that stands in the way at the parameter it is about. */
async function saveParameters(
  tx: Prisma.TransactionClient,
  refusals: SaveRefusals<On>,
  workspaceId: string,
  designId: string,
  { kept, removed }: ParameterPlan
) {
  try {
    await saveDesignParameters(tx, workspaceId, designId, kept.map(({ fields }) => fields));
  } catch (error) {
    if (!(error instanceof DesignRuleError)) throw error;
    // It names the parameter by the symbol that is stored.
    const { symbol } = error.details;
    const gone = removed.find(({ row }) => row.symbol === symbol);
    const renamed = kept.find(({ stored }) => stored?.symbol === symbol);
    refusals.add(gone?.place ?? renamed?.place ?? ON_DESIGN, gone || !renamed ? [] : ["symbol"], error.message, error.details);
    refusals.assertNone();
  }
}
