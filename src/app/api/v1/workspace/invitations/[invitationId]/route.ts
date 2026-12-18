import { restOperation } from "@/server/api/rest";
import { cancelWorkspaceInvitationImplementation } from "@/server/members/memberApi";

export const DELETE = restOperation(cancelWorkspaceInvitationImplementation);
