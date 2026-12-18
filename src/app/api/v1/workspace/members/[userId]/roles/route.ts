import { restOperation } from "@/server/api/rest";
import { setWorkspaceMemberRolesImplementation } from "@/server/members/memberApi";

export const PUT = restOperation(setWorkspaceMemberRolesImplementation);
