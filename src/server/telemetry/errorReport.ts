import { KNOWN_ERROR_MESSAGES } from "@/server/telemetry/knownMessages";

/**
 * What a report says of an error (#657, ADR 0054): its type, its code, and the places in OhmSweetOhm's own
 * code. **Nothing else of the error leaves**, because anything else can hold what somebody typed: a
 * validation error quotes its input, a parser the text it could not read, a database error the row.
 *
 * - Type and code are held to a form, since anybody can set them.
 * - The message goes only when it is on the list (`knownMessages.ts`), never "cleaned".
 * - A stack begins with the message, which can have lines that look like calls, so it is taken off first;
 *   where that cannot be done for certain, no place is reported.
 *
 * Pure, so unit tests can load it.
 */

/** A call on the stack: a file of ours, relative to the app's folder. */
export type Place = { file: string; line: number; column: number; function?: string };

/** An error or one of its causes, without anything that could hold a value. */
export type DescribedError = {
  type: string;
  code: string | null;
  message: string | null;
  /** From the innermost call outwards. */
  places: Place[];
};

/** What stands in place of a type, a code or a route that is not of the form asked for. */
export const OTHER = "other";

export const MAX_CAUSES = 3;
export const MAX_PLACES = 30;

const WORD = /^[A-Za-z0-9_-]{1,60}$/;

/** `text` when it is a word of letters, digits, `_` and `-`, at most 60 of them; otherwise `other`. */
export function heldToForm(text: unknown): string {
  return typeof text === "string" && WORD.test(text) ? text : OTHER;
}

/** The error and what caused it, the error first. `root` is the app's folder. */
export function describeError(error: unknown, root: string): DescribedError[] {
  return describeWith(error, (one) => ownPlaces(one, root));
}

/** The same with another way to find the places: a browser names files in its own way. */
export function describeWith(error: unknown, placesOf: (error: Error) => Place[]): DescribedError[] {
  const described: DescribedError[] = [];
  const seen = new Set<unknown>();
  let current = error;

  while (described.length <= MAX_CAUSES && !seen.has(current)) {
    seen.add(current);

    if (!(current instanceof Error)) {
      // Something else was thrown: all that can be said is that it was no error.
      if (described.length === 0) described.push({ type: OTHER, code: null, message: null, places: [] });
      break;
    }

    const { code } = current as { code?: unknown };

    described.push({
      type: heldToForm(current.name),
      code: typeof code === "string" && code !== "" ? heldToForm(code) : null,
      message: KNOWN_ERROR_MESSAGES.has(current.message) ? current.message : null,
      places: placesOf(current)
    });

    current = current.cause;
  }

  return described;
}

/** Also what `next build` wrote: `errorPlaces.ts` finds the source of those. */
const OWN_FILE = /^(?:(?:src|scripts)\/|\.next[\w-]*\/server\/)/;
const NOT_OWN_FILE = /(?:^|\/)node_modules\/|^src\/generated\//;
const FILE_FORM = /^[\w@.()[\]~+-]+(?:\/[\w@.()[\]~+-]+)*$/;
const FUNCTION_FORM = /^(?:async |new )?[\w$]+(?:\.[\w$<>]+){0,4}$/;
export const CALL = /^\s+at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/;

/** The path when it names a file of ours, relative to the app's folder; null for any other. */
export function ownFile(file: string): string | null {
  return file.length <= 250 && OWN_FILE.test(file) && !NOT_OWN_FILE.test(file) && FILE_FORM.test(file) ? file : null;
}

function ownPlaces(error: Error, root: string): Place[] {
  const places: Place[] = [];

  for (const line of callsOf(error)) {
    const [, name, path, row, column] = CALL.exec(line) ?? [];
    const file = path === undefined ? null : ownFile(withoutRoot(path, root));

    if (file && places.length < MAX_PLACES) {
      places.push({
        file,
        line: Number(row),
        column: Number(column),
        ...(name && name.length <= 100 && FUNCTION_FORM.test(name) ? { function: name } : {})
      });
    }
  }

  return places;
}

/**
 * The lines of the stack after the message. The stack must begin with a name and the message exactly, and
 * the rest must begin with a call; otherwise the message was changed after the stack was made and the
 * old one may still be in it, so there are no lines.
 */
export function callsOf(error: Error): string[] {
  const stack = typeof error.stack === "string" ? error.stack : "";
  const head = /^[\w$.-]{1,100}(?: \[[\w-]{1,60}\])?/.exec(stack)?.[0];

  // A name of several lines could hold what looks like a call, too.
  if (head === undefined || String(error.name).includes("\n")) {
    return [];
  }

  const text = error.message === "" ? head : `${head}: ${error.message}`;
  const rest = stack.startsWith(text) ? stack.slice(text.length) : "";

  return /^\n\s+at /.test(rest) ? rest.slice(1).split("\n") : [];
}

function withoutRoot(path: string, root: string): string {
  let file = path;

  if (file.startsWith("file://")) {
    try {
      file = decodeURIComponent(file.slice("file://".length));
    } catch {
      return "";
    }
  }

  return file.startsWith(`${root}/`) ? file.slice(root.length + 1) : "";
}
