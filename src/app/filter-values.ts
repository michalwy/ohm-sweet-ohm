import type { FilterDefinition } from "@/app/list-filter-config";
import { readFilterChoices, writeFilterChoices } from "@/lib/filterChoices";

/**
 * What a list's filters are set to when it is opened (#882): what the address says, else what the person used
 * last. Without React and without a browser, so that it is tested alone; `use-filter-url-state.ts` connects it.
 */

/** The value of each filter by its id, empty for a filter that is not in use. */
export type FilterValues = Record<string, string>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Filters = FilterDefinition<any>[];

/** The choice of records without a value, in a filter of type "choice". */
export const NO_VALUE_CHOICE = "__none__";

export type OpenedFilters = {
  values: FilterValues;
  /** The filters whose value comes from memory. One of them that turns out to be gone is dropped. */
  rememberedIds: string[];
  /** Something remembered no longer exists, so what is remembered has to be written again. */
  hasForgotten: boolean;
};

const isRemembered = (filter: Filters[number]) => Boolean(filter.urlParam) && filter.isRemembered !== false;

function cleanValue(filter: Filters[number], value: string) {
  if (filter.type !== "multi-choice") return value;
  const choices = (filter.choiceOptions ?? []).map(({ id }) => id);
  return writeFilterChoices(readFilterChoices(value, choices, filter.startChoices), filter.startChoices);
}

/** Whether what a filter is set to still exists; `undefined` while that is not known. */
export function isKnownFilterValue(filter: Filters[number], value: string): boolean | undefined {
  if (filter.isKnownValue) return filter.isKnownValue(value);
  if (filter.type !== "choice") return true;
  return value === NO_VALUE_CHOICE || (filter.choiceOptions ?? []).some(({ id }) => id === value);
}

function readStoredValues(stored: string | null): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(stored ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * An address with any parameter says itself what to show: its filters, or the record it opens. It is then
 * followed to the letter, and what is remembered is left alone. Only a bare address brings back what was used last.
 */
export function openFilters(filters: Filters, search: string, stored: string | null): OpenedFilters {
  const params = new URLSearchParams(search);
  const values: FilterValues = Object.fromEntries(filters.map(({ id }) => [id, ""]));

  if (params.size > 0) {
    for (const filter of filters) {
      if (filter.urlParam) values[filter.id] = cleanValue(filter, params.get(filter.urlParam) ?? "");
    }
    return { values, rememberedIds: [], hasForgotten: false };
  }

  const storedValues = readStoredValues(stored);
  const rememberedIds: string[] = [];
  let hasForgotten = false;

  for (const filter of filters.filter(isRemembered)) {
    const storedValue = storedValues[filter.id];
    const value = typeof storedValue === "string" ? cleanValue(filter, storedValue) : "";
    if (!value) continue;

    if (isKnownFilterValue(filter, value) === false) {
      hasForgotten = true;
    } else {
      values[filter.id] = value;
      rememberedIds.push(filter.id);
    }
  }

  return { values, rememberedIds, hasForgotten };
}

/** What is kept in the browser: the filters in use, without those a list does not bring back. */
export function writeRememberedFilters(filters: Filters, values: FilterValues): string {
  return JSON.stringify(
    Object.fromEntries(filters.filter((filter) => isRemembered(filter) && values[filter.id]).map(({ id }) => [id, values[id]]))
  );
}

/** The address with the filters in it, everything else in it left as it is. */
export function writeFiltersToAddress(address: string, filters: Filters, values: FilterValues): string {
  const url = new URL(address);

  for (const filter of filters) {
    if (!filter.urlParam) continue;
    const value = values[filter.id] ?? "";
    if (value) url.searchParams.set(filter.urlParam, value);
    else url.searchParams.delete(filter.urlParam);
  }

  return url.toString();
}

/**
 * Whether a filter's value is one of the records a query has read, for `isKnownValue`. An empty answer says
 * nothing: a read that failed gives one too.
 */
export function isAmongRecords<Item>(
  records: Item[] | undefined,
  isReading: boolean,
  isIt: (item: Item) => boolean
): boolean | undefined {
  if (records?.some(isIt)) return true;
  return isReading || !records?.length ? undefined : false;
}
