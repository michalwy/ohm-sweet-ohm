import { notFound, redirect } from "next/navigation";

import { MembersClient } from "@/app/members-client";
import { membersCopy as copy } from "@/app/members-copy";
import { WorkspaceShell } from "@/app/workspace-shell";
import { actorHasPermission } from "@/server/access-control/actor";
import { getCurrentSession, getCurrentWorkspaceContextBySlug } from "@/server/auth/currentContext";
import { isExternalIdentity } from "@/server/auth/identitySource";
import { listWorkspaceMembers } from "@/server/members/workspaceMembers";

export const dynamic = "force-dynamic";

/**
 * Settings → Members (#58): the workspace's members, their roles, invitations and removal, for
 * those who hold `members:read` (to see) and `members:write` (to change).
 */

type MembersPageProps = {
  params: Promise<{ workspaceSlug: string }>;
};

export default async function MembersSettingsPage({ params }: MembersPageProps) {
  const { workspaceSlug } = await params;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  const canRead = actorHasPermission(context, "members:read");
  const view = canRead ? await listWorkspaceMembers(context.workspace.id) : null;

  return (
    <WorkspaceShell
      activeNavItem="settings-members"
      intro={copy.intro}
      title={copy.title}
      userEmail={context.user.email}
      workspaceName={context.workspace.name}
      workspaceSlug={workspaceSlug}
    >
      {view ? (
        <MembersClient
          canManage={actorHasPermission(context, "members:write")}
          currentUserId={context.user.id}
          external={isExternalIdentity()}
          initial={view}
          workspaceSlug={workspaceSlug}
        />
      ) : (
        <p className="text-sm text-[var(--color-text-muted)]">{copy.noPermission}</p>
      )}
    </WorkspaceShell>
  );
}
