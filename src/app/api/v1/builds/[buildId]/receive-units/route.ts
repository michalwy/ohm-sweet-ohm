import { restOperation } from "@/server/api/rest";
import {
  receiveBuildUnitsImplementation
} from "@/server/builds/buildApi";

export const POST = restOperation(receiveBuildUnitsImplementation);
