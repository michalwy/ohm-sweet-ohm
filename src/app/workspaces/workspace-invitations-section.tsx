import { acceptWorkspaceInvitation, declineWorkspaceInvitation } from "@/server/members/memberActions";
import type { InvitationForInvitee } from "@/server/members/workspaceInvitations";

/**
 * The invitations addressed to the signed-in account's email (#58), on the workspace picker: each
 * one can be accepted (the person joins with the roles it names) or declined (it cannot be used
 * afterwards).
 */

export const invitationCopy = {
  title: "Invitations",
  intro: "You were invited to join these workspaces.",
  invitedBy: (name: string) => `Invited by ${name}`,
  invitedByOperator: "Invited by the operator",
  expires: (date: string) => `Expires ${date}`,
  accept: "Join",
  decline: "Decline",
  declined: "The invitation was declined.",
  errors: {
    "invitation-not-found": "This invitation can no longer be used: it was used, cancelled or has expired.",
    "already-member": "You are already a member of that workspace.",
    "member-requires-role": "This invitation no longer gives any role. Ask whoever invited you for a new one."
  } as Record<string, string>,
  failed: "The invitation could not be answered. Try again."
};

export function WorkspaceInvitationsSection({
  invitations,
  error,
  notice
}: {
  invitations: InvitationForInvitee[];
  error: string | undefined;
  notice: string | undefined;
}) {
  return (
    <>
      {error ? (
        <p className="mb-4 rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
          {invitationCopy.errors[error] ?? invitationCopy.failed}
        </p>
      ) : null}
      {notice === "invitation-declined" ? (
        <p className="mb-4 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-3 py-2 text-sm text-[var(--color-text-secondary)]">
          {invitationCopy.declined}
        </p>
      ) : null}
      {invitations.length > 0 ? (
        <section aria-labelledby="invitations-heading" className="mb-6">
          <h2 id="invitations-heading" className="text-base font-semibold text-[var(--color-text-primary)]">
            {invitationCopy.title}
          </h2>
          <p className="mb-3 mt-1 text-sm text-[var(--color-text-muted)]">{invitationCopy.intro}</p>
          <div className="overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-sm">
            <ul className="divide-y divide-[var(--color-border)]">
              {invitations.map((invitation) => (
                <li className="flex items-center justify-between gap-3 px-4 py-4" key={invitation.id}>
                  <div className="min-w-0">
                    <p className="truncate text-base font-semibold text-[var(--color-text-primary)]">
                      {invitation.workspaceName}
                    </p>
                    <p className="mt-1 truncate text-xs text-[var(--color-text-muted)]">
                      {[
                        invitation.invitedByOperator
                          ? invitationCopy.invitedByOperator
                          : invitation.invitedBy
                            ? invitationCopy.invitedBy(invitation.invitedBy)
                            : null,
                        invitationCopy.expires(invitation.expiresAt.toISOString().slice(0, 10))
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <form action={declineWorkspaceInvitation}>
                      <input name="invitationId" type="hidden" value={invitation.id} />
                      <button
                        className="inline-flex min-h-9 items-center justify-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2"
                        type="submit"
                      >
                        {invitationCopy.decline}
                      </button>
                    </form>
                    <form action={acceptWorkspaceInvitation}>
                      <input name="invitationId" type="hidden" value={invitation.id} />
                      <button
                        className="inline-flex min-h-9 items-center justify-center rounded-md border border-[var(--color-action-primary)] bg-[var(--color-action-primary)] px-3 py-1.5 text-sm font-semibold text-white transition hover:border-[var(--color-action-primary-hover)] hover:bg-[var(--color-action-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-action-focus)] focus:ring-offset-2"
                        type="submit"
                      >
                        {invitationCopy.accept}
                      </button>
                    </form>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}
    </>
  );
}
