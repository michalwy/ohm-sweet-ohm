// Isomorphic: what the design's dialog (#828) holds of a design and its parameters, what counts as changed, and
// what it sends to the save of a whole design. No React and no server code here.

import {
  checkParameterValue,
  comparePlainDecimals,
  describeExpected,
  readParameterNumber,
  type ParameterAttribute
} from "@/lib/designParameterValues";
import { isParameterSymbol } from "@/lib/quantityFormula";
import {
  changedFields,
  compareText,
  noLinePlaces,
  pickTexts,
  rebaseLines,
  textOrNull,
  type EditedLine,
  type EditProblem,
  type LinePlaces,
  type StoredText
} from "@/lib/recordEdit";
import type { DesignParameterSummary } from "@/server/designs/designParameters";
import type { SaveDesignInput } from "@/server/designs/designSave";
import type { DesignDetail } from "@/server/designs/designs";

const DESIGN_FIELDS = ["name", "description"] as const;
const NEW_DESIGN_FIELDS = [...DESIGN_FIELDS, "catalogNumber"] as const;
export type DesignField = (typeof NEW_DESIGN_FIELDS)[number];
type DesignTexts = Record<DesignField, string>;

export const PARAMETER_FIELDS = [
  "name",
  "symbol",
  "attributeId",
  "unit",
  "defaultValue",
  "minValue",
  "maxValue",
  "allowedValues"
] as const;
export type ParameterField = (typeof PARAMETER_FIELDS)[number];
type ParameterTexts = Record<ParameterField, string>;

export type ParameterLine = EditedLine<DesignParameterSummary> & {
  text: ParameterTexts;
  /** What `text.attributeId` names: how the values are read (#829). */
  attribute: ParameterAttribute | null;
};

/** A design as the dialog reads it. */
export type DesignRecord = Pick<DesignDetail, "id" | "name" | "description" | "outputPart" | "parameters">;

export type DesignForm = {
  /** As it was read; null for a new design. */
  stored: DesignRecord | null;
  text: DesignTexts;
  /** What the fields started with: that is no change. */
  opened: DesignTexts;
  parameters: ParameterLine[];
  /** How many new parameters were made, for their keys. */
  newLines: number;
};

type SaveParameters = Required<NonNullable<SaveDesignInput["parameters"]>>;

const parameterTexts = (parameter: DesignParameterSummary): ParameterTexts => ({
  name: parameter.name,
  symbol: parameter.symbol,
  attributeId: parameter.attributeId ?? "",
  unit: parameter.unit ?? "",
  defaultValue: parameter.defaultValue,
  minValue: parameter.minValue ?? "",
  maxValue: parameter.maxValue ?? "",
  // A choice takes every option there is, so there is no list to change.
  allowedValues: isChoice(parameter.attribute) ? "" : parameter.allowedValues.join(", ")
});

const isChoice = (attribute: ParameterAttribute | null) => attribute?.type === "CHOICE";

export function openDesignForm(stored: DesignRecord): DesignForm {
  const text = { name: stored.name, description: stored.description ?? "", catalogNumber: stored.outputPart.catalogNumber };
  return {
    stored,
    text,
    opened: text,
    parameters: stored.parameters.map((parameter) => ({
      key: parameter.id,
      stored: parameter,
      isRemoved: false,
      text: parameterTexts(parameter),
      attribute: parameter.attribute
    })),
    newLines: 0
  };
}

export function newDesignForm(): DesignForm {
  const text = { name: "", description: "", catalogNumber: "" };
  return { stored: null, text, opened: text, parameters: [], newLines: 0 };
}

/** The next free catalog number, once it is known: it fills the field unless somebody typed in it. */
export function fillCatalogNumber(form: DesignForm, catalogNumber: string): DesignForm {
  const isTyped = form.text.catalogNumber !== form.opened.catalogNumber;
  return {
    ...form,
    opened: { ...form.opened, catalogNumber },
    text: isTyped ? form.text : { ...form.text, catalogNumber }
  };
}

// --- Typing ---

export const setDesignField = (form: DesignForm, field: DesignField, value: string): DesignForm => ({
  ...form,
  text: { ...form.text, [field]: value }
});

export function setParameterField(form: DesignForm, key: string, field: ParameterField, value: string): DesignForm {
  return {
    ...form,
    parameters: form.parameters.map((line) => (line.key === key ? { ...line, text: { ...line.text, [field]: value } } : line))
  };
}

/**
 * Links a parameter to an attribute, or to none (#829). What was typed as numbers stays: it can be read as the
 * other attribute's. An option cannot be read as anything else, and a choice has no limits and no unit.
 */
export function setParameterAttribute(form: DesignForm, key: string, attribute: ParameterAttribute | null): DesignForm {
  return {
    ...form,
    parameters: form.parameters.map((line) => {
      if (line.key !== key || line.text.attributeId === (attribute?.id ?? "")) return line;
      const unit = hasOwnUnit(attribute) ? line.text.unit : (attribute?.baseUnitSymbol ?? "");
      const text = { ...line.text, attributeId: attribute?.id ?? "", unit };
      const limits = isChoice(attribute) ? { minValue: "", maxValue: "", allowedValues: "" } : {};
      const value = isChoice(attribute) || isChoice(line.attribute) ? { defaultValue: "" } : {};
      return { ...line, attribute, text: { ...text, ...limits, ...value } };
    })
  };
}

/** Whether somebody types the unit: a quantity has the attribute's, and a choice none. */
const hasOwnUnit = (attribute: ParameterAttribute | null) => attribute === null || attribute.type === "NUMBER";

/** Whether a field of a parameter can be typed in; its attribute settles the others. */
export function isParameterFieldOpen({ attribute }: Pick<ParameterLine, "attribute">, field: ParameterField): boolean {
  if (field === "unit") return hasOwnUnit(attribute);
  return !isChoice(attribute) || !["minValue", "maxValue", "allowedValues"].includes(field);
}

export function addParameter(form: DesignForm): { form: DesignForm; key: string } {
  const key = `new-${form.newLines + 1}`;
  const text = { name: "", symbol: "", attributeId: "", unit: "", defaultValue: "", minValue: "", maxValue: "", allowedValues: "" };
  const line: ParameterLine = { key, stored: null, isRemoved: false, text, attribute: null };
  return { form: { ...form, parameters: [...form.parameters, line], newLines: form.newLines + 1 }, key };
}

/**
 * The values of a list. With a semicolon in it only that parts them, so that `0,3; 0,5` is refused and not read
 * as four; and a space parts no quantities, which have one before their unit.
 */
export const readAllowedValues = (text: string, attribute: Pick<ParameterAttribute, "type"> | null = null) =>
  text
    .split(text.includes(";") ? ";" : attribute?.type === "QUANTITY" ? "," : /[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean);

// --- What a save sends ---

export type ReadDesignForm = {
  /** How many changes are not saved: each field of the design is one, and so is each parameter. */
  count: number;
  input: { design: SaveDesignInput["design"]; parameters: SaveParameters };
  /** The keys of the parameters in the lists that are sent, where a refusal points. */
  places: { parameter: LinePlaces };
  /** What the save would refuse anyway. The input is sent only without any. */
  problems: EditProblem[];
};

const changedParameterFields = (line: ParameterLine): ParameterField[] =>
  line.stored ? changedFields(PARAMETER_FIELDS, line.text, parameterTexts(line.stored)) : [...PARAMETER_FIELDS];

const typedParameter = ({ text, attribute }: ParameterLine) => ({
  name: text.name.trim(),
  symbol: text.symbol.trim(),
  attributeId: textOrNull(text.attributeId),
  unit: textOrNull(text.unit),
  defaultValue: text.defaultValue.trim(),
  minValue: textOrNull(text.minValue),
  maxValue: textOrNull(text.maxValue),
  allowedValues: readAllowedValues(text.allowedValues, attribute)
});

const seenParameter = ({
  name,
  symbol,
  attributeId,
  unit,
  defaultValue,
  minValue,
  maxValue,
  allowedValues
}: DesignParameterSummary) => ({
  name,
  symbol,
  attributeId,
  unit,
  defaultValue,
  minValue,
  maxValue,
  allowedValues
});

export function readDesignForm(form: DesignForm): ReadDesignForm {
  const { stored, text } = form;
  const problems: EditProblem[] = [];
  const places = noLinePlaces();
  const parameters: SaveParameters = { added: [], changed: [], removed: [] };
  const changedOfDesign = changedFields(stored ? DESIGN_FIELDS : NEW_DESIGN_FIELDS, text, form.opened);
  if (!text.name.trim()) problems.push({ line: null, fields: ["name"], code: "name-required" });
  if (!stored && !text.catalogNumber.trim()) {
    problems.push({ line: null, fields: ["catalogNumber"], code: "catalog-number-required" });
  }

  const symbols = new Set<string>();
  for (const line of form.parameters) {
    if (line.stored && line.isRemoved) {
      parameters.removed.push({ id: line.stored.id, seen: seenParameter(line.stored) });
      places.removed.push(line.key);
      continue;
    }
    const changed = changedParameterFields(line);
    const typed = typedParameter(line);
    if (typed.symbol && symbols.has(typed.symbol)) {
      problems.push({ line: line.key, fields: ["symbol"], code: "duplicate-parameter-symbol" });
    }
    symbols.add(typed.symbol);
    if (changed.length === 0) continue;
    problems.push(...parameterProblems(line, typed));
    if (line.stored) {
      const set = Object.fromEntries(changed.map((field) => [field, typed[field]]));
      parameters.changed.push({ id: line.stored.id, seen: seenParameter(line.stored), set });
      places.changed.push(line.key);
    } else {
      parameters.added.push(typed);
      places.added.push(line.key);
    }
  }

  const typed = { name: text.name.trim(), description: textOrNull(text.description) };
  return {
    count: Object.values(places).reduce((sum, keys) => sum + keys.length, changedOfDesign.length),
    input: {
      design: stored
        ? {
            id: stored.id,
            ...(changedOfDesign.length > 0 && {
              change: {
                seen: { name: stored.name, description: stored.description },
                set: Object.fromEntries(DESIGN_FIELDS.filter((field) => changedOfDesign.includes(field)).map((field) => [field, typed[field]]))
              }
            })
          }
        : { create: { ...typed, catalogNumber: text.catalogNumber.trim() } },
      parameters
    },
    places: { parameter: places },
    problems
  };
}

/** What is wrong with one parameter, as the server would say it, at every field at once. */
function parameterProblems(
  { key, attribute }: ParameterLine,
  typed: ReturnType<typeof typedParameter>
): EditProblem[] {
  const problems: EditProblem[] = [];
  const add = (fields: ParameterField[], code: string, details?: Record<string, string>) =>
    problems.push({ line: key, fields, code, ...(details && { details }) });
  const readNumber = (text: string) => readParameterNumber(attribute, text);
  const isNumber = (text: string | null) => text === null || readNumber(text) !== null;

  if (!typed.name) add(["name"], "parameter-name-required");
  if (!isParameterSymbol(typed.symbol)) add(["symbol"], "invalid-parameter-symbol");

  const { defaultValue, minValue, maxValue, allowedValues } = typed;
  if (isChoice(attribute)) {
    // Whatever is not one of the options reads as nothing chosen.
    if (checkParameterValue({ ...typed, attribute }, defaultValue)) add(["defaultValue"], "parameter-choice-required");
    return problems;
  }
  const unreadable = [
    ...(isNumber(defaultValue) ? [] : ["defaultValue" as const]),
    ...(isNumber(minValue) ? [] : ["minValue" as const]),
    ...(isNumber(maxValue) ? [] : ["maxValue" as const]),
    ...(allowedValues.every(isNumber) ? [] : ["allowedValues" as const])
  ];
  if (unreadable.length > 0) {
    add(unreadable, "invalid-parameter-value", attribute?.type === "QUANTITY" ? describeExpected(attribute) : undefined);
    return problems;
  }

  if (allowedValues.length > 0 && (minValue !== null || maxValue !== null)) {
    add([...(minValue === null ? [] : ["minValue" as const]), ...(maxValue === null ? [] : ["maxValue" as const]), "allowedValues"], "invalid-parameter-limits");
  } else if (minValue !== null && maxValue !== null && comparePlainDecimals(readNumber(maxValue)!, readNumber(minValue)!) < 0) {
    add(["minValue", "maxValue"], "invalid-parameter-limits");
  } else {
    const refusal = checkParameterValue({ ...typed, attribute }, defaultValue);
    if (refusal) add(["defaultValue"], refusal.code, refusal.details);
  }
  return problems;
}

// --- After a refused save ---

/** What was typed, on the design as it is now: after a refusal because somebody else changed it. */
export function rebaseDesignForm(form: DesignForm, now: DesignRecord): DesignForm {
  const fresh = openDesignForm(now);
  return {
    ...fresh,
    text: { ...fresh.text, ...pickTexts(form.text, changedFields(DESIGN_FIELDS, form.text, form.opened)) },
    parameters: rebaseLines(form.parameters, fresh.parameters, {
      isEdited: (line) => changedParameterFields(line).length > 0,
      merge: (typed, line) => {
        const changed = changedParameterFields(typed);
        return {
          ...line,
          text: { ...line.text, ...pickTexts(typed.text, changed) },
          attribute: changed.includes("attributeId") ? typed.attribute : line.attribute
        };
      }
    }),
    newLines: form.newLines
  };
}

/** What is stored now where a field was refused. */
export function storedText(form: DesignForm, key: string | null, field: string): StoredText {
  if (key === null) return compareText(form.text, form.opened, field);
  const line = form.parameters.find((one) => one.key === key);
  if (!line?.stored) return { isChanged: true, stored: "" };
  const compared = compareText(line.text, parameterTexts(line.stored), field);
  return field === "attributeId" ? { ...compared, stored: line.stored.attribute?.name ?? "" } : compared;
}
