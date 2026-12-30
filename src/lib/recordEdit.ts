// Isomorphic: what the large dialog that edits a record with its lines keeps of them (#805). The dialog
// itself is `src/app/record-edit-dialog.tsx`; each record adds its own fields and what a save sends.

/** A line in the dialog: one that is saved already, or a new one. Its key stays the same while it is open. */
export type EditedLine<Stored> = {
  key: string;
  stored: Stored | null;
  /** A saved line is only marked, so that it can be kept after all, and a refusal has a place to stand. */
  isRemoved: boolean;
};

/** Why the record cannot be saved, at its place: some fields, a whole line, or the record itself. */
export type EditProblem = {
  /** The line's key; null for the record's own fields. */
  line: string | null;
  /** None when it is about the whole line or record. */
  fields: string[];
  code: string;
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
