import "server-only";

import type { OperationImplementation } from "@/server/api/execute";
import { withOrderSummaryOutput } from "@/server/mcp/orderSummaryOperation";
import { getPurchaseOrderSummary } from "@/server/purchase-orders/purchaseOrderMutations";

/**
 * A tool that changes a purchase order, answering the order's summary where the operation answers the
 * whole order (#793): what `list_purchase_orders` gives for it, without its items, additional costs,
 * receipts and returns. Entering an invoice is a call for each line, and with the whole order in every
 * answer they filled the conversation with lines the assistant had just sent. What an operation says
 * beside the order (a new item's id, `overDeliveries`) stays. REST answers the whole order, as before:
 * leaving fields out there would break its callers (ADR 0030).
 */
export function answerOrderSummary(implementation: OperationImplementation): OperationImplementation {
  const short = withOrderSummaryOutput(implementation.operation);
  if (!short || implementation.actsIn !== "workspace") {
    throw new Error(`${implementation.operation.name} does not answer a purchase order`);
  }

  return {
    actsIn: "workspace",
    operation: short.operation,
    run: async (actor, input) => {
      const result = (await implementation.run(actor, input)) as { id: string; purchaseOrder: { id: string } };
      const order = short.at === "result" ? result : result.purchaseOrder;
      const summary = await getPurchaseOrderSummary(actor.workspace.id, order.id);

      if (!summary) {
        throw new Error("purchase-order-not-found");
      }

      return short.at === "result" ? summary : { ...result, purchaseOrder: summary };
    }
  };
}
