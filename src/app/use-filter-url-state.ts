"use client";

import { useEffect, useLayoutEffect, useState } from "react";

import type { FilterDefinition } from "@/app/list-filter-config";
import {
  isKnownFilterValue,
  openFilters,
  writeFiltersToAddress,
  writeRememberedFilters,
  type FilterValues
} from "@/app/filter-values";
import { usePersonId, useWorkspaceSlug } from "@/app/workspace-context";

export type { FilterValues };

export type UseFilterUrlStateResult = {
  /** What the controls show. */
  filterValues: FilterValues;
  /** What the list is read with: what is typed gets here once the typing pauses, everything else at once. */
  settledFilterValues: FilterValues;
  /** False until it is known what the list is opened with. Nothing is read or shown before. */
  areFiltersLoaded: boolean;
  setFilterValue: (id: string, value: string) => void;
  clearFilterValues: () => void;
  hasActiveFilters: boolean;
};

type State = {
  values: FilterValues;
  settledValues: FilterValues;
  rememberedIds: string[];
  isLoaded: boolean;
  /** The person has changed a filter here, or a remembered one is gone: the browser keeps what is set now. */
  isToRemember: boolean;
};

const NOT_LOADED: State = { values: {}, settledValues: {}, rememberedIds: [], isLoaded: false, isToRemember: false };

// Without the browser's storage (full, or switched off) a list just does not remember.
function readStorage(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Nothing to do about it.
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function syncUrl(filters: FilterDefinition<any>[], values: FilterValues) {
  const address = writeFiltersToAddress(window.location.href, filters, values);
  if (address !== window.location.href) window.history.replaceState(window.history.state, "", address);
}

const isSame = (one: FilterValues, other: FilterValues) =>
  Object.keys({ ...one, ...other }).every((id) => (one[id] ?? "") === (other[id] ?? ""));

/**
 * What the filters of a list are set to: kept in the address, and remembered in the browser for the next
 * time this person opens the list in this workspace (#882). The rules are in `filter-values.ts`.
 */
export function useFilterUrlState(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  filters: FilterDefinition<any>[],
  /** Names the list in the browser's storage, as its column settings do. */
  listKey: string
): UseFilterUrlStateResult {
  const workspaceSlug = useWorkspaceSlug();
  const personId = usePersonId();
  const storageKey = `oso:filter-values:${listKey}:${workspaceSlug}:${personId}`;
  const [state, setState] = useState<State>(NOT_LOADED);
  const { values, settledValues, isLoaded, isToRemember } = state;

  // Before the first paint and together with the column settings, so that the list is asked for once. Not
  // earlier: the server draws the page without the address and the browser's storage.
  useLayoutEffect(() => {
    const opened = openFilters(filters, window.location.search, readStorage(storageKey));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState({
      values: opened.values,
      settledValues: opened.values,
      rememberedIds: opened.rememberedIds,
      isLoaded: true,
      isToRemember: opened.hasForgotten
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a list is opened once; `filters` is what it has then
  }, [storageKey]);

  const settleDelayMs = filters.reduce((max, { debounceMs }) => Math.max(max, debounceMs ?? 0), 0);

  useEffect(() => {
    if (!isLoaded) return undefined;

    const timeoutId = window.setTimeout(() => {
      setState((current) => (isSame(current.settledValues, values) ? current : { ...current, settledValues: values }));
      syncUrl(filters, values);
    }, settleDelayMs);

    return () => window.clearTimeout(timeoutId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a changed value has to settle
  }, [values, isLoaded]);

  useEffect(() => {
    if (isToRemember) writeStorage(storageKey, writeRememberedFilters(filters, values));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a changed value is kept
  }, [values, isToRemember, storageKey]);

  // Suppliers, designs and the like are known only after the page has asked for them.
  const goneIds = state.rememberedIds
    .filter((id) => {
      const filter = filters.find((candidate) => candidate.id === id);
      return filter && values[id] && isKnownFilterValue(filter, values[id]) === false;
    })
    .join(" ");

  useEffect(() => {
    if (!goneIds) return;
    const gone = Object.fromEntries(goneIds.split(" ").map((id) => [id, ""]));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState((current) => ({
      ...current,
      values: { ...current.values, ...gone },
      settledValues: { ...current.settledValues, ...gone },
      isToRemember: true
    }));
  }, [goneIds]);

  function setFilterValue(id: string, value: string) {
    const isTyped = Boolean(filters.find((filter) => filter.id === id)?.debounceMs);

    setState((current) => ({
      ...current,
      values: { ...current.values, [id]: value },
      settledValues: isTyped ? current.settledValues : { ...current.settledValues, [id]: value },
      // Chosen now, so it exists.
      rememberedIds: current.rememberedIds.filter((rememberedId) => rememberedId !== id),
      isToRemember: true
    }));
  }

  function clearFilterValues() {
    const cleared = Object.fromEntries(Object.keys(values).map((id) => [id, ""]));
    setState((current) => ({ ...current, values: cleared, settledValues: cleared, isToRemember: true }));
    syncUrl(filters, cleared);
  }

  const hasActiveFilters = Object.values(values).some((value) => value.trim() !== "");

  return {
    filterValues: values,
    settledFilterValues: settledValues,
    areFiltersLoaded: isLoaded,
    setFilterValue,
    clearFilterValues,
    hasActiveFilters
  };
}
