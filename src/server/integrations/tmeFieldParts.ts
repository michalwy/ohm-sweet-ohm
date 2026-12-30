// Pure, so unit tests can load it.

import { parseQuantityValue } from "@/lib/quantityParsing";
import { splitAcDcRating } from "@/server/integrations/acDcRatings";
import { buildSourceAttributeKey } from "@/server/integrations/matchingKeys";

type SourceAttribute = { name: string; value: string; unit: string | null; furtherValues?: string[] };
type Range = { split: boolean; min: string; max: string };

/** "2.3", "2.3V", "-40", "85 °C", "5.5V DC": a number, its unit and TME's DC or AC mark. */
const RANGE_END = /^([+-]?\d+(?:\.\d+)?)(?:\s*([\p{L}°%‰/·²³]*[\p{L}°%‰²³]))??(?:\s*(AC|DC))?$/iu;
const VOLTAGE_UNIT = /^[µμumkM]?V$/;
/** "224B SRAM", "3.5kB FLASH", "256kb EEPROM": a size and one kind of memory. */
const MEMORY_SIZE = /^(\d+(?:\.\d+)?\s*[kKMG]?[Bb])\s+([A-Za-z-]*R[AO]M|FLASH)$/i;

/**
 * One TME parameter that holds several values, as one supplier attribute per value (the owner,
 * 2026-12-30, #761), or null when it does not have exactly one of these forms:
 *
 * - a range, "2.3...5.5V DC": `… (min)` and `… (max)`; a split-supply range, "± 2.25...20V DC":
 *   `… (split, min)` and `… (split, max)`, the voltage of one rail; or one of each;
 * - sizes of memories of different kinds, "224B SRAM, 3500B FLASH", or a single one: `… (SRAM)`.
 *
 * An AC or DC half (#694) keeps its mark: `… (AC, min)`. A part never divides again.
 */
export function divideTmeField({ name, value, unit }: SourceAttribute): SourceAttribute[] | null {
  const attribute = { name, value, unit };
  const values = attribute.value.split(",").map((value) => value.trim());

  return divideRanges(attribute, values) ?? divideMemorySizes(attribute, values);
}

/**
 * TME's attributes with every field divided that can be. The undivided field stays, before its
 * parts, where `isMatched` says that a matching saved for it still fills an attribute (the owner,
 * 2026-12-30, #761). Attributes that were divided before may be passed again, with or without the
 * undivided field: no part comes twice.
 */
export function divideTmeFields(
  attributes: SourceAttribute[],
  isMatched: (sourceAttributeKey: string) => boolean
): SourceAttribute[] {
  const fields = attributes.flatMap(splitAcDcRating).map((field) => ({ field, parts: divideTmeField(field) }));
  const divided = new Set(fields.flatMap(({ parts }) => (parts ?? []).map(attributeId)));

  return fields.flatMap(({ field, parts }) => {
    if (!parts) {
      return divided.has(attributeId(field)) ? [] : [field];
    }

    return isMatched(buildSourceAttributeKey(field)) ? [field, ...parts] : parts;
  });
}

function attributeId(attribute: SourceAttribute) {
  return JSON.stringify([buildSourceAttributeKey(attribute), attribute.value]);
}

function divideRanges(attribute: SourceAttribute, values: string[]): SourceAttribute[] | null {
  const ranges = values.map(parseRange).filter((range) => range !== null);

  // At most one ordinary and one split-supply range: two of a kind would have the same names.
  if (ranges.length !== values.length || new Set(ranges.map((range) => range.split)).size !== ranges.length) {
    return null;
  }

  return ranges.flatMap(({ split, min, max }) => [
    { ...attribute, name: qualify(attribute.name, split ? "split, min" : "min"), value: min },
    { ...attribute, name: qualify(attribute.name, split ? "split, max" : "max"), value: max }
  ]);
}

function divideMemorySizes(attribute: SourceAttribute, values: string[]): SourceAttribute[] | null {
  const sizes = values.map((value) => MEMORY_SIZE.exec(value)).filter((size) => size !== null);

  if (
    sizes.length !== values.length ||
    new Set(sizes.map(([, , kind]) => kind.toUpperCase())).size !== sizes.length
  ) {
    return null;
  }

  return sizes.map(([, size, kind]) => ({ ...attribute, name: qualify(attribute.name, kind), value: size }));
}

/** "Operating voltage (AC)" and "min" give "Operating voltage (AC, min)". */
function qualify(name: string, qualifier: string) {
  const marked = /^(.*\((?:AC|DC))\)$/.exec(name.trim());

  return marked ? `${marked[1]}, ${qualifier})` : `${name} (${qualifier})`;
}

function parseRange(value: string): Range | null {
  const split = value.startsWith("±");
  const ends = value.split(/\.\.\.|…/).map((end) => (split ? end.trim().replace(/^±\s*/, "") : end.trim()));
  const [low, high] = ends.map(parseRangeEnd);

  if (ends.length !== 2 || !low || !high || !high.unit) {
    return null;
  }

  // A mark written on the lower value only, or two different ones, is no form TME is known to use.
  if (low.mark && low.mark.toUpperCase() !== high.mark?.toUpperCase()) {
    return null;
  }

  // "±" with another unit is a tolerance, not a split supply; a rail's voltage has no sign.
  if (split && (!VOLTAGE_UNIT.test(high.unit) || ends.some((end) => /^[+-]/.test(end)))) {
    return null;
  }

  // The unit and the mark written once, at the end, belong to both values.
  const min = low.unit
    ? `${ends[0]}${high.mark && !low.mark ? ` ${high.mark}` : ""}`
    : `${low.number}${ends[1].slice(high.number.length)}`;

  return isAscending({ ...low, unit: low.unit ?? high.unit }, { ...high, unit: high.unit })
    ? { split, min, max: ends[1] }
    : null;
}

function parseRangeEnd(value: string) {
  const match = RANGE_END.exec(value);

  if (!match) {
    return null;
  }

  const [, number, unit, mark] = match as unknown as [string, string, string | undefined, string | undefined];

  // "5 DC" has a mark and no unit; "5VAC/DC" has both marks.
  return (mark && !unit) || /\/(?:AC|DC)?$/i.test(unit ?? "") ? null : { number, unit, mark };
}

/** False also when the two units cannot be compared: then neither value is known to be the minimum. */
function isAscending(low: { number: string; unit: string }, high: { number: string; unit: string }) {
  const shorter = low.unit.length < high.unit.length ? low.unit : high.unit;

  // The shared unit is the shorter one ("mA", "A"), or what follows its prefix ("kHz", "MHz").
  for (const baseUnitSymbol of low.unit === high.unit ? [shorter] : [shorter, shorter.slice(1)]) {
    if (!baseUnitSymbol) {
      continue;
    }

    const [from, to] = [low, high].map(({ number, unit }) =>
      parseQuantityValue({ rawValue: `${number}${unit}`, baseUnitSymbol })
    );

    if (from.ok && to.ok) {
      return Number(from.baseValue) <= Number(to.baseValue);
    }
  }

  return false;
}
