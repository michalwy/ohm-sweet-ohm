import "server-only";

import { ADMIN_PERMISSION } from "@/server/access-control/permissions";
import { workspaceDb } from "@/server/db/prisma";

type AssignMemberRolesInput = {
  /** The member's workspace: the roles are read and written in a session that acts for it (#554). */
  workspaceId: string;
  workspaceMemberId: string;
  roleIds: string[];
};

export async function assignWorkspaceMemberRoles({
  workspaceId,
  workspaceMemberId,
  roleIds
}: AssignMemberRolesInput) {
  const uniqueRoleIds = [...new Set(roleIds)];

  if (uniqueRoleIds.length === 0) {
    throw new Error("member-requires-role");
  }

  const db = workspaceDb(workspaceId);
  const member = await db.workspaceMember.findUniqueOrThrow({
    where: { id: workspaceMemberId },
    include: {
      roles: {
        include: {
          role: {
            include: {
              permissions: true
            }
          }
        }
      }
    }
  });

  const roles = await db.role.findMany({
    where: {
      id: { in: uniqueRoleIds },
      workspaceId: member.workspaceId
    },
    select: { id: true }
  });

  if (roles.length !== uniqueRoleIds.length) {
    throw new Error("role-not-in-workspace");
  }

  const currentlyHasAdmin = member.roles.some(({ role }) =>
    role.permissions.some(({ permissionKey }) => permissionKey === ADMIN_PERMISSION)
  );
  const willHaveAdmin = await db.role.findFirst({
    where: {
      id: { in: uniqueRoleIds },
      permissions: {
        some: {
          permissionKey: ADMIN_PERMISSION
        }
      }
    },
    select: { id: true }
  });

  if (currentlyHasAdmin && !willHaveAdmin) {
    await assertWorkspaceKeepsAdminMember(member.workspaceId, member.id);
  }

  return db.$transaction(async (tx) => {
    await tx.workspaceMemberRole.deleteMany({
      where: { workspaceMemberId }
    });

    await tx.workspaceMemberRole.createMany({
      data: uniqueRoleIds.map((roleId) => ({
        workspaceMemberId,
        roleId
      }))
    });
  });
}

async function assertWorkspaceKeepsAdminMember(
  workspaceId: string,
  excludedWorkspaceMemberId: string
) {
  const otherAdminMember = await workspaceDb(workspaceId).workspaceMember.findFirst({
    where: {
      workspaceId,
      id: {
        not: excludedWorkspaceMemberId
      },
      roles: {
        some: {
          role: {
            permissions: {
              some: {
                permissionKey: ADMIN_PERMISSION
              }
            }
          }
        }
      }
    },
    select: { id: true }
  });

  if (!otherAdminMember) {
    throw new Error("workspace-requires-admin");
  }
}
