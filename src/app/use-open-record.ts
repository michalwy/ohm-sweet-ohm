"use client";

import { useCallback, useEffect, useRef } from "react";

import { isShownOnMove } from "@/app/list-table-keys";

/** How long the keyboard rests on a record before the open panel shows it. */
export const SHOW_ON_MOVE_DELAY_MS = 150;

/**
 * What a list does with the record its details panel shows (null while no panel is open). The row
 * stays in sight when the panel takes its place from the list, and gets the focus back from a panel
 * that closed with it. `getRowElement` has to be stable.
 *
 * Returns what to call on each keyboard move: while the panel is open it shows the record moved to,
 * after a short rest, so a key held down does not load every record it passes. Opening another record
 * or closing the panel in the meantime cancels it.
 */
export function useOpenRecord(
  openRowId: string | null,
  getRowElement: (id: string) => HTMLElement | null | undefined
) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousOpenRowIdRef = useRef<string | null>(null);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => cancel, [cancel, openRowId]);

  useEffect(() => {
    const closedRowId = openRowId === null ? previousOpenRowIdRef.current : null;
    previousOpenRowIdRef.current = openRowId;

    if (closedRowId !== null && document.activeElement === document.body) {
      getRowElement(closedRowId)?.focus({ preventScroll: true });
    }
    if (openRowId === null) return undefined;

    // One frame later, when the panel has measured its height.
    const frame = requestAnimationFrame(() => {
      getRowElement(openRowId)?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [getRowElement, openRowId]);

  return useCallback(
    (targetId: string, show: () => void) => {
      cancel();
      if (!isShownOnMove(targetId, openRowId)) return;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        show();
      }, SHOW_ON_MOVE_DELAY_MS);
    },
    [cancel, openRowId]
  );
}
