import { restOperation } from "@/server/api/rest";
import { getSupplierIntegrationsImplementation } from "@/server/integrations/supplierApi";

export const GET = restOperation(getSupplierIntegrationsImplementation);
