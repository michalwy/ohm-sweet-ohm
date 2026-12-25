import { restOperation } from "@/server/api/rest";
import { createPartsImplementation, deletePartsImplementation } from "@/server/parts/partsApi";

export const POST = restOperation(createPartsImplementation);
export const DELETE = restOperation(deletePartsImplementation);
