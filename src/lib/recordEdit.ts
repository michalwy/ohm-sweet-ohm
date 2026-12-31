// Isomorphic: what the large dialog that edits a record with its lines keeps of them (#805). The dialog
// itself is `src/app/record-edit-dialog.tsx`; each record adds its own fields and what a save sends.

import type { SaveRefusal } from "@/server/recordSave";

/** A line in the dialog: one that is saved already, or a new one. Its key stays the same while it is open. */
export type EditedLine<Stored> = {
  key: string;
  stored: Stored | null;
  /** A saved line is only marked, so that it can be kept after all, and a refusal has a place to stand. */
  isRemoved: boolean;
};

/** The part that a line is, as a picker or the record gives it. */
export type LinePart = { id: string; catalogNumber: string; manufacturerName: string | null; description: string | null };

/** Why the record cannot be saved, at its place: some fields, a whole line, or the record itself. */
export type EditProblem = {
  /** The line's key; null for the record's own fields. */
  line: string | null;
  /** None when it is about the whole line or record. */
  fields: string[];
  code: string;
  /** What it is about beside its place, where the code alone does not say it. */
  details?: Record<string, string>;
};

/** The problems left once one of the fields is typed in again. */
export function withoutProblemsAt(problems: EditProblem[], line: string | null, fields: readonly string[]): EditProblem[] {
  return problems.filter(
    (problem) => problem.line !== line || !problem.fields.some((field) => fields.includes(field))
  );
}

/** The names of the text fields that no longer say what they said; spaces around a text do not count. */
export function changedFields<Field extends string>(
  fields: readonly Field[],
  typed: Record<Field, string>,
  opened: Record<Field, string>
): Field[] {
  return fields.filter((field) => typed[field].trim() !== opened[field].trim());
}

/** Takes a line out: a new one is gone, a saved one is marked. */
export function removeLine<Line extends EditedLine<unknown>>(lines: Line[], key: string): Line[] {
  return lines.flatMap((line) => {
    if (line.key !== key) return [line];
    return line.stored === null ? [] : [{ ...line, isRemoved: true }];
  });
}

export function keepLine<Line extends EditedLine<unknown>>(lines: Line[], key: string): Line[] {
  return lines.map((line) => (line.key === key ? { ...line, isRemoved: false } : line));
}

/**
 * What was typed on top of the record as it is now, after somebody else changed it. Lines keep the order of
 * the record, new ones stay last. A saved line that is gone stays as a new one if it was edited.
 */
export function rebaseLines<Line extends EditedLine<unknown>>(
  lines: Line[],
  now: Line[],
  { isEdited, merge }: { isEdited: (line: Line) => boolean; merge: (typed: Line, now: Line) => Line }
): Line[] {
  const typed = new Map(lines.map((line) => [line.key, line]));
  const isNow = new Set(now.map((line) => line.key));
  return [
    ...now.map((line) => {
      const before = typed.get(line.key);
      return before ? { ...merge(before, line), isRemoved: before.isRemoved } : line;
    }),
    ...lines.flatMap((line) => {
      if (isNow.has(line.key)) return [];
      if (line.stored === null) return [line];
      return !line.isRemoved && isEdited(line) ? [{ ...line, stored: null }] : [];
    })
  ];
}

// --- Texts ---

/** What a save sends for a text that may be empty. */
export const textOrNull = (text: string) => text.trim() || null;

export function pickTexts<Field extends string>(
  texts: Partial<Record<Field, string>>,
  fields: readonly Field[]
): Partial<Record<Field, string>> {
  return Object.fromEntries(fields.map((field) => [field, texts[field]])) as Partial<Record<Field, string>>;
}

/** Whether a refused field still differs from what is stored, and what that is. */
export type StoredText = { isChanged: boolean; stored: string };

export function compareText(typed: Record<string, string>, stored: Record<string, string>, field: string): StoredText {
  return {
    isChanged: (typed[field] ?? "").trim() !== (stored[field] ?? "").trim(),
    stored: stored[field] ?? ""
  };
}

// --- A refused save ---

/** The keys of the lines in the lists that are sent, where a refusal points. */
export type LinePlaces = Record<"added" | "changed" | "removed", string[]>;

export const noLinePlaces = (): LinePlaces => ({ added: [], changed: [], removed: [] });

/** The refusals of a save at the lines and fields they are about. `places` has the lines of each kind. */
export function placeRefusals<On extends string>(
  refusals: SaveRefusal<On>[],
  places: Partial<Record<On, LinePlaces>>
): EditProblem[] {
  return refusals.map(({ on, list, index, fields, code, details }) => ({
    line: !list || index === undefined ? null : (places[on]?.[list][index] ?? null),
    // A line's part is no field: the reason stands for the whole line.
    fields: list === "removed" ? [] : fields.filter((field) => field !== "partId"),
    code,
    ...(details && { details })
  }));
}

/** The refusals that still stand once the form took the record's values of now. */
export function problemsLeft(
  problems: EditProblem[],
  { lines, storedText }: { lines: EditedLine<unknown>[]; storedText: (line: string | null, field: string) => StoredText }
): EditProblem[] {
  const keys = new Set(lines.map(({ key }) => key));
  return problems.flatMap((problem) => {
    if (problem.line !== null && !keys.has(problem.line)) return [];
    if (problem.code !== "changed-meanwhile" || problem.fields.length === 0) return [problem];
    // Each with its own value of now.
    return problem.fields
      .filter((field) => storedText(problem.line, field).isChanged)
      .map((field) => ({ ...problem, fields: [field] }));
  });
}

// --- One value of a preview ---

/** What a text typed into one value of a record does to it as it is now. */
export type InlineChange<Input> =
  | { kind: "unchanged" }
  | { kind: "refused"; problem: EditProblem }
  | { kind: "save"; input: Input };

/**
 * Why the save of one value in a preview was refused. When somebody else changed another value that it hangs
 * on, such as the quantity of a price, it is about the line and not about this field (`aliases` name it too).
 */
export function placeInlineRefusal(
  { code, fields }: Pick<SaveRefusal<string>, "code" | "fields">,
  { line, field, aliases = [] }: { line: string | null; field: string; aliases?: string[] }
): EditProblem {
  const isHere = [field, ...aliases].some((name) => fields.includes(name));
  return { line, fields: code === "changed-meanwhile" && !isHere ? [] : [field], code };
}
