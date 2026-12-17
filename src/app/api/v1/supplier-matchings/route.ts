import { restOperation } from "@/server/api/rest";
import {
  deleteSupplierMatchingsImplementation,
  listSupplierMatchingsImplementation,
  saveSupplierMatchingImplementation
} from "@/server/integrations/supplierApi";

export const GET = restOperation(listSupplierMatchingsImplementation);
export const PUT = restOperation(saveSupplierMatchingImplementation);
export const DELETE = restOperation(deleteSupplierMatchingsImplementation);
