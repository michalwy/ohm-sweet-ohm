import { restOperation } from "@/server/api/rest";
import { removeWorkspaceMemberImplementation } from "@/server/members/memberApi";

export const DELETE = restOperation(removeWorkspaceMemberImplementation);
