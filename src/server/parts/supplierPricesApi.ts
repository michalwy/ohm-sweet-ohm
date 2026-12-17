import "server-only";

import { implementOperation } from "@/server/api/execute";
import {
  getPartPricesOperation,
  refreshPartPricesOperation,
  setPartPriceOperation
} from "@/server/parts/supplierPriceOperations";
import {
  getPartSupplierPrices,
  refreshPartSupplierPrices,
  setPartSupplierPrice
} from "@/server/parts/supplierPrices";

/** The supplier price list in REST and MCP (#421), over the domain code the part panel uses. */

export const getPartPricesImplementation = implementOperation(getPartPricesOperation, (actor, input) =>
  getPartSupplierPrices(actor, input.id)
);

export const refreshPartPricesImplementation = implementOperation(
  refreshPartPricesOperation,
  (actor, input) => refreshPartSupplierPrices(actor, input.id)
);

export const setPartPriceImplementation = implementOperation(setPartPriceOperation, (actor, input) =>
  setPartSupplierPrice(actor, {
    partId: input.id,
    supplierId: input.supplierId,
    currency: input.currency,
    supplierSku: input.supplierSku ?? null,
    breaks: input.breaks
  })
);
