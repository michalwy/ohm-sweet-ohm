// Pure, so the matching dialog and unit tests can load it.

import { normalizeSourceValueKey } from "@/server/integrations/matchingKeys";

/**
 * A supplier's value read as options of a choice attribute (#695, #763). The same rule fills the
 * matching dialog and a part created over the API.
 */

type Option = { id: string; label: string };
type RememberedOption = { attributeId: string; optionId: string; label: string };

/** One of several values a supplier gives in one field, and the options remembered for it alone. */
export type SupplierValuePart = { sourceValue: string; rememberedOptions: RememberedOption[] };

export type SupplierChoiceValue = {
  /** The supplier's text: the whole value, or one of the several it lists. */
  sourceValue: string;
  /** The option it means; null when the attribute has none for it: nothing is guessed. */
  option: Option | null;
  /** The option comes from what was picked before, not from its own text. */
  isRemembered: boolean;
};

/**
 * The separate values in a supplier's text, each once: divided at a comma followed by a space, so
 * "1,5 mm" stays whole. A text that lists only one gives none. `furtherValues` are those the text
 * leaves out.
 */
export function divideSupplierValue(value: string, furtherValues: readonly string[] = []): string[] {
  const parts = [...value.split(/,\s+/), ...furtherValues.flatMap((further) => further.split(/,\s+/))]
    .map((part) => part.trim())
    .filter(Boolean);
  const keys = parts.map(normalizeSourceValueKey);

  return parts.length > 1 ? parts.filter((_, index) => keys.indexOf(keys[index]) === index) : [];
}

/**
 * The options a supplier's value means in a choice attribute. The whole text comes first: the option
 * with that text, then the one remembered for it. Only when neither is there, and the attribute lets
 * a part have several options, is each value in the text looked up by the same rule (the owner,
 * 2026-12-30, #763).
 */
export function readSupplierChoice(
  attribute: { id: string; allowsSeveralOptions: boolean; choiceOptions: readonly Option[] },
  row: { sourceValue: string; rememberedOptions: readonly RememberedOption[]; valueParts?: readonly SupplierValuePart[] }
): SupplierChoiceValue[] {
  const read = ({ sourceValue, rememberedOptions }: Pick<typeof row, "sourceValue" | "rememberedOptions">) => {
    const sameText = attribute.choiceOptions.find(
      (option) => normalizeSourceValueKey(option.label) === normalizeSourceValueKey(sourceValue)
    );
    const remembered = rememberedOptions.find((option) => option.attributeId === attribute.id);

    return {
      sourceValue,
      option: sameText ?? (remembered ? { id: remembered.optionId, label: remembered.label } : null),
      isRemembered: !sameText && remembered !== undefined
    };
  };
  const whole = read(row);

  return whole.option || !attribute.allowsSeveralOptions || !row.valueParts?.length
    ? [whole]
    : row.valueParts.map(read);
}
