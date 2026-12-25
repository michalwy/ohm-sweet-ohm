import { z } from "zod";

import { DEFAULT_LIST_PAGE_SIZE, MAX_LIST_PAGE_SIZE } from "@/server/paginationLimits";

/** How the `pageSize` input is described, for the default page size a caller gets. */
export function listPageSizeDescription(defaultPageSize: number) {
  return `Items per page; ${defaultPageSize} when omitted.`;
}

/** The cursor-paging input every list operation shares (see `src/server/pagination.ts`). */
export const listPageInputShape = {
  cursor: z
    .string()
    .nullish()
    .describe("The previous page's nextCursor; omit for the first."),
  pageSize: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIST_PAGE_SIZE)
    .nullish()
    .describe(listPageSizeDescription(DEFAULT_LIST_PAGE_SIZE)),
  sortDir: z.enum(["asc", "desc"]).optional().describe("Sort direction; ascending when omitted.")
};

/** The page every list operation returns, for an item schema. */
export function listPageOutputSchema<TItem extends z.ZodType>(item: TItem) {
  return z.object({
    items: z.array(item),
    nextCursor: z
      .string()
      .nullable()
      .describe("The next page's cursor; null on the last."),
    totalCount: z.number().int().describe("Items before any filter."),
    filteredCount: z.number().int().describe("Items matching the filters.")
  });
}
