// Isomorphic: what the large BOM dialog (#809) holds of a revision and its lines, what counts as changed, and
// what it sends to the save of a whole BOM. No React and no server code here.

import { MATCHER_OPERATOR_SYMBOLS, MATCHER_OPERATORS_BY_TYPE, type MatcherOperator } from "@/lib/bomMatcherOperators";
import { parseDesignatorRange } from "@/lib/designators";
import { readPlainDecimal } from "@/lib/plainDecimal";
import { defaultNumbers, describeDefaults } from "@/lib/designParameterValues";
import { evaluateFormula, formulaSymbols, parseFormula } from "@/lib/quantityFormula";
import {
  changedFields,
  compareText,
  noLinePlaces,
  pickTexts,
  placeRefusals,
  rebaseLines,
  textOrNull,
  type EditedLine,
  type EditProblem,
  type LinePlaces,
  type StoredText
} from "@/lib/recordEdit";
import type { BomLineItemSummary } from "@/server/designs/bomLineItems";
import type { BomSaveRefusal, BomSpecInput, SaveBomInput, SeenBomLine } from "@/server/designs/bomSave";
import type { DesignParameterSummary } from "@/server/designs/designParameters";
import type { DesignRevisionSummary } from "@/server/designs/designs";
import type { AttributeListItem } from "@/server/parts/attributeMutations";

const LINE_FIELDS = ["designators", "quantityPerDesignator", "notes"] as const;
export type BomLineField = (typeof LINE_FIELDS)[number];
/** What a line is matched by, as one field: its parts only mean something together. */
export const SPEC = "spec";

type LineTexts = Record<BomLineField, string>;

export type BomMatcherRow = {
  key: string;
  /** Empty until one is chosen: such a row is not sent. */
  attributeId: string;
  attributeName: string;
  operator: MatcherOperator;
  /** The symbol of the design's parameter it compares with (#829); null for a value of its own. */
  parameter: string | null;
  /** With a parameter, that of its default. */
  value: string;
};

export type BomSpec = {
  category: { id: string; name: string } | null;
  pinnedPart: BomLineItemSummary["pinnedPart"];
  /** Kept while a part is pinned, though they do not count then. */
  matchers: BomMatcherRow[];
};

export type BomLine = EditedLine<BomLineItemSummary> & { text: LineTexts; spec: BomSpec };

/** A revision with its lines, as the dialog reads it. */
export type BomRecord = {
  revision: Pick<DesignRevisionSummary, "id" | "notes">;
  /** The design's: what a formula may use (#828). */
  parameters: DesignParameterSummary[];
  lines: BomLineItemSummary[];
};

export type BomForm = {
  /** As it was read. A BOM belongs to a revision that is there, so only a form that nobody read has none. */
  stored: BomRecord | null;
  notes: string;
  lines: BomLine[];
  /** How many new lines were made, for their keys. */
  newLines: number;
};

type SaveLines = Required<NonNullable<SaveBomInput["lines"]>>;

const lineTexts = (line: BomLineItemSummary): LineTexts => ({
  designators: line.designators,
  quantityPerDesignator: line.quantityPerDesignator,
  notes: line.notes ?? ""
});

/** What a saved line is matched by. */
export const openLineSpec = ({ category, pinnedPart, matchers }: BomLineItemSummary): BomSpec => ({
  category,
  pinnedPart,
  matchers: matchers.map(({ id, attributeId, attributeName, operator, parameter, displayValue }) => ({
    key: id,
    attributeId,
    attributeName,
    operator,
    parameter,
    value: displayValue ?? ""
  }))
});

export function openBomForm(stored: BomRecord): BomForm {
  return {
    stored,
    notes: stored.revision.notes ?? "",
    lines: stored.lines.map((line) => ({
      key: line.id,
      stored: line,
      isRemoved: false,
      text: lineTexts(line),
      spec: openLineSpec(line)
    })),
    newLines: 0
  };
}

// --- Typing ---

export function setLineField(form: BomForm, key: string, field: BomLineField, value: string): BomForm {
  return {
    ...form,
    lines: form.lines.map((line) => (line.key === key ? { ...line, text: { ...line.text, [field]: value } } : line))
  };
}

export function setLineSpec(form: BomForm, key: string, spec: BomSpec): BomForm {
  return { ...form, lines: form.lines.map((line) => (line.key === key ? { ...line, spec } : line)) };
}

export function addBomLine(form: BomForm): { form: BomForm; key: string } {
  const key = `new-${form.newLines + 1}`;
  const line: BomLine = {
    key,
    stored: null,
    isRemoved: false,
    text: { designators: "", quantityPerDesignator: "1", notes: "" },
    spec: { category: null, pinnedPart: null, matchers: [] }
  };
  return { form: { ...form, lines: [...form.lines, line], newLines: form.newLines + 1 }, key };
}

/** Matchers compare attributes of the category, so another category starts without any. */
export function setSpecCategory(spec: BomSpec, category: BomSpec["category"]): BomSpec {
  return category?.id === spec.category?.id ? spec : { ...spec, category, matchers: [] };
}

export function addMatcher(spec: BomSpec): BomSpec {
  const taken = new Set(spec.matchers.map(({ key }) => key));
  let number = spec.matchers.length + 1;
  while (taken.has(`new-${number}`)) number += 1;
  const row: BomMatcherRow = {
    key: `new-${number}`,
    attributeId: "",
    attributeName: "",
    operator: "EQ",
    parameter: null,
    value: ""
  };
  return { ...spec, matchers: [...spec.matchers, row] };
}

export function setMatcher(
  spec: BomSpec,
  key: string,
  change: Partial<Pick<BomMatcherRow, "operator" | "parameter" | "value">>
): BomSpec {
  return { ...spec, matchers: spec.matchers.map((row) => (row.key === key ? { ...row, ...change } : row)) };
}

/** Another attribute takes other values, and perhaps not the operator. */
export function setMatcherAttribute(
  spec: BomSpec,
  key: string,
  attribute: Pick<AttributeListItem, "id" | "name" | "type"> | null
): BomSpec {
  const operators = attribute ? MATCHER_OPERATORS_BY_TYPE[attribute.type] : [];
  return {
    ...spec,
    matchers: spec.matchers.map((row) => {
      if (row.key !== key || row.attributeId === (attribute?.id ?? "")) return row;
      return {
        key,
        attributeId: attribute?.id ?? "",
        attributeName: attribute?.name ?? "",
        operator: operators.includes(row.operator) ? row.operator : "EQ",
        parameter: null,
        value: ""
      };
    })
  };
}

/** The parameters that a matcher of this attribute can compare with: those whose values are the attribute's (#829). */
export const parametersOfAttribute = (parameters: DesignParameterSummary[], attributeId: string) =>
  parameters.filter((parameter) => attributeId !== "" && parameter.attributeId === attributeId);

/** What a matcher compares with: its value, or its parameter with the default, `C (red)`. */
export const describeMatcherValue = ({ parameter, value }: Pick<BomMatcherRow, "parameter" | "value">) =>
  parameter === null ? value : `${parameter} (${value})`;

/** Whether what a line matches or takes depends on the design's parameters, so that a count is one at the defaults. */
export const usesParameters = (spec: Pick<BomSpec, "pinnedPart" | "matchers">, quantity: string) =>
  isQuantityFormula(quantity) || (!spec.pinnedPart && spec.matchers.some(({ parameter }) => parameter !== null));

export function removeMatcher(spec: BomSpec, key: string): BomSpec {
  return { ...spec, matchers: spec.matchers.filter((row) => row.key !== key) };
}

// --- What a line says of itself ---

/** How many designators a text names, or null when it cannot be read. */
export function countDesignators(text: string): number | null {
  try {
    return parseDesignatorRange(text).quantity;
  } catch {
    return null;
  }
}

const readPositive = (typed: string) => {
  const amount = Number(readPlainDecimal(typed) ?? 0);
  return amount > 0 ? amount : null;
};

/** Whether a quantity is one that is worked out from the design's parameters (#826), and not a number. */
export const isQuantityFormula = (typed: string) => readPlainDecimal(typed) === null && parseFormula(typed) !== null;

/** So many decimals of a quantity are shown; the server works with more. */
const SHOWN_DECIMALS = 9;
const roundShown = (quantity: number) => Math.round(quantity * 10 ** SHOWN_DECIMALS) / 10 ** SHOWN_DECIMALS;

export type FormulaAtDefaults =
  /** `values` are the defaults that the formula uses, as `L=1`; empty when it uses none. */
  | { quantity: string; values: string }
  | { code: string; details?: Record<string, string> };

/**
 * What a quantity that is not a number comes to at the default values, or why it comes to nothing (#828): the
 * same codes as the server's. Null for a number, and while there is nothing. A formula that cannot be worked out
 * at the defaults can be saved all the same, for it may be meant for other values.
 */
export function formulaAtDefaults(typed: string, parameters: DesignParameterSummary[]): FormulaAtDefaults | null {
  if (!typed.trim() || readPlainDecimal(typed) !== null) return null;
  const formula = parseFormula(typed);
  if (!formula) return { code: "invalid-quantity-per-designator" };
  const symbols = formulaSymbols(formula);
  // A choice is no number, so a formula does not know its symbol.
  const defaults = defaultNumbers(parameters);
  const used = parameters.filter(({ symbol }) => defaults.has(symbol) && symbols.delete(symbol));
  const [unknown] = symbols;
  if (unknown !== undefined) return { code: "formula-symbol-unknown", details: { symbol: unknown } };
  try {
    return { quantity: evaluateFormula(formula, defaults, SHOWN_DECIMALS), values: describeDefaults(used) };
  } catch (error) {
    return { code: (error as Error).message };
  }
}

/**
 * How many designators take how much: a formula in brackets, as it was written, with what it comes to for one
 * unit at the default values. For a quantity that is not one piece each.
 */
export function describeQuantity(count: number, each: string, parameters: DesignParameterSummary[]): string {
  if (!isQuantityFormula(each)) return `${count} × ${each.trim()}`;
  const result = formulaAtDefaults(each, parameters);
  const total = result && "quantity" in result ? ` = ${roundShown(count * Number(result.quantity))}` : "";
  return `${count} × (${each.trim()})${total}`;
}

/** How much of its part a line takes for one unit built, or null for a formula and while something of it cannot be read. */
export function quantityPerUnit({ text }: Pick<BomLine, "text">): number | null {
  const count = countDesignators(text.designators);
  const each = readPositive(text.quantityPerDesignator);
  return count && each ? roundShown(count * each) : null;
}

/** What a line is matched by, in words; empty when by nothing. */
export function describeSpec({ category, pinnedPart, matchers }: BomSpec): string {
  if (pinnedPart) return pinnedPart.catalogNumber;
  return [
    ...(category ? [category.name] : []),
    ...matchers
      .filter((row) => row.attributeId)
      .map((row) => `${row.attributeName} ${MATCHER_OPERATOR_SYMBOLS[row.operator]} ${describeMatcherValue(row)}`)
  ].join(", ");
}

/** The matchers that are filled in, which is what the preview of matching parts goes by. */
export function readySpec({ category, pinnedPart, matchers }: BomSpec): BomSpecInput {
  return {
    categoryId: category?.id ?? null,
    pinnedPartId: pinnedPart?.id ?? null,
    matchers: matchers.filter((row) => row.attributeId && isFilledIn(row)).map(toMatcherInput)
  };
}

const isFilledIn = ({ parameter, value }: BomMatcherRow) => parameter !== null || value.trim() !== "";

const toMatcherInput = ({ attributeId, operator, parameter, value }: BomMatcherRow) =>
  parameter === null ? { attributeId, operator, rawValue: value.trim() } : { attributeId, operator, rawValue: "", parameter };

export const isSpecEmpty = ({ categoryId, pinnedPartId, matchers }: BomSpecInput) =>
  !categoryId && !pinnedPartId && matchers.length === 0;

// --- What a save sends ---

export type ReadBomForm = {
  /** How many changes are not saved: the notes are one, and so is each line. */
  count: number;
  input: { revision: SaveBomInput["revision"]; lines: SaveLines };
  /** The keys of the lines in the lists that are sent, where a refusal points. */
  places: { line: LinePlaces };
  /** What the save would refuse anyway. The input is sent only without any. */
  problems: EditProblem[];
};

/** As one text, whatever order the matchers are in. A row without an attribute says nothing yet. */
const specText = ({ category, pinnedPart, matchers }: BomSpec) =>
  JSON.stringify([
    category?.id ?? null,
    pinnedPart?.id ?? null,
    matchers
      .filter((row) => row.attributeId)
      .map(({ attributeId, operator, parameter, value }) =>
        // The default of a parameter is not the line's to change.
        JSON.stringify([attributeId, operator, parameter === null ? value.trim() : { parameter }])
      )
      .sort()
  ]);

const isSpecChanged = (line: BomLine) => line.stored === null || specText(line.spec) !== specText(openLineSpec(line.stored));

function changedLineFields(line: BomLine): Array<BomLineField | typeof SPEC> {
  if (!line.stored) return [...LINE_FIELDS, SPEC];
  return [...changedFields(LINE_FIELDS, line.text, lineTexts(line.stored)), ...(isSpecChanged(line) ? [SPEC] as const : [])];
}

/** Whether the count of matching parts that was read still stands. A fraction leaves only divisible parts. */
export function isMatchCountCurrent(line: BomLine): boolean {
  return !changedLineFields(line).some((field) => field === SPEC || field === "quantityPerDesignator");
}

/** The name of a matcher's row among the fields that a refusal marks. */
export const matcherField = (key: string) => `matcher:${key}`;

/** Every field of a line that is about what it is matched by. */
export const specFields = (spec: BomSpec) => [
  SPEC,
  "category",
  "pinnedPart",
  ...spec.matchers.map((row) => matcherField(row.key))
];

/** The rows that are sent. Beside a pinned part they do not count, so one that is not filled in is left out. */
const sentMatchers = ({ pinnedPart, matchers }: BomSpec) =>
  matchers.filter((row) => row.attributeId && (!pinnedPart || isFilledIn(row)));

const sentSpec = (spec: BomSpec): BomSpecInput => ({ ...readySpec(spec), matchers: sentMatchers(spec).map(toMatcherInput) });

export function readBomForm(form: BomForm): ReadBomForm {
  const problems: EditProblem[] = [];
  const places = noLinePlaces();
  const lines: SaveLines = { added: [], changed: [], removed: [] };
  const seenNotes = form.stored?.revision.notes ?? null;
  const areNotesChanged = form.notes.trim() !== (seenNotes ?? "").trim();

  for (const line of form.lines) {
    const { stored, key } = line;
    if (stored && line.isRemoved) {
      lines.removed.push({ id: stored.id, seen: seenLine(stored) });
      places.removed.push(key);
      continue;
    }
    const changed = changedLineFields(line);
    if (changed.length === 0) continue;
    problems.push(...lineProblems(line, changed, form.stored?.parameters ?? []));

    const typed = {
      designators: line.text.designators.trim(),
      quantityPerDesignator: line.text.quantityPerDesignator.trim(),
      notes: textOrNull(line.text.notes),
      spec: sentSpec(line.spec)
    };
    if (stored) {
      const set = Object.fromEntries(changed.map((field) => [field, typed[field]]));
      lines.changed.push({ id: stored.id, seen: seenLine(stored), set });
      places.changed.push(key);
    } else {
      lines.added.push(typed);
      places.added.push(key);
    }
  }

  return {
    count: Object.values(places).reduce((sum, keys) => sum + keys.length, areNotesChanged ? 1 : 0),
    input: {
      revision: {
        id: form.stored?.revision.id ?? "",
        ...(areNotesChanged && { change: { seen: { notes: seenNotes }, set: { notes: textOrNull(form.notes) } } })
      },
      lines
    },
    places: { line: places },
    problems
  };
}

/** What of a formula cannot be saved, whatever the values are. */
const UNSAVABLE = ["invalid-quantity-per-designator", "formula-symbol-unknown"];

function lineProblems({ key, text, spec }: BomLine, changed: string[], parameters: DesignParameterSummary[]): EditProblem[] {
  const problems: EditProblem[] = [];
  const add = (field: string, code: string, details?: Record<string, string>) =>
    problems.push({ line: key, fields: [field], code, ...(details && { details }) });
  if (changed.includes("designators")) {
    try {
      if (parseDesignatorRange(text.designators).quantity === 0) add("designators", "designators-required");
    } catch (error) {
      add("designators", (error as Error).message);
    }
  }
  if (changed.includes("quantityPerDesignator")) {
    const formula = formulaAtDefaults(text.quantityPerDesignator, parameters);
    if (formula && "code" in formula && UNSAVABLE.includes(formula.code)) {
      add("quantityPerDesignator", formula.code, formula.details);
    } else if (!formula && !readPositive(text.quantityPerDesignator)) {
      add("quantityPerDesignator", "invalid-quantity-per-designator");
    }
  }
  if (changed.includes(SPEC)) {
    for (const row of sentMatchers(spec)) {
      if (!isFilledIn(row)) add(matcherField(row.key), "attribute-value-required");
    }
  }
  return problems;
}

const seenLine = (line: BomLineItemSummary): SeenBomLine => ({
  designators: line.designators,
  quantityPerDesignator: line.quantityPerDesignator,
  notes: line.notes,
  spec: {
    categoryId: line.category?.id ?? null,
    pinnedPartId: line.pinnedPart?.id ?? null,
    matchers: line.matchers.map(({ attributeId, operator, parameter, displayValue }) => ({
      attributeId,
      operator,
      value: displayValue,
      ...(parameter !== null && { parameter })
    }))
  }
});

// --- A refused save ---

/** The refusals at the lines and fields that were sent; the server names a matcher by its position. */
export function placeBomRefusals(refusals: BomSaveRefusal[], form: BomForm, places: ReadBomForm["places"]): EditProblem[] {
  return placeRefusals(refusals, places).map((problem) => {
    const line = form.lines.find(({ key }) => key === problem.line);
    if (!line) return problem;
    const rows = sentMatchers(line.spec);
    return {
      ...problem,
      fields: problem.fields.map((field) => {
        const row = rows[Number(/^matchers\.(\d+)$/.exec(field)?.[1] ?? NaN)];
        return row ? matcherField(row.key) : field;
      })
    };
  });
}

/** What was typed, on the BOM as it is now: after a refusal because somebody else changed it. */
export function rebaseBomForm(form: BomForm, now: BomRecord): BomForm {
  const fresh = openBomForm(now);
  const areNotesTyped = form.notes.trim() !== (form.stored?.revision.notes ?? "").trim();
  return {
    ...fresh,
    notes: areNotesTyped ? form.notes : fresh.notes,
    lines: rebaseLines(form.lines, fresh.lines, {
      isEdited: (line) => changedLineFields(line).length > 0,
      merge: (typed, line) => ({
        ...line,
        text: { ...line.text, ...pickTexts(typed.text, changedLineFields(typed).filter((field) => field !== SPEC)) },
        spec: isSpecChanged(typed) ? typed.spec : line.spec
      })
    }),
    newLines: form.newLines
  };
}

/** What is stored now where a field was refused. */
export function storedText(form: BomForm, key: string | null, field: string): StoredText {
  if (key === null) return compareText({ notes: form.notes }, { notes: form.stored?.revision.notes ?? "" }, field);
  const line = form.lines.find((one) => one.key === key);
  if (!line?.stored) return { isChanged: true, stored: "" };
  if (field === SPEC) return { isChanged: isSpecChanged(line), stored: describeSpec(openLineSpec(line.stored)) };
  return compareText(line.text, lineTexts(line.stored), field);
}
