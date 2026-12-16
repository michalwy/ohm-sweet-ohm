import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { adminCopy as copy } from "@/app/admin/admin-copy";
import {
  AdminHeader,
  adminCardClass,
  adminFilterClass,
  adminNumericClass,
  adminTableClass,
  adminTdClass,
  adminThClass
} from "@/app/admin/admin-header";
import { WorkspaceStateLabel } from "@/app/admin/workspace-state-label";
import { formatBytes } from "@/lib/formatBytes";
import { listAdminWorkspaces, type AdminWorkspaceFilter } from "@/server/admin/adminWorkspaces";
import { getSessionInstanceAdmin } from "@/server/admin/instanceAdmin";
import { getCurrentSession } from "@/server/auth/currentContext";

export const dynamic = "force-dynamic";

const FILTERS: readonly AdminWorkspaceFilter[] = ["active", "archived", "all"];

/** Every workspace in the instance admin panel (#437), oldest first. Administrators only. */
export default async function AdminWorkspacesPage({
  searchParams
}: {
  searchParams?: Promise<{ state?: string }>;
}) {
  if (!(await getCurrentSession())) {
    redirect("/sign-in");
  }

  if (!(await getSessionInstanceAdmin())) {
    notFound();
  }

  const requested = (await searchParams)?.state;
  const filter = FILTERS.find((value) => value === requested) ?? "active";
  const workspaces = await listAdminWorkspaces(filter);

  return (
    <main className="min-h-screen bg-[var(--color-bg-page)] text-[var(--color-text-primary)]">
      <div className="mx-auto flex min-h-screen w-full max-w-6xl flex-col px-6 py-6">
        <AdminHeader backHref="/admin" backLabel={copy.backToAdmin} />

        <div className="py-6">
          <h1 className="text-2xl font-semibold tracking-normal">{copy.workspacesTitle}</h1>
          <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">{copy.workspacesIntro}</p>
        </div>

        <section aria-labelledby="admin-workspaces-list-heading" className={adminCardClass}>
          <h2 id="admin-workspaces-list-heading" className="sr-only">
            {copy.workspacesTitle}
          </h2>
          <nav aria-label={copy.columnState} className="mb-3 flex items-center gap-1">
            {FILTERS.map((value) => (
              <Link
                key={value}
                aria-current={filter === value ? "page" : undefined}
                className={adminFilterClass(filter === value)}
                href={`/admin/workspaces?state=${value}`}
              >
                {copy.workspaceFilter[value]}
              </Link>
            ))}
          </nav>
          {workspaces.length === 0 ? (
            <p className="text-sm text-[var(--color-text-muted)]">{copy.noWorkspacesListed}</p>
          ) : (
            <table className={adminTableClass}>
              <thead>
                <tr>
                  <th className={adminThClass}>{copy.columnWorkspace}</th>
                  <th className={adminThClass}>{copy.columnCreated}</th>
                  <th className={adminThClass}>{copy.columnState}</th>
                  <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnMembers}</th>
                  <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnStorage}</th>
                </tr>
              </thead>
              <tbody>
                {workspaces.map((workspace) => (
                  <tr key={workspace.id}>
                    <td className={adminTdClass}>
                      <Link
                        className="font-medium text-[var(--color-text-primary)] underline-offset-2 hover:underline"
                        href={`/admin/workspaces/${workspace.id}`}
                      >
                        {workspace.name}
                      </Link>
                      <span className="ml-2 font-mono text-xs text-[var(--color-text-muted)]">/w/{workspace.slug}</span>
                    </td>
                    <td className={adminTdClass}>{workspace.createdAt.toISOString().slice(0, 10)}</td>
                    <td className={adminTdClass}>
                      <WorkspaceStateLabel workspace={workspace} />
                    </td>
                    <td className={`${adminTdClass} ${adminNumericClass}`}>{workspace.memberCount}</td>
                    <td className={`${adminTdClass} ${adminNumericClass}`}>{formatBytes(workspace.bytes)}</td>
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
