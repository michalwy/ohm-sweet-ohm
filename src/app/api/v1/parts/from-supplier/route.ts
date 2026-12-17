import { restOperation } from "@/server/api/rest";
import { createPartFromSupplierImplementation } from "@/server/parts/partsApi";

export const POST = restOperation(createPartFromSupplierImplementation);
