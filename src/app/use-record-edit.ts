"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import type { LineReason } from "@/app/line-edit-table";
import { recordEditCopy } from "@/app/record-edit-copy";
import { problemsLeft, withoutProblemsAt, type EditedLine, type EditProblem, type StoredText } from "@/lib/recordEdit";
import type { SaveRefusal } from "@/server/recordSave";

// What every large dialog that edits a record with its lines does with what is typed (#805, #808): it reads
// the record as it opens, keeps the form and what was refused, saves, and after somebody else's change puts
// what was typed on the record as it is now. The frame is `record-edit-dialog.tsx`.

type Form<Stored> = { stored: Stored | null };
/** What the form says about itself: how much is changed, what would be refused anyway. */
type ReadForm = { count: number; problems: EditProblem[] };

/** The record's own rules, from its form file in `src/lib`. */
export type RecordRules<Stored, F extends Form<Stored>, R extends ReadForm> = {
  open: (stored: Stored) => F;
  read: (form: F) => R;
  rebase: (form: F, now: Stored) => F;
  lines: (form: F) => EditedLine<unknown>[];
  storedText: (form: F, line: string | null, field: string) => StoredText;
  /** The codes of a line that is gone. */
  goneCodes: string[];
  /** Whether the record as it is now can still take what was typed; it can unless this says otherwise. */
  canRebase?: (form: F, now: Stored) => boolean;
};

type SaveResult<Data> =
  | { ok: true; data: Data }
  | { ok: false; error: string; refusals: SaveRefusal<string>[] };

/** One save, as it is sent and, once what was in its way is gone, sent again. */
export type SentSave<Data> = {
  send: () => Promise<SaveResult<Data>>;
  /** Its refusals at the lines and fields that were sent. */
  place: (refusals: SaveRefusal<string>[]) => EditProblem[];
};

export function useRecordEdit<Stored, F extends Form<Stored>, R extends ReadForm, Data>({
  queryKey,
  readRecord,
  startForm,
  rules,
  loadError,
  describeProblem,
  getErrorMessage,
  onShow,
  onRefused,
  onSaved
}: {
  queryKey: readonly unknown[];
  /** Null for a new record, which starts with `startForm`. */
  readRecord: (() => Promise<Stored | null>) | null;
  startForm?: () => F;
  rules: RecordRules<Stored, F, R>;
  loadError: string;
  /** Why something was refused, in the record's words. */
  describeProblem: (problem: EditProblem, form: F | null) => string;
  getErrorMessage: (code: string) => string;
  /** The form takes a record's values, not a person's. */
  onShow?: (form: F) => void;
  /** Answers true when the page deals with it, as with a missing rate: then the message says what it was. */
  onRefused?: (refusals: SaveRefusal<string>[], saveAgain: () => void) => boolean;
  onSaved: (data: Data) => void;
}) {
  const [form, setForm] = useState<F | null>(() => (readRecord || !startForm ? null : startForm()));
  const [problems, setProblems] = useState<EditProblem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refusedSaves, setRefusedSaves] = useState(0);

  // Read when it opens, not taken from the preview: what is typed is judged against what was seen.
  const query = useQuery({
    queryKey,
    queryFn: () => readRecord!(),
    enabled: readRecord !== null,
    gcTime: 0,
    staleTime: Infinity
  });
  if (query.data && !form) show(rules.open(query.data));

  const read = form && rules.read(form);

  function show(next: F) {
    setForm(next);
    onShow?.(next);
  }

  function clearProblems(line: string | null, fields: string[]) {
    setProblems((found) => withoutProblemsAt(found, line, fields));
    setError(null);
  }

  function refuse(found: EditProblem[], message: string) {
    setProblems(found);
    setError(message);
    setRefusedSaves((count) => count + 1);
  }

  const isChangedMeanwhile = ({ code }: SaveRefusal<string>) => code === "changed-meanwhile" || rules.goneCodes.includes(code);

  const mutation = useMutation({
    mutationFn: async ({ send }: SentSave<Data>) => {
      const result = await send();
      const rereads = !result.ok && readRecord !== null && result.refusals.some(isChangedMeanwhile);
      return { result, now: rereads ? await readRecord().catch(() => null) : null };
    },
    onSuccess: ({ result, now }, sent) => {
      if (result.ok) {
        onSaved(result.data);
        return;
      }
      const found = sent.place(result.refusals);
      if (form && now && (rules.canRebase?.(form, now) ?? true)) {
        const rebased = rules.rebase(form, now);
        show(rebased);
        refuse(
          problemsLeft(found, {
            lines: rules.lines(rebased),
            storedText: (line, field) => rules.storedText(rebased, line, field)
          }),
          recordEditCopy.recordChanged
        );
        return;
      }
      const isTaken = onRefused?.(result.refusals, () => mutation.mutate(sent)) ?? false;
      const hasPlace = found.some(({ line, fields }) => line !== null || fields.length > 0);
      refuse(
        found,
        hasPlace && !isTaken
          ? recordEditCopy.checkMarked
          : describeProblem({ line: null, fields: [], code: result.error }, form)
      );
    },
    onError: () => refuse([], getErrorMessage("database-unavailable"))
  });

  return {
    form,
    setForm,
    read,
    /** For the frame, `RecordEditDialog`. */
    dialog: {
      canSave: read !== null && (readRecord === null || read.count > 0),
      changeCount: read?.count ?? 0,
      error,
      isSaving: mutation.isPending,
      placeholder: form ? undefined : query.isError || query.data === null ? loadError : recordEditCopy.loading,
      refusedSaves
    },
    /** Something was typed at these fields: what was wrong there no longer stands. */
    clearProblems,
    change(next: F, line: string | null, fields: string[]) {
      setForm(next);
      clearProblems(line, fields);
    },
    save(prepare: (read: R) => SentSave<Data>) {
      if (!read) return;
      if (read.problems.length > 0) {
        refuse(read.problems, recordEditCopy.checkMarked);
        return;
      }
      setProblems([]);
      setError(null);
      mutation.mutate(prepare(read));
    },
    /** Why one of the record's own fields was refused. */
    errorAt(field: string): string | undefined {
      const problem = problems.find(({ line, fields }) => line === null && fields.includes(field));
      return problem && describeProblem({ ...problem, fields: [field] }, form);
    },
    /** Why a line was refused, with the names of the fields it is about. */
    reasonsOf(line: string, labels: Record<string, string>): LineReason[] {
      return problems
        .filter((problem) => problem.line === line)
        .map((problem) => {
          const names = problem.fields.map((field) => labels[field] ?? field).join(", ");
          const reason = describeProblem(problem, form);
          return { fields: problem.fields, text: names ? `${names}: ${reason}` : reason };
        });
    }
  };
}
