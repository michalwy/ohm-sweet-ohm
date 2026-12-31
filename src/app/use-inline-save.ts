"use client";

import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { EditProblem, InlineChange } from "@/lib/recordEdit";
import type { SaveRefusal } from "@/server/recordSave";

export type SaveInlineValue<Place> = (
  recordId: string,
  place: Place,
  text: string,
  saveAgain: () => void
) => Promise<string | null>;

/**
 * Saves one value of a record from its preview (#807), through the save of the whole record, and answers why
 * it was refused. One at a time: the next value is judged against the record as the last save left it.
 */
export function useInlineSave<Stored, Place, Input>({
  detailKey,
  read,
  send,
  readAgain,
  placeRefusal,
  describe,
  getErrorMessage,
  onRefused,
  onSaved
}: {
  /** The query the preview shows the record from. */
  detailKey: (recordId: string) => readonly unknown[];
  read: (record: Stored, place: Place, text: string) => InlineChange<Input>;
  send: (input: Input) => Promise<{ ok: true } | { ok: false; error: string; refusals: SaveRefusal<string>[] }>;
  /** Reads the record into the preview. */
  readAgain: (recordId: string) => Promise<unknown>;
  placeRefusal: (refusal: SaveRefusal<string>, place: Place) => EditProblem;
  /** Why it was refused, on the record as it is now. */
  describe: (problem: EditProblem, record: Stored) => string;
  getErrorMessage: (error: string) => string;
  onRefused?: (refusal: SaveRefusal<string>, saveAgain: () => void) => void;
  onSaved: (place: Place) => void;
}): SaveInlineValue<Place> {
  const queryClient = useQueryClient();
  const last = useRef<Promise<unknown>>(Promise.resolve());

  return (recordId, place, text, saveAgain) => {
    const saved = last.current
      .then(() => save(recordId, place, text, saveAgain))
      .catch(() => getErrorMessage("database-unavailable"));
    last.current = saved;
    return saved;
  };

  async function save(recordId: string, place: Place, text: string, saveAgain: () => void): Promise<string | null> {
    const queryKey = detailKey(recordId);
    const readNow = () => queryClient.getQueryData<Stored | null>(queryKey);
    const record = readNow();
    if (!record) return getErrorMessage("database-unavailable");
    const change = read(record, place, text);
    if (change.kind === "unchanged") return null;
    if (change.kind === "refused") return describe(change.problem, record);

    const result = await send(change.input);
    if (result.ok) onSaved(place);
    // Refused, it may be because the record is no longer what the preview shows.
    await readAgain(recordId).catch(() => queryClient.invalidateQueries({ queryKey }));
    if (result.ok) return null;

    const [refusal] = result.refusals;
    if (!refusal) return getErrorMessage(result.error);
    onRefused?.(refusal, saveAgain);
    return describe(placeRefusal(refusal, place), readNow() ?? record);
  }
}
