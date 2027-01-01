/**
 * A list's filter that takes several choices at once (#881), as the one text it has in the address and in the
 * browser's memory: the choices with a comma between them, so that one alone reads as it did when only one
 * could be chosen. Nothing chosen means all. Pure, so the server and the client share it.
 */

/** Stands for "nothing chosen" where a filter starts with a choice and an empty text means that one. */
export const ALL_CHOICES = "all";

/**
 * What a text chooses, in the order of `choices`. A name that is no choice is left out, and a text that names
 * none at all is as good as none: it gives what the filter starts with.
 */
export function readFilterChoices<Choice extends string>(
  value: string | null | undefined,
  choices: readonly Choice[],
  startsWith: readonly Choice[] = []
): Choice[] {
  if (value === ALL_CHOICES) return [];
  const named = (value ?? "").split(",");
  const chosen = choices.filter((choice) => named.includes(choice));
  return chosen.length > 0 ? chosen : [...startsWith];
}

/** The text for what is chosen; empty for what the filter starts with. */
export function writeFilterChoices(chosen: readonly string[], startsWith: readonly string[] = []): string {
  const isStart = chosen.length === startsWith.length && chosen.every((choice) => startsWith.includes(choice));
  if (isStart) return "";
  return chosen.length === 0 ? ALL_CHOICES : chosen.join(",");
}

/** One value or several as a list. A page opened before several could be chosen still sends one (ADR 0051). */
export function toFilterList<Value extends string>(value: Value | Value[] | null | undefined): Value[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}
