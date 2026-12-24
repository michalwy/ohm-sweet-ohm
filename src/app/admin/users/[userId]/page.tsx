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
import { AdminUserActions } from "@/app/admin/user-actions";
import { AttachWorkspaceToUser, MemberRowActions } from "@/app/admin/workspace-controls";
import { formatBytes } from "@/lib/formatBytes";
import { ACCOUNT_RESTORE_DAYS } from "@/server/admin/accountDeletionPolicy";
import { getStorageUsage } from "@/server/admin/adminStorage";
import { getAdminUser } from "@/server/admin/adminUsers";
import { listAttachableWorkspaces } from "@/server/admin/adminWorkspaces";
import { getSessionInstanceAdmin } from "@/server/admin/instanceAdminSession";
import { getCurrentSession } from "@/server/auth/currentContext";

export const dynamic = "force-dynamic";

/**
 * One account in the instance admin panel (#324): its workspaces, its state and the deletions
 * (soft and restorable, permanent, its data; #513), and
 * attaching it to a workspace or detaching it from one (#438).
 */
export default async function AdminUserPage({ params }: { params: Promise<{ userId: string }> }) {
  if (!(await getCurrentSession())) {
    redirect("/sign-in");
  }

  const admin = await getSessionInstanceAdmin();

  if (!admin) {
    notFound();
  }

  const { userId } = await params;
  const user = await getAdminUser(userId).catch(() => null);

  if (!user) {
    notFound();
  }

  const [storage, attachable] = await Promise.all([getStorageUsage(), listAttachableWorkspaces(user.id)]);
  const workspaceBytes = new Map(storage.workspaces.map((workspace) => [workspace.id, workspace.bytes]));

  return (
    <main className="min-h-screen bg-[var(--color-bg-page)] text-[var(--color-text-primary)]">
      <div className={adminPageClass}>
        <AdminHeader backHref="/admin" backLabel={copy.backToAdmin} />

        <div className="flex items-end justify-between gap-4 py-6">
          <div>
            <h1 className="text-2xl font-semibold tracking-normal">
              {copy.userTitle(user.email)}
              {user.instanceAdmin ? (
                <span className="ml-3 rounded bg-[var(--color-accent-soft)] px-2 py-0.5 align-middle text-sm font-medium">
                  {copy.adminBadge}
                </span>
              ) : null}
            </h1>
            <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">
              {user.name ? `${user.name} · ` : ""}
              {copy.columnCreated} {user.createdAt.toISOString().slice(0, 10)}
            </p>
            <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{copy.userIntro}</p>
            {user.state !== "active" ? (
              <p className="mt-2 rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
                {user.state === "purging" || !user.purgeAt
                  ? copy.userPurgingNote
                  : copy.userDeletedNote(user.purgeAt.toISOString().slice(0, 10))}
              </p>
            ) : null}
          </div>
          {user.instanceAdmin || user.id === admin.id ? (
            <p className="text-sm text-[var(--color-text-muted)]">{copy.cannotDeleteAdmin}</p>
          ) : (
            <AdminUserActions
              email={user.email}
              restoreDays={ACCOUNT_RESTORE_DAYS}
              solelyOwnedCount={user.workspaces.filter((workspace) => workspace.solelyOwned).length}
              state={user.state}
              userId={user.id}
            />
          )}
        </div>

        <section aria-labelledby="admin-user-workspaces-heading" className={adminCardClass}>
          <div className="mb-3 flex items-center justify-between gap-4">
            <h2 id="admin-user-workspaces-heading" className="text-lg font-semibold">
              {copy.workspacesTitle}
            </h2>
            {user.state === "active" ? <AttachWorkspaceToUser userId={user.id} workspaces={attachable} /> : null}
          </div>
          {user.workspaces.length === 0 ? (
            <p className="text-sm text-[var(--color-text-muted)]">{copy.noWorkspaces}</p>
          ) : (
            <table className={adminTableClass}>
              <thead>
                <tr>
                  <th className={adminThClass}>{copy.columnWorkspace}</th>
                  <th className={adminThClass}>{copy.columnUserRoles}</th>
                  <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnMembers}</th>
                  <th className={adminThClass}>{copy.columnSolelyOwned}</th>
                  <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnStorage}</th>
                  <th className={`${adminThClass} ${adminNumericClass}`} />
                </tr>
              </thead>
              <tbody>
                {user.workspaces.map((workspace) => (
                  <tr key={workspace.id}>
                    <td className={adminTdClass}>
                      <Link
                        className="font-medium text-[var(--color-text-primary)] underline-offset-2 hover:underline"
                        href={`/admin/workspaces/${workspace.id}`}
                      >
                        {workspace.name}
                      </Link>
                      <span className="ml-2 font-mono text-xs text-[var(--color-text-muted)]">/w/{workspace.slug}</span>
                      {workspace.archived ? (
                        <span className="ml-2 text-xs text-[var(--color-text-muted)]">{copy.archivedBadge}</span>
                      ) : null}
                    </td>
                    <td className={adminTdClass}>{workspace.roles.join(", ")}</td>
                    <td className={`${adminTdClass} ${adminNumericClass}`}>{workspace.memberCount}</td>
                    <td className={adminTdClass}>{workspace.solelyOwned ? copy.yes : copy.no}</td>
                    <td className={`${adminTdClass} ${adminNumericClass}`}>
                      {formatBytes(workspaceBytes.get(workspace.id) ?? 0)}
                    </td>
                    <td className={adminTdClass}>
                      {workspace.archived ? null : (
                        <MemberRowActions
                          email={user.email}
                          memberRoles={workspace.roles}
                          showRoles={false}
                          userId={user.id}
                          workspaceId={workspace.id}
                          workspaceName={workspace.name}
                          workspaceRoles={workspace.roles}
                        />
                      )}
                    </td>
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
