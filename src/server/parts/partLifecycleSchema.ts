import { z } from "zod";

import { PART_LIFECYCLE_STATUSES } from "@/lib/partLifecycle";

/** A part's lifecycle status as the API and MCP return it, with the part or a line that names it. */
export const partLifecycleStatusSchema = z.enum(PART_LIFECYCLE_STATUSES).nullable().describe("null for unknown.");
