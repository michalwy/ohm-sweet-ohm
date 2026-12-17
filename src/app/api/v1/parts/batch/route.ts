import { restOperation } from "@/server/api/rest";
import { createPartsImplementation } from "@/server/parts/partsApi";

export const POST = restOperation(createPartsImplementation);
