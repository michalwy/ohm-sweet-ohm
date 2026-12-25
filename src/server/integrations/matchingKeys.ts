// Pure key helpers shared by the supplier matching suggestion action (`matching.ts`) and the
// learning step of part creation (`matchingLearning.ts`). Not a "use server" module: nothing here
// is meant to be callable from the browser.

const UNCATEGORIZED_SOURCE_KEY = "uncategorized";
const NO_TARGET_CATEGORY_SCOPE_KEY = "__none__";

export function normalizeSourceCategoryKey(sourceCategory: string | null | undefined) {
  if (!sourceCategory) {
    return UNCATEGORIZED_SOURCE_KEY;
  }

  const normalized = normalizeKey(sourceCategory);
  return normalized || UNCATEGORIZED_SOURCE_KEY;
}

export function normalizeSourceManufacturerKey(
  sourceManufacturerName: string | null | undefined
) {
  if (!sourceManufacturerName) {
    return UNCATEGORIZED_SOURCE_KEY;
  }

  const normalized = normalizeKey(sourceManufacturerName);
  return normalized || UNCATEGORIZED_SOURCE_KEY;
}

export function buildSourceAttributeKey(input: {
  name: string;
  unit?: string | null;
}) {
  const nameKey = normalizeKey(input.name);
  const unitKey = normalizeKey(input.unit ?? "");

  return `${nameKey}::${unitKey}`;
}

/**
 * A supplier attribute key as a caller of the API passes it (#509): the key
 * `get_supplier_matching_suggestions` returned ("name::unit"), or a bare attribute name, which is
 * the key of that attribute without a unit. Normalizing a key gives the same key back.
 */
export function normalizeSourceAttributeKey(keyOrName: string) {
  const separator = keyOrName.indexOf("::");

  return separator < 0
    ? buildSourceAttributeKey({ name: keyOrName })
    : buildSourceAttributeKey({
        name: keyOrName.slice(0, separator),
        unit: keyOrName.slice(separator + 2)
      });
}

/** The target value an API caller sends to mark a supplier attribute "ignore" (#509). */
export const IGNORE_SUPPLIER_ATTRIBUTE = "ignore";

/** A longer supplier value is not remembered as meaning a choice option (#695). */
export const MAX_REMEMBERED_SOURCE_VALUE_LENGTH = 500;

/**
 * A supplier's value as a remembered value is stored (#695), and as a choice option's label is
 * compared: without surrounding or repeated spaces, in lower case.
 */
export function normalizeSourceValueKey(value: string) {
  return normalizeKey(value);
}

export function normalizeSourceValue(value: string) {
  return value.trim();
}

export function formatSourceAttributeDisplay(input: { name: string; unit?: string | null }) {
  const name = input.name.trim();
  const unit = (input.unit ?? "").trim();

  return unit ? `${name} (${unit})` : name;
}

export function getTargetCategoryScopeKey(targetCategoryId: string | null) {
  return targetCategoryId || NO_TARGET_CATEGORY_SCOPE_KEY;
}

function normalizeKey(value: string) {
  return value
    .trim()
    .toLocaleLowerCase("en")
    .replace(/\s+/g, " ");
}
