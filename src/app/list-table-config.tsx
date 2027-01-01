"use client";

import type { Dispatch, SetStateAction } from "react";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import type {
  ColumnOrderState,
  ColumnSizingState,
  SortingState,
  VisibilityState
} from "@tanstack/react-table";

export type ListColumnId = string;

export type ListColumnDefinition = {
  id: ListColumnId;
  label: string;
  group?: "base" | "attribute";
  defaultVisible?: boolean;
  defaultWidth?: number;
  minWidth?: number;
  maxWidth?: number;
  sortable?: boolean;
  align?: "left" | "right" | "center";
  /**
   * The column shows a short measured quantity: the part Value, or an attribute of type Quantity.
   * Such columns are centered, header and cells, in every list (#245); set it through
   * `partValueColumnFlags()` / `attributeColumnFlags()` (`list-column-align.ts`) rather than by hand.
   */
  measuredQuantity?: boolean;
};

export type StoredListConfiguration = {
  columnVisibility: VisibilityState;
  columnOrder: ColumnOrderState;
  sorting: SortingState;
  columnSizing: ColumnSizingState;
};

/** What was remembered of a list, put on the columns it has now: one it lost is left out, a new one comes last. */
export function readListConfiguration(
  rawValue: string | null,
  defaults: StoredListConfiguration,
  fixedColumnIds: ListColumnId[]
): StoredListConfiguration {
  if (!rawValue) {
    return defaults;
  }

  try {
    const parsed = JSON.parse(rawValue) as Partial<StoredListConfiguration>;
    const allowedColumnIds = new Set(defaults.columnOrder);
    const fixedColumnIdSet = new Set(fixedColumnIds);
    const parsedOrder = (parsed.columnOrder ?? []).filter((columnId) =>
      allowedColumnIds.has(columnId)
    );
    const missingOrder = defaults.columnOrder.filter(
      (columnId) => !parsedOrder.includes(columnId)
    );
    const mergedOrderUnnormalized = [...parsedOrder, ...missingOrder];
    const mergedOrder = [
      ...mergedOrderUnnormalized.filter((columnId) => !fixedColumnIdSet.has(columnId)),
      ...fixedColumnIds.filter((columnId) => mergedOrderUnnormalized.includes(columnId))
    ];
    const mergedVisibility: VisibilityState = { ...defaults.columnVisibility };

    Object.entries(parsed.columnVisibility ?? {}).forEach(([columnId, isVisible]) => {
      if (allowedColumnIds.has(columnId)) {
        mergedVisibility[columnId] = isVisible;
      }
    });

    const mergedSizing: ColumnSizingState = { ...defaults.columnSizing };
    Object.entries(parsed.columnSizing ?? {}).forEach(([columnId, width]) => {
      if (allowedColumnIds.has(columnId) && typeof width === "number") {
        mergedSizing[columnId] = width;
      }
    });

    const mergedSorting = (parsed.sorting ?? []).filter((item) =>
      allowedColumnIds.has(item.id)
    );

    return {
      columnVisibility: mergedVisibility,
      columnOrder: mergedOrder,
      sorting: mergedSorting,
      columnSizing: mergedSizing
    };
  } catch {
    return defaults;
  }
}

type UseListTableConfigurationInput = {
  storageKey: string;
  columns: ListColumnDefinition[];
  fixedColumnIds?: ListColumnId[];
};

export type UseListTableConfigurationResult = {
  columnVisibility: VisibilityState;
  columnOrder: ColumnOrderState;
  sorting: SortingState;
  columnSizing: ColumnSizingState;
  configurableColumns: ListColumnDefinition[];
  setColumnVisible: (columnId: ListColumnId, isVisible: boolean) => void;
  moveColumn: (columnId: ListColumnId, direction: "up" | "down") => void;
  setColumnWidth: (columnId: ListColumnId, widthPx: number) => void;
  setColumnSorting: (columnId: ListColumnId, mode: "none" | "asc" | "desc") => void;
  resetConfiguration: () => void;
  setColumnOrder: Dispatch<SetStateAction<ColumnOrderState>>;
  setColumnVisibility: Dispatch<SetStateAction<VisibilityState>>;
  setSorting: Dispatch<SetStateAction<SortingState>>;
  setColumnSizing: Dispatch<SetStateAction<ColumnSizingState>>;
  isLoaded: boolean;
};

export function useListTableConfiguration({
  storageKey,
  columns,
  fixedColumnIds = []
}: UseListTableConfigurationInput): UseListTableConfigurationResult {
  const defaults = useMemo(() => {
    const defaultOrder = [
      ...columns.map((column) => column.id),
      ...fixedColumnIds
    ];
    const defaultVisibility = Object.fromEntries(
      columns.map((column) => [column.id, column.defaultVisible !== false])
    );
    const defaultSizing = Object.fromEntries(
      columns
        .filter((column) => typeof column.defaultWidth === "number")
        .map((column) => [column.id, column.defaultWidth as number])
    );

    return {
      columnOrder: defaultOrder,
      columnVisibility: defaultVisibility as VisibilityState,
      sorting: [] as SortingState,
      columnSizing: defaultSizing as ColumnSizingState
    };
  }, [columns, fixedColumnIds]);

  const columnById = useMemo(
    () => new Map(columns.map((column) => [column.id, column])),
    [columns]
  );

  function getStoredState() {
    return readListConfiguration(
      typeof window === "undefined" ? null : window.localStorage.getItem(storageKey),
      defaults,
      fixedColumnIds
    );
  }

  const [isLoaded, setIsLoaded] = useState(false);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(
    defaults.columnVisibility
  );
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>(
    defaults.columnOrder
  );
  const [sorting, setSorting] = useState<SortingState>(defaults.sorting);
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>(
    defaults.columnSizing
  );

  useLayoutEffect(() => {
    const nextState = getStoredState();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setColumnVisibility(nextState.columnVisibility);
    setColumnOrder(nextState.columnOrder);
    setSorting(nextState.sorting);
    setColumnSizing(nextState.columnSizing);
    setIsLoaded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- getStoredState closes over storageKey (already in deps); adding it would cause infinite loop
  }, [storageKey]);

  useEffect(() => {
    if (!isLoaded) {
      return;
    }

    if (typeof window === "undefined") {
      return;
    }

    const rawValue = window.localStorage.getItem(storageKey);
    if (rawValue) {
      return;
    }

    // eslint-disable-next-line react-hooks/set-state-in-effect
    setColumnVisibility(defaults.columnVisibility);
    setColumnOrder(defaults.columnOrder);
    setSorting(defaults.sorting);
    setColumnSizing(defaults.columnSizing);
  }, [defaults, isLoaded, storageKey]);

  useEffect(() => {
    if (!isLoaded) {
      return;
    }

    if (typeof window === "undefined") {
      return;
    }

    const payload: StoredListConfiguration = {
      columnVisibility,
      columnOrder,
      sorting,
      columnSizing
    };

    window.localStorage.setItem(storageKey, JSON.stringify(payload));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isLoaded is intentionally omitted: this effect persists data changes, isLoaded is only a guard against writing before initial load
  }, [columnOrder, columnSizing, columnVisibility, sorting, storageKey]);

  function setColumnVisible(columnId: ListColumnId, isVisible: boolean) {
    setColumnVisibility((currentState) => ({
      ...currentState,
      [columnId]: isVisible
    }));
  }

  function moveColumn(columnId: ListColumnId, direction: "up" | "down") {
    setColumnOrder((currentOrder) => {
      const index = currentOrder.indexOf(columnId);
      if (index < 0) {
        return currentOrder;
      }

      const nextIndex = direction === "up" ? index - 1 : index + 1;
      if (nextIndex < 0 || nextIndex >= currentOrder.length) {
        return currentOrder;
      }

      const nextOrder = [...currentOrder];
      const [item] = nextOrder.splice(index, 1);
      nextOrder.splice(nextIndex, 0, item);
      return nextOrder;
    });
  }

  function setColumnWidth(columnId: ListColumnId, widthPx: number) {
    if (!Number.isFinite(widthPx)) {
      return;
    }

    const columnDefinition = columnById.get(columnId);
    const minWidth = columnDefinition?.minWidth ?? 72;
    const maxWidth = columnDefinition?.maxWidth ?? 640;
    const nextWidth = Math.max(minWidth, Math.min(maxWidth, Math.round(widthPx)));

    setColumnSizing((currentState) => ({
      ...currentState,
      [columnId]: nextWidth
    }));
  }

  function setColumnSorting(columnId: ListColumnId, mode: "none" | "asc" | "desc") {
    if (mode === "none") {
      setSorting((currentSorting) =>
        currentSorting.filter((item) => item.id !== columnId)
      );
      return;
    }

    setSorting([{ id: columnId, desc: mode === "desc" }]);
  }

  function resetConfiguration() {
    setColumnVisibility(defaults.columnVisibility);
    setColumnOrder(defaults.columnOrder);
    setSorting(defaults.sorting);
    setColumnSizing(defaults.columnSizing);
  }

  const configurableColumns = useMemo(
    () => columns.filter((column) => !fixedColumnIds.includes(column.id)),
    [columns, fixedColumnIds]
  );

  return {
    columnVisibility,
    columnOrder,
    sorting,
    columnSizing,
    configurableColumns,
    setColumnVisible,
    moveColumn,
    setColumnWidth,
    setColumnSorting,
    resetConfiguration,
    setColumnOrder,
    setColumnVisibility,
    setSorting,
    setColumnSizing,
    isLoaded
  };
}
