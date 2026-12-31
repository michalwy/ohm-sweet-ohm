import type { InputIssue } from "@/server/api/operations";

/**
 * How large the input of any operation may be, whatever its schema allows (REST, MCP and the server
 * actions that share the schemas). A schema that needs less says so itself with `.max()`; these two hold
 * for the fields that say nothing, and are not repeated in every description a client reads.
 *
 * Pure (no Prisma, no `server-only`), so unit tests drive it.
 */

/** The most entries a list or a record of an input may have. */
export const MAX_INPUT_ENTRIES = 5_000;

/** The most characters a text of an input may have, unless its operation says more (`maxTextLength`). */
export const MAX_INPUT_TEXT_LENGTH = 20_000;

/** The first part of `input` that is over a bound, or null. No recursion: an input nests as deep as its sender likes. */
export function findOversizedInput(input: unknown, maxTextLength = MAX_INPUT_TEXT_LENGTH): InputIssue | null {
  const waiting: Array<{ value: unknown; path: string }> = [{ value: input, path: "" }];

  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const { value, path } = next;

    if (typeof value === "string" && value.length > maxTextLength) {
      return { path, code: "too_big", message: `Too long: at most ${maxTextLength} characters.` };
    }

    if (typeof value !== "object" || value === null) {
      continue;
    }

    const entries = Object.entries(value);

    if (entries.length > MAX_INPUT_ENTRIES) {
      return { path, code: "too_big", message: `Too many entries: at most ${MAX_INPUT_ENTRIES}. Send them in several calls.` };
    }

    for (const [key, entry] of entries) {
      waiting.push({ value: entry, path: path === "" ? key : `${path}.${key}` });
    }
  }

  return null;
}
