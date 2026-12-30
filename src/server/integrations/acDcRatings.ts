// Pure, so unit tests can load it.

type SourceAttribute = { name: string; value: string; unit: string | null; furtherValues?: string[] };

/** A value with a number that ends in AC or DC, as TME writes "63V AC" and "90...264V AC"; not "24V AC/DC". */
const RATING = /^(?=.*\d).*(?<!\/\s*)(AC|DC)$/i;

/**
 * A TME parameter with exactly one AC and one DC value ("63V AC, 100V DC", in either order) as two
 * supplier attributes, "Operating voltage (AC)" and "Operating voltage (DC)", each matched on its own
 * (the owner, 2026-12-25, #694). Any other parameter stays as it is, one with a single value too, so
 * its name and its stored matching stay valid. Splitting a half again gives the same half.
 */
export function splitAcDcRating(attribute: SourceAttribute): SourceAttribute[] {
  const values = attribute.value.split(",").map((value) => value.trim());
  const kinds = values.map((value) => RATING.exec(value)?.[1].toUpperCase());

  if (values.length !== 2 || !kinds.includes("AC") || !kinds.includes("DC")) {
    return [attribute];
  }

  return values.map((value, index) => ({ ...attribute, name: `${attribute.name} (${kinds[index]})`, value }));
}
