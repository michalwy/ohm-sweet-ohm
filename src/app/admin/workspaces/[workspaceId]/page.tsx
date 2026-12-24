import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { adminCopy as copy } from "@/app/admin/admin-copy";
import {
  AdminHeader,
  adminCardClass,
  adminNumericClass,
  adminPageClass,
  adminTableClass,
  adminTdClass,
  adminThClass
} from "@/app/admin/admin-header";
import { AttachUserToWorkspace, MemberRowActions, WorkspaceLifecycleActions } from "@/app/admin/workspace-controls";
import { WorkspaceStateLabel } from "@/app/admin/workspace-state-label";
import { formatBytes } from "@/lib/formatBytes";
import { getAdminWorkspace } from "@/server/admin/adminWorkspaces";
import { getSessionInstanceAdmin } from "@/server/admin/instanceAdminSession";
import { getCurrentSession } from "@/server/auth/currentContext";
import { getRetentionDays } from "@/server/workspaces/retentionConfig";

export const dynamic = "force-dynamic";

function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

/**
 * One workspace in the instance admin panel (#437): its state, members and lifecycle actions, and
 * the members' roles, attaching and detaching (#438). Not what is inside it.
 */
export default async function AdminWorkspacePage({ params }: { params: Promise<{ workspaceId: string }> }) {
  if (!(await getCurrentSession())) {
    redirect("/sign-in");
  }

  if (!(await getSessionInstanceAdmin())) {
    notFound();
  }

  const { workspaceId } = await params;
  const workspace = await getAdminWorkspace(workspaceId).catch(() => null);

  if (!workspace) {
    notFound();
  }

  const editable = workspace.state === "active";

  return (
    <main className="min-h-screen bg-[var(--color-bg-page)] text-[var(--color-text-primary)]">
      <div className={adminPageClass}>
        <AdminHeader backHref="/admin/workspaces" backLabel={copy.workspacesTitle} />

        <div className="flex items-end justify-between gap-4 py-6">
          <div>
            <h1 className="text-2xl font-semibold tracking-normal">
              {workspace.name}
              <span className="ml-3 align-middle font-mono text-sm text-[var(--color-text-muted)]">
                /w/{workspace.slug}
              </span>
            </h1>
            <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">
              {copy.workspaceCreated(isoDate(workspace.createdAt))}
              {workspace.archivedAt ? ` · ${copy.workspaceArchivedOn(isoDate(workspace.archivedAt))}` : ""} ·{" "}
              {copy.columnStorage} {formatBytes(workspace.bytes)}
            </p>
            <div className="text-sm leading-6">
              <WorkspaceStateLabel workspace={workspace} />
            </div>
            <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{copy.workspaceIntro}</p>
          </div>
          <WorkspaceLifecycleActions
            retentionDays={getRetentionDays()}
            slug={workspace.slug}
            state={workspace.state}
            workspaceId={workspace.id}
          />
        </div>

        <section aria-labelledby="admin-workspace-members-heading" className={adminCardClass}>
          <div className="mb-3 flex items-center justify-between gap-4">
            <h2 id="admin-workspace-members-heading" className="text-lg font-semibold">
              {copy.membersTitle}
            </h2>
            {editable ? <AttachUserToWorkspace roles={workspace.roles} workspaceId={workspace.id} /> : null}
          </div>
          {workspace.members.length === 0 ? (
            <p className="text-sm text-[var(--color-text-muted)]">{copy.noMembers}</p>
          ) : (
            <table className={adminTableClass}>
              <thead>
                <tr>
                  <th className={adminThClass}>{copy.columnMember}</th>
                  <th className={adminThClass}>{copy.columnName}</th>
                  <th className={adminThClass}>{copy.columnUserRoles}</th>
                  <th className={adminThClass}>{copy.columnJoined}</th>
                  {editable ? <th className={`${adminThClass} ${adminNumericClass}`} /> : null}
                </tr>
              </thead>
              <tbody>
                {workspace.members.map((member) => (
                  <tr key={member.userId}>
                    <td className={adminTdClass}>
                      <Link
                        className="font-medium text-[var(--color-text-primary)] underline-offset-2 hover:underline"
                        href={`/admin/users/${member.userId}`}
                      >
                        {member.email}
                      </Link>
                      {member.deleted ? (
                        <span className="ml-2 text-xs text-[var(--color-error)]">{copy.deletedMemberBadge}</span>
                      ) : null}
                    </td>
                    <td className={adminTdClass}>{member.name ?? ""}</td>
                    <td className={adminTdClass}>
                      {member.roles.join(", ")}
                      {member.administers ? (
                        <span className="ml-2 rounded bg-[var(--color-accent-soft)] px-1.5 py-0.5 text-xs font-medium">
                          {copy.administersBadge}
                        </span>
                      ) : null}
                    </td>
                    <td className={adminTdClass}>{isoDate(member.joinedAt)}</td>
                    {editable ? (
                      <td className={adminTdClass}>
                        <MemberRowActions
                          email={member.email}
                          memberRoles={member.roles}
                          userId={member.userId}
                          workspaceId={workspace.id}
                          workspaceName={workspace.name}
                          workspaceRoles={workspace.roles}
                        />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </main>
  );
}
