import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { adminCopy as copy } from "@/app/admin/admin-copy";
import {
  AdminHeader,
  adminCardClass,
  adminFilterClass,
  adminNumericClass,
  adminPageClass,
  adminTableClass,
  adminTdClass,
  adminThClass
} from "@/app/admin/admin-header";
import { InvitationsPanel } from "@/app/admin/invitations-panel";
import { RegistrationToggle } from "@/app/admin/registration-toggle";
import { formatBytes } from "@/lib/formatBytes";
import { ACCOUNT_FILTERS } from "@/server/admin/accountDeletionPolicy";
import { getStorageUsage } from "@/server/admin/adminStorage";
import { listAdminUsers } from "@/server/admin/adminUsers";
import { countAdminWorkspaces } from "@/server/admin/adminWorkspaces";
import { countNewFeedbackReports } from "@/server/feedback/feedbackReports";
import { getSessionInstanceAdmin } from "@/server/admin/instanceAdmin";
import { getCurrentSession } from "@/server/auth/currentContext";
import { getRegistrationState } from "@/server/auth/registration";
import { listUsableSignUpInvitations } from "@/server/auth/signUpInvitations";
import { isFeedbackEnabled } from "@/server/feedback/feedbackSetting";

export const dynamic = "force-dynamic";

function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

/** The instance admin panel (#324): accounts, workspaces (#437), storage, registration and invitations (#439), feedback (#325) and the stock integrity report (#422). Administrators only. */
export default async function AdminPage({ searchParams }: { searchParams?: Promise<{ users?: string }> }) {
  if (!(await getCurrentSession())) {
    redirect("/sign-in");
  }

  if (!(await getSessionInstanceAdmin())) {
    notFound();
  }

  const requested = (await searchParams)?.users;
  const userFilter = ACCOUNT_FILTERS.find((value) => value === requested) ?? "active";
  const feedbackEnabled = isFeedbackEnabled();
  const [users, storage, registration, newFeedback, workspaces, invitations] = await Promise.all([
    listAdminUsers(userFilter),
    getStorageUsage(),
    getRegistrationState(),
    feedbackEnabled ? countNewFeedbackReports() : 0,
    countAdminWorkspaces(),
    listUsableSignUpInvitations()
  ]);
  const userBytes = new Map(storage.users.map((user) => [user.id, user.bytes]));

  return (
    <main className="min-h-screen bg-[var(--color-bg-page)] text-[var(--color-text-primary)]">
      <div className={adminPageClass}>
        <AdminHeader backHref="/workspaces" backLabel={copy.backToWorkspaces} />

        <div className="py-6">
          <h1 className="text-2xl font-semibold tracking-normal">{copy.title}</h1>
          <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">{copy.intro}</p>
        </div>

        <div className="grid grid-cols-2 gap-6">
          <section aria-labelledby="admin-registration-heading" className={adminCardClass}>
            <h2 id="admin-registration-heading" className="text-lg font-semibold">
              {copy.registrationTitle}
            </h2>
            <p className="mt-2 text-sm font-medium">
              {registration.open ? copy.registrationOpen : copy.registrationClosed}
            </p>
            <p className="mt-1 mb-4 text-xs text-[var(--color-text-muted)]">
              {registration.source === "runtime" && registration.updatedAt
                ? copy.registrationSourceRuntime(isoDate(registration.updatedAt))
                : copy.registrationSourceConfig(registration.configDefault)}
            </p>
            <RegistrationToggle open={registration.open} />
          </section>

          <section aria-labelledby="admin-storage-heading" className={adminCardClass}>
            <h2 id="admin-storage-heading" className="text-lg font-semibold">
              {copy.storageTitle}
            </h2>
            <p className="mt-2 text-sm">
              {copy.databaseSize}:{" "}
              <span className="font-semibold tabular-nums">{formatBytes(storage.databaseBytes)}</span>
            </p>
            <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">{copy.storageNote}</p>
          </section>
        </div>

        <section aria-labelledby="admin-invitations-heading" className={`${adminCardClass} mt-6`}>
          <h2 id="admin-invitations-heading" className="text-lg font-semibold">
            {copy.invitationsTitle}
          </h2>
          <p className="mt-1 mb-4 text-sm text-[var(--color-text-secondary)]">{copy.invitationsIntro}</p>
          <InvitationsPanel
            invitations={invitations.map((invitation) => ({
              id: invitation.id,
              note: invitation.note,
              createdByEmail: invitation.createdByEmail,
              createdAt: invitation.createdAt.toISOString(),
              expiresAt: invitation.expiresAt.toISOString()
            }))}
          />
        </section>

        <section
          aria-labelledby="admin-workspaces-heading"
          className={`${adminCardClass} mt-6 flex items-center justify-between gap-4`}
        >
          <div>
            <h2 id="admin-workspaces-heading" className="text-lg font-semibold">
              {copy.workspacesTitle}
            </h2>
            <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
              {copy.workspacesSummary(workspaces.active, workspaces.archived)}
            </p>
          </div>
          <Link
            className="inline-flex min-h-9 shrink-0 items-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
            href="/admin/workspaces"
          >
            {copy.openWorkspaces}
          </Link>
        </section>

        {/* Off (#546), feedback administration is hidden; stored reports are kept. */}
        {feedbackEnabled ? (
          <section
            aria-labelledby="admin-feedback-heading"
            className={`${adminCardClass} mt-6 flex items-center justify-between gap-4`}
          >
            <div>
              <h2 id="admin-feedback-heading" className="text-lg font-semibold">
                {copy.feedbackTitle}
              </h2>
              <p className="mt-1 text-sm text-[var(--color-text-secondary)]">{copy.feedbackSummary(newFeedback)}</p>
            </div>
            <Link
              className="inline-flex min-h-9 items-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
              href={newFeedback > 0 ? "/admin/feedback?attention=1" : "/admin/feedback"}
            >
              {copy.openFeedback}
            </Link>
          </section>
        ) : null}

        <section
          aria-labelledby="admin-integrity-heading"
          className={`${adminCardClass} mt-6 flex items-center justify-between gap-4`}
        >
          <div>
            <h2 id="admin-integrity-heading" className="text-lg font-semibold">
              {copy.integrityTitle}
            </h2>
            <p className="mt-1 text-sm text-[var(--color-text-secondary)]">{copy.integritySummary}</p>
          </div>
          <Link
            className="inline-flex min-h-9 shrink-0 items-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
            href="/admin/stock-integrity"
          >
            {copy.openIntegrity}
          </Link>
        </section>

        <section aria-labelledby="admin-users-heading" className={`${adminCardClass} mt-6`}>
          <h2 id="admin-users-heading" className="mb-3 text-lg font-semibold">
            {copy.usersTitle}
          </h2>
          <nav aria-label={copy.columnState} className="mb-3 flex items-center gap-1">
            {ACCOUNT_FILTERS.map((value) => (
              <Link
                key={value}
                aria-current={userFilter === value ? "page" : undefined}
                className={adminFilterClass(userFilter === value)}
                href={`/admin?users=${value}`}
              >
                {copy.userFilter[value]}
              </Link>
            ))}
          </nav>
          {users.length === 0 ? (
            <p className="text-sm text-[var(--color-text-muted)]">{copy.noUsersListed}</p>
          ) : (
          <table className={adminTableClass}>
            <thead>
              <tr>
                <th className={adminThClass}>{copy.columnEmail}</th>
                <th className={adminThClass}>{copy.columnName}</th>
                <th className={adminThClass}>{copy.columnCreated}</th>
                <th className={adminThClass}>{copy.columnState}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnWorkspaces}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnOwned}</th>
                <th className={`${adminThClass} ${adminNumericClass}`}>{copy.columnStorage}</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id}>
                  <td className={adminTdClass}>
                    <Link
                      className="font-medium text-[var(--color-text-primary)] underline-offset-2 hover:underline"
                      href={`/admin/users/${user.id}`}
                    >
                      {user.email}
                    </Link>
                    {user.instanceAdmin ? (
                      <span className="ml-2 rounded bg-[var(--color-accent-soft)] px-1.5 py-0.5 text-xs font-medium">
                        {copy.adminBadge}
                      </span>
                    ) : null}
                  </td>
                  <td className={adminTdClass}>{user.name ?? ""}</td>
                  <td className={adminTdClass}>{isoDate(user.createdAt)}</td>
                  <td className={adminTdClass}>
                    {copy.userState[user.state]}
                    {user.state === "deleted" && user.purgeAt ? ` · ${isoDate(user.purgeAt)}` : ""}
                  </td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>{user.workspaces.length}</td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>
                    {user.workspaces.filter((workspace) => workspace.owner).length}
                  </td>
                  <td className={`${adminTdClass} ${adminNumericClass}`}>
                    {formatBytes(userBytes.get(user.id) ?? 0)}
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
