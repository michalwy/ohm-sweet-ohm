import {
  normalizeWhitespace,
  normalizeDecimalString,
  parseQuantityValue as parseQuantityValueLib,
  parseNumberValue as parseNumberValueLib
} from "@/lib/quantityParsing";

export type AttributeValueType =
  | "TEXT"
  | "NUMBER"
  | "QUANTITY"
  | "BOOLEAN"
  | "CHOICE";

export type ChoiceOptionInput = {
  id: string;
  label: string;
};

export type ParsedAttributeValue =
  | {
      type: "TEXT";
      textValue: string;
      displayValue: string;
    }
  | {
      type: "NUMBER";
      numberValue: string;
      displayValue: string;
    }
  | {
      type: "QUANTITY";
      quantityBaseValue: string;
      displayValue: string;
    }
  | {
      type: "BOOLEAN";
      booleanValue: boolean;
      displayValue: "Yes" | "No";
    }
  | {
      type: "CHOICE";
      choiceOptionId: string;
      displayValue: string;
    };

export function normalizeDictionaryName(value: string) {
  return normalizeWhitespace(value).toLocaleLowerCase("en");
}

export function normalizeTextAttributeValue(value: string) {
  return normalizeWhitespace(value);
}

export function parseAttributeValue({
  type,
  rawValue,
  baseUnitSymbol,
  displayUnitSymbol,
  choiceOptions = []
}: {
  type: AttributeValueType;
  rawValue: string;
  baseUnitSymbol?: string | null;
  /** The attribute's display unit (#625); it changes only `displayValue`. */
  displayUnitSymbol?: string | null;
  choiceOptions?: ChoiceOptionInput[];
}): ParsedAttributeValue {
  switch (type) {
    case "TEXT": {
      const displayValue = normalizeTextAttributeValue(rawValue);

      if (!displayValue) {
        throw new Error("attribute-value-required");
      }

      return {
        type,
        textValue: displayValue,
        displayValue
      };
    }
    case "NUMBER": {
      const displayValue = normalizeNumberDisplay(rawValue);

      return {
        type,
        numberValue: normalizeDecimalString(displayValue),
        displayValue
      };
    }
    case "QUANTITY": {
      const unitSymbol = normalizeWhitespace(baseUnitSymbol ?? "");

      if (!unitSymbol) {
        throw new Error("quantity-unit-required");
      }

      const result = parseQuantityValueLib({
        rawValue,
        baseUnitSymbol: unitSymbol,
        displayUnitSymbol
      });

      if (!result.ok) {
        throw new Error(result.error);
      }

      return {
        type: "QUANTITY",
        quantityBaseValue: result.baseValue,
        displayValue: result.displayValue
      };
    }
    case "BOOLEAN":
      return parseBooleanValue(rawValue);
    case "CHOICE":
      return parseChoiceValue({ rawValue, choiceOptions });
  }
}

function parseBooleanValue(rawValue: string): ParsedAttributeValue {
  const normalizedValue = normalizeWhitespace(rawValue).toLocaleLowerCase("en");

  if (["true", "yes", "1"].includes(normalizedValue)) {
    return {
      type: "BOOLEAN",
      booleanValue: true,
      displayValue: "Yes"
    };
  }

  if (["false", "no", "0"].includes(normalizedValue)) {
    return {
      type: "BOOLEAN",
      booleanValue: false,
      displayValue: "No"
    };
  }

  throw new Error("invalid-boolean-value");
}

function parseChoiceValue({
  rawValue,
  choiceOptions
}: {
  rawValue: string;
  choiceOptions: ChoiceOptionInput[];
}): ParsedAttributeValue {
  const normalizedValue = normalizeDictionaryName(rawValue);
  const option = choiceOptions.find(
    (choiceOption) => normalizeDictionaryName(choiceOption.label) === normalizedValue
  );

  if (!option) {
    throw new Error("invalid-choice-value");
  }

  return {
    type: "CHOICE",
    choiceOptionId: option.id,
    displayValue: normalizeWhitespace(option.label)
  };
}

/**
 * What a choice attribute that allows several options takes (#762): its options that `labels` name,
 * each once and in the order of `choiceOptions`, and the labels that name none. A label is compared
 * whole, never divided at a comma: an option's own label may contain one.
 */
export function findChoiceOptions<TOption extends ChoiceOptionInput>(
  labels: readonly string[],
  choiceOptions: readonly TOption[]
): { options: TOption[]; unknown: string[] } {
  const named = new Map(labels.map((label) => [normalizeDictionaryName(label), label]));
  const options = choiceOptions.filter((option) => named.delete(normalizeDictionaryName(option.label)));

  return { options, unknown: [...named.values()] };
}

/** What `getShownValue` needs of a stored value: select it wherever a stored value is shown. */
export const shownValueSelect = {
  displayValue: true,
  choiceOption: { select: { label: true } }
} as const;

/**
 * A stored value as it is shown. A choice is stored by its option's id and shown with the option's
 * label as it is now (ADR 0011); the text stored beside it is the label it was saved with, so it is
 * out of date once the option is renamed (#764).
 *
 * For a default and a BOM line's value, which hold one option at most. A part's value can hold several
 * (#762): read it with `readShownAttributeValues` (`shownAttributeValues.ts`).
 */
export function getShownValue(stored: {
  displayValue: string | null;
  choiceOption: { label: string } | null;
}): string | null {
  return stored.choiceOption?.label ?? stored.displayValue;
}

function normalizeNumberDisplay(value: string) {
  return normalizeDecimalString(normalizeWhitespace(value).replace(",", "."));
}

// Re-export for callers that use these utilities directly.
export { normalizeWhitespace, normalizeDecimalString, parseNumberValueLib as parseNumberValue };
