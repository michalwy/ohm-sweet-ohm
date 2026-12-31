import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { authorizeWorkspacePermission } from "@/server/access-control/authorize";
import { createAscendingIds } from "@/server/db/ascendingIds";
import { numericArray } from "@/server/db/numericArray";
import { LARGE_TRANSACTION_OPTIONS, workspaceDb } from "@/server/db/prisma";
import {
  isFractionTyped,
  loadMatcherAttributes,
  lockRevision,
  matcherRow,
  nextSortOrder,
  parseLineDesignators,
  resolveMatcher,
  type BomLineItemInput,
  type ResolvedMatcher
} from "@/server/designs/bomLineItems";
import type { MatcherOperator } from "@/server/designs/bomMatcherEvaluation";
import { defaultFormulaValues, lockParametersOfRevision, type DesignParameterRow } from "@/server/designs/designParameters";
import { ruleDetails } from "@/server/designs/designRuleError";
import { lineQuantitySelect, readLineQuantity, showLineQuantity } from "@/server/designs/lineQuantities";
import { lockPartsInIdOrder } from "@/server/inventory/partLocks";
import { getShownValue, shownValueSelect } from "@/server/parts/attributeValues";
import {
  CHANGED_MEANWHILE,
  findNamed,
  SaveRefusals,
  staleFields,
  type SavePlace,
  type SaveRefusal
} from "@/server/recordSave";

/**
 * Saves everything somebody changed on a revision's bill of materials at once, or nothing (#809): the
 * revision's notes and its lines. For the app's BOM dialog; REST and MCP have the single calls, whose rules
 * these are (`bomLineItems.ts`). What it shares with the other saves of whole records is in `recordSave.ts`.
 *
 * A change sends what the person saw (`seen`) beside what they typed (`set`), and is refused as
 * `changed-meanwhile` where the BOM now holds something else. What a line is matched by, its `spec`, is one
 * value: the category, the pinned part and the matchers only mean something together. A line that the save
 * does not name is left alone.
 *
 * The number of statements does not grow with the lines.
 */

/** What a line is matched by. */
export type BomSpecInput = Pick<BomLineItemInput, "categoryId" | "pinnedPartId" | "matchers">;

/** A line as the person saw it: `value` is a matcher's value as it was shown. */
export type SeenBomLine = {
  designators: string;
  quantityPerDesignator: string;
  notes: string | null;
  spec: {
    categoryId: string | null;
    pinnedPartId: string | null;
    /** With a parameter (#829), by its symbol, the value is that of its default and is not compared. */
    matchers: Array<{ attributeId: string; operator: MatcherOperator; value: string | null; parameter?: string | null }>;
  };
};

type LineFields = { designators: string; quantityPerDesignator: string; notes?: string | null; spec: BomSpecInput };

export type SaveBomInput = {
  workspaceId: string;
  userId: string;
  revision: { id: string; change?: { seen: { notes: string | null }; set: { notes?: string | null } } };
  lines?: {
    added?: LineFields[];
    changed?: Array<{ id: string; seen: SeenBomLine; set: Partial<LineFields> }>;
    removed?: Array<{ id: string; seen: SeenBomLine }>;
  };
};

type On = "revision" | "line";
type Place = SavePlace<On>;
/** A refused matcher is named by its position in the spec that was sent, as the field `matchers.0`. */
export type BomSaveRefusal = SaveRefusal<On>;

const ON_REVISION: Place = { on: "revision" };

const lineSelect = {
  id: true,
  designators: true,
  quantity: true,
  ...lineQuantitySelect,
  notes: true,
  categoryId: true,
  pinnedPartId: true,
  matchers: { select: { attributeId: true, operator: true, parameter: { select: { symbol: true } }, ...shownValueSelect } }
} as const satisfies Prisma.BomLineItemSelect;
type StoredLine = Prisma.BomLineItemGetPayload<{ select: typeof lineSelect }>;

/** What the save judges against, read under the locks. */
type BomState = {
  /** The design's parameters, which formulas (#826) and matchers (#829) use. */
  parameters: DesignParameterRow[];
  notes: string | null;
  lines: StoredLine[];
  /** Whether each part that a line is pinned to is divisible. */
  divisible: Map<string, boolean>;
  categoryIds: Set<string>;
  attributes: Awaited<ReturnType<typeof loadMatcherAttributes>>;
};

export async function saveBom(input: SaveBomInput): Promise<{ revisionId: string }> {
  const { workspaceId, userId, revision } = input;
  await authorizeWorkspacePermission({ userId, workspaceId, permission: "designs:write" });

  return workspaceDb(workspaceId).$transaction(async (tx) => {
    const plan = planSave(input, await lockBom(tx, input));

    if (plan.notes !== undefined) {
      await tx.designRevision.update({ where: { id: revision.id }, data: { notes: plan.notes } });
    }
    await writeLines(tx, workspaceId, revision.id, plan);
    return { revisionId: revision.id };
  }, LARGE_TRANSACTION_OPTIONS);
}

/** The design's parameters, the revision, its lines and the parts they are pinned to, locked in this order and then read. */
async function lockBom(tx: Prisma.TransactionClient, input: SaveBomInput): Promise<BomState> {
  const { workspaceId, revision } = input;
  const parameters = await lockParametersOfRevision(tx, workspaceId, revision.id);
  if (!(await lockRevision(tx, workspaceId, revision.id))) {
    const refusals = new SaveRefusals<On>();
    refusals.add(ON_REVISION, [], "revision-not-found");
    refusals.assertNone();
  }
  await tx.$queryRaw`SELECT id FROM "BomLineItem" WHERE "revisionId" = ${revision.id} ORDER BY id FOR UPDATE`;
  const { notes } = await tx.designRevision.findUniqueOrThrow({ where: { id: revision.id }, select: { notes: true } });
  const lines = await tx.bomLineItem.findMany({ where: { revisionId: revision.id }, select: lineSelect });

  const { added = [], changed = [] } = input.lines ?? {};
  const specs = [...added, ...changed.map(({ set }) => set)].flatMap(({ spec }) => (spec ? [spec] : []));
  const named = new Set(changed.map(({ id }) => id));
  const partIds = present([
    ...specs.map((spec) => spec.pinnedPartId),
    ...lines.map((line) => (named.has(line.id) ? line.pinnedPartId : null))
  ]);
  await lockPartsInIdOrder(tx, workspaceId, partIds);
  const parts = await tx.part.findMany({
    where: { workspaceId, id: { in: partIds } },
    select: { id: true, divisible: true }
  });
  const categories = await tx.partCategory.findMany({
    where: { workspaceId, id: { in: present(specs.map((spec) => spec.categoryId)) } },
    select: { id: true }
  });
  return {
    parameters,
    notes,
    lines,
    divisible: new Map(parts.map((part) => [part.id, part.divisible])),
    categoryIds: new Set(categories.map(({ id }) => id)),
    attributes: await loadMatcherAttributes(
      tx,
      workspaceId,
      specs.flatMap((spec) => spec.matchers.map((matcher) => matcher.attributeId))
    )
  };
}

const present = (ids: Array<string | null | undefined>) => [...new Set(ids.filter((id): id is string => Boolean(id)))];

const LINE_FIELDS = {
  designators: (line: SeenBomLine) => line.designators,
  quantityPerDesignator: (line: SeenBomLine) => line.quantityPerDesignator,
  notes: (line: SeenBomLine) => line.notes,
  // As one text, whatever order the matchers are in.
  spec: ({ spec }: SeenBomLine) =>
    JSON.stringify([
      spec.categoryId,
      spec.pinnedPartId,
      spec.matchers
        .map(({ attributeId, operator, value, parameter }) =>
          JSON.stringify([attributeId, operator, parameter ? { parameter } : value])
        )
        .sort()
    ])
};
const LINE_FIELD_NAMES = ["designators", "quantityPerDesignator", "spec", "notes"] as const;

const lineAsRead = (line: StoredLine): SeenBomLine => ({
  designators: line.designators,
  quantityPerDesignator: showLineQuantity(line),
  notes: line.notes,
  spec: {
    categoryId: line.categoryId,
    pinnedPartId: line.pinnedPartId,
    matchers: line.matchers.map((matcher) => ({
      attributeId: matcher.attributeId,
      operator: matcher.operator,
      parameter: matcher.parameter?.symbol ?? null,
      value: getShownValue(matcher)
    }))
  }
});

const readNotes = (notes: string | null | undefined) => notes?.trim() || null;

type SavePlan = ReturnType<typeof planSave>;

/** Reads and judges everything that was sent against the BOM as it is. */
function planSave(input: SaveBomInput, state: BomState) {
  const refusals = new SaveRefusals<On>((error) => ruleDetails(error).errorDetails);
  const { added = [], changed = [], removed = [] } = input.lines ?? {};
  const taken = new Set<string>();
  const find = <Named extends { id: string }>(list: "changed" | "removed", named: Named[]) =>
    findNamed(refusals, { on: "line", list, notFound: "line-item-not-found" }, state.lines, named, taken);

  const plan = {
    notes: planNotes(refusals, input.revision.change, state.notes),
    removed: find("removed", removed).map(({ row, named, place }) => {
      const stale = staleFields(LINE_FIELDS, [...LINE_FIELD_NAMES], named.seen, lineAsRead(row));
      if (stale.length > 0) refusals.add(place, stale, CHANGED_MEANWHILE);
      return row.id;
    }),
    changed: find("changed", changed).flatMap(({ row, named, place }) => {
      const { seen, set } = named;
      const sent = LINE_FIELD_NAMES.filter((field) => set[field] !== undefined);
      if (sent.length === 0) return [];
      const stale = staleFields(LINE_FIELDS, sent, seen, lineAsRead(row));
      if (stale.length > 0) refusals.add(place, stale, CHANGED_MEANWHILE);
      const line = planLine(refusals, place, set, row, state);
      return line ? [{ id: row.id, ...line }] : [];
    }),
    added: added.flatMap((fields, index) => {
      const line = planLine(refusals, { on: "line", list: "added", index }, fields, null, state);
      return line ? [line] : [];
    })
  };
  refusals.assertNone();
  return plan;
}

/** The notes to write, or undefined when they were not sent. */
function planNotes(refusals: SaveRefusals<On>, change: SaveBomInput["revision"]["change"], now: string | null) {
  if (!change || change.set.notes === undefined) return undefined;
  if (change.seen.notes !== now) refusals.add(ON_REVISION, ["notes"], CHANGED_MEANWHILE);
  return readNotes(change.set.notes);
}

/** A line as it will be: what was sent over what is stored. Undefined when it was refused. */
function planLine(
  refusals: SaveRefusals<On>,
  place: Place,
  set: Partial<LineFields>,
  stored: StoredLine | null,
  state: BomState
) {
  const designators =
    set.designators === undefined && stored
      ? stored
      : refusals.check(place, ["designators"], () => {
          const text = set.designators ?? "";
          return { designators: text.trim(), quantity: parseLineDesignators(text).quantity };
        });
  const lineQuantity =
    set.quantityPerDesignator === undefined && stored
      ? stored
      : refusals.check(place, ["quantityPerDesignator"], () =>
          readLineQuantity(set.quantityPerDesignator, defaultFormulaValues(state.parameters))
        );

  const { spec } = set;
  const matchers = spec && planMatchers(refusals, place, spec, state);
  if (spec?.categoryId && !state.categoryIds.has(spec.categoryId)) refusals.add(place, ["category"], "category-not-found");
  const pinnedPartId = spec ? spec.pinnedPartId || null : (stored?.pinnedPartId ?? null);
  const isDivisible = pinnedPartId ? state.divisible.get(pinnedPartId) : true;
  if (isDivisible === undefined) refusals.add(place, ["pinnedPart"], "part-not-found");
  // Only a divisible part is used in fractions (#418).
  if (
    isDivisible === false &&
    lineQuantity &&
    isFractionTyped(lineQuantity) &&
    (spec !== undefined || set.quantityPerDesignator !== undefined)
  ) {
    refusals.add(place, ["quantityPerDesignator"], "fractional-quantity-not-allowed");
  }
  if (!designators || !lineQuantity) return undefined;

  return {
    designators: designators.designators,
    quantity: designators.quantity,
    quantityPerDesignator: lineQuantity.quantityPerDesignator,
    quantityFormula: lineQuantity.quantityFormula,
    notes: set.notes === undefined ? (stored?.notes ?? null) : readNotes(set.notes),
    categoryId: spec ? spec.categoryId || null : (stored?.categoryId ?? null),
    pinnedPartId,
    /** Undefined to leave them as they are. */
    matchers
  };
}

function planMatchers(refusals: SaveRefusals<On>, place: Place, { matchers }: BomSpecInput, { attributes, parameters }: BomState) {
  const taken = new Set<string>();
  return matchers.flatMap((matcher, index): ResolvedMatcher[] => {
    const resolved = refusals.check(place, [`matchers.${index}`], () => {
      if (taken.has(matcher.attributeId)) throw new Error("duplicate-matcher-attribute");
      taken.add(matcher.attributeId);
      return resolveMatcher(attributes.get(matcher.attributeId), matcher, parameters);
    });
    return resolved ? [resolved] : [];
  });
}

async function writeLines(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  revisionId: string,
  { added, changed, removed }: SavePlan
) {
  if (removed.length > 0) await tx.bomLineItem.deleteMany({ where: { revisionId, id: { in: removed } } });
  if (changed.length > 0) {
    await tx.$executeRaw`
      UPDATE "BomLineItem" line
      SET "designators" = change.designators,
          "quantity" = change.quantity,
          "quantityPerDesignator" = change.per_designator,
          "quantityFormula" = change.formula,
          "notes" = change.notes,
          "categoryId" = change.category_id,
          "pinnedPartId" = change.pinned_part_id,
          "updatedAt" = ${new Date()}
      FROM UNNEST(
        ${changed.map(({ id }) => id)}::text[],
        ${changed.map(({ designators }) => designators)}::text[],
        ${changed.map(({ quantity }) => quantity)}::int[],
        ${numericArray(changed.map(({ quantityPerDesignator }) => quantityPerDesignator))},
        ${changed.map(({ quantityFormula }) => quantityFormula)}::text[],
        ${changed.map(({ notes }) => notes)}::text[],
        ${changed.map(({ categoryId }) => categoryId)}::text[],
        ${changed.map(({ pinnedPartId }) => pinnedPartId)}::text[]
      ) AS change(id, designators, quantity, per_designator, formula, notes, category_id, pinned_part_id)
      WHERE line.id = change.id AND line."revisionId" = ${revisionId}
    `;
  }

  const respecified = changed.flatMap(({ id, matchers }) => (matchers ? [{ id, matchers }] : []));
  if (respecified.length > 0) {
    await tx.bomMatcher.deleteMany({ where: { lineItemId: { in: respecified.map(({ id }) => id) } } });
  }

  const ids = createAscendingIds(added.length);
  if (added.length > 0) {
    const first = await nextSortOrder(tx, revisionId);
    await tx.bomLineItem.createMany({
      data: added.map((line, index) => ({
        id: ids[index]!,
        designators: line.designators,
        quantity: line.quantity,
        quantityPerDesignator: line.quantityPerDesignator,
        quantityFormula: line.quantityFormula,
        notes: line.notes,
        categoryId: line.categoryId,
        pinnedPartId: line.pinnedPartId,
        workspaceId,
        revisionId,
        sortOrder: first + index
      }))
    });
  }

  const matchers = [...respecified, ...added.map((line, index) => ({ id: ids[index]!, matchers: line.matchers ?? [] }))].flatMap(
    (line) => line.matchers.map((matcher) => ({ ...matcherRow(workspaceId, matcher), lineItemId: line.id }))
  );
  if (matchers.length > 0) {
    const matcherIds = createAscendingIds(matchers.length);
    await tx.bomMatcher.createMany({ data: matchers.map((matcher, index) => ({ ...matcher, id: matcherIds[index]! })) });
  }
}
