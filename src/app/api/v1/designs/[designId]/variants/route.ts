import { restOperation } from "@/server/api/rest";
import { createDesignVariantImplementation } from "@/server/designs/designApi";

export const POST = restOperation(createDesignVariantImplementation);
