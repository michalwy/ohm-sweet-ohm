import { restOperation } from "@/server/api/rest";
import { inviteWorkspaceMemberImplementation } from "@/server/members/memberApi";

export const POST = restOperation(inviteWorkspaceMemberImplementation);
