import { z } from "zod";

import type { Operation } from "@/server/api/operations";
import { purchaseOrderSchema, purchaseOrderSummarySchema } from "@/server/purchase-orders/purchaseOrderOperations";

/**
 * An operation that answers the whole purchase order, as the result or in its `purchaseOrder`, with the
 * order's summary in its place (#793); null for any other. Pure, so unit tests can load it;
 * `orderSummaryAnswers.ts` binds it to what the tool does.
 */
export function withOrderSummaryOutput(operation: Operation<z.ZodType, z.ZodType>) {
  const { output } = operation;
  if (output === purchaseOrderSchema) {
    return { operation: { ...operation, output: purchaseOrderSummarySchema as z.ZodType }, at: "result" as const };
  }
  if (output instanceof z.ZodObject && output.shape.purchaseOrder === purchaseOrderSchema) {
    return {
      operation: { ...operation, output: output.extend({ purchaseOrder: purchaseOrderSummarySchema }) as z.ZodType },
      at: "purchaseOrder" as const
    };
  }
  return null;
}
