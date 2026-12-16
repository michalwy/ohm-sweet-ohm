import type { z } from "zod";

import { listPageInputShape, listPageSizeDescription } from "@/server/api/listSchemas";

/**
 * The page an MCP call to a list tool gets when it names no `pageSize` (#347). Pure, so unit tests
 * can load it.
 *
 * REST and the app keep `DEFAULT_LIST_PAGE_SIZE` (50). Over MCP a page is read by a model, and
 * Claude Code puts a text result longer than 50,000 characters in a file instead of the
 * conversation; 50 parts with a full set of attribute values are about 150,000 characters
 * (`tests/integration/mcp-result-size.test.ts`). A caller may still ask for up to
 * `MAX_LIST_PAGE_SIZE`.
 */
export const MCP_DEFAULT_LIST_PAGE_SIZE = 15;

const PAGE_SIZE = "pageSize";

/** Whether an operation takes the shared list page input (`listPageInputShape`). */
export function takesListPage(input: z.ZodType) {
  const shape = (input as { shape?: Record<string, unknown> }).shape;

  return shape?.[PAGE_SIZE] === listPageInputShape.pageSize;
}

/** A list tool's arguments with the MCP default page size when the call names none. */
export function withMcpDefaultPageSize(args: Record<string, unknown>): Record<string, unknown> {
  return args[PAGE_SIZE] === undefined || args[PAGE_SIZE] === null
    ? { ...args, [PAGE_SIZE]: MCP_DEFAULT_LIST_PAGE_SIZE }
    : args;
}

/** A list tool's input schema whose `pageSize` names the MCP default. */
export function withMcpPageSizeDescription(inputSchema: Record<string, unknown>) {
  const properties = inputSchema.properties as Record<string, Record<string, unknown>>;

  return {
    ...inputSchema,
    properties: {
      ...properties,
      [PAGE_SIZE]: {
        ...properties[PAGE_SIZE],
        description: listPageSizeDescription(MCP_DEFAULT_LIST_PAGE_SIZE)
      }
    }
  };
}
