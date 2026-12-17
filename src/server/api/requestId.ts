import { z } from "zod";

/**
 * The optional request id of the calls whose blind repeat would book stock twice (#469): the
 * caller's own, per workspace. Pure, so the operation definitions can import it.
 */
export const requestIdSchema = z
  .string()
  .min(1)
  .max(100)
  .optional()
  .describe(
    "Your id for this call: a repeat with it books nothing and answers as the first (request-id-reused for another request)."
  );
