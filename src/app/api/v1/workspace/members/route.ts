import { restOperation } from "@/server/api/rest";
import { listWorkspaceMembersImplementation } from "@/server/members/memberApi";

export const GET = restOperation(listWorkspaceMembersImplementation);
