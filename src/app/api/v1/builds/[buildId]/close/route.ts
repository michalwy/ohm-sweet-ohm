import { restOperation } from "@/server/api/rest";
import {
  closeBuildImplementation
} from "@/server/builds/buildApi";

export const POST = restOperation(closeBuildImplementation);
