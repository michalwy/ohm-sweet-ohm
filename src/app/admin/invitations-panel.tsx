"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { adminCopy as copy } from "@/app/admin/admin-copy";
import { adminTableClass, adminTdClass, adminThClass } from "@/app/admin/admin-table-classes";
import { usePageRenewal } from "@/app/page-renewal-provider";
import { PAGE_BUILD, PAGE_TOO_OLD } from "@/lib/pageBuild";
import { createSignUpInvitationAction, revokeInvitationAction } from "@/server/admin/adminActions";

const buttonClass =
  "inline-flex min-h-9 w-fit items-center justify-center rounded-md border border-[var(--color-action-primary)] bg-[var(--color-action-primary)] px-3 py-1.5 text-sm font-semibold text-white transition hover:border-[var(--color-action-primary-hover)] hover:bg-[var(--color-action-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-action-focus)] focus:ring-offset-2 disabled:opacity-60";
const secondaryButtonClass =
  "inline-flex min-h-9 items-center justify-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2 disabled:opacity-60";
const smallDestructiveButtonClass =
  "inline-flex min-h-7 items-center justify-center rounded-md border border-[var(--color-error-border)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-error)] transition hover:bg-[var(--color-error-soft)] focus:outline-none focus:ring-2 focus:ring-[var(--color-error-border)] focus:ring-offset-2 disabled:opacity-60";
const inputClass =
  "min-h-9 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";

export type InvitationRow = {
  id: string;
  note: string | null;
  createdAt: string;
  expiresAt: string;
  createdByEmail: string | null;
};

/** Sign-up invitations (#439): create one (its link shown once), list the usable ones, revoke. */
export function InvitationsPanel({ invitations }: { invitations: InvitationRow[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const renewal = usePageRenewal();
  const [note, setNote] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function create() {
    setError(null);
    setCopied(false);
    startTransition(async () => {
      try {
        const result = await createSignUpInvitationAction({ note, pageBuild: PAGE_BUILD });

        if (!result.ok && result.error === PAGE_TOO_OLD) {
          renewal.saveRefusedAsTooOld();
          return;
        }

        if (!result.ok) {
          setError(copy.errors[result.error] ?? copy.errors.unavailable);
          return;
        }

        setLink(result.data.url);
        setNote("");
        router.refresh();
      } catch (error) {
        setError(copy.errors.unavailable);
        renewal.saveFailed(error, true);
      }
    });
  }

  function revoke(id: string) {
    setError(null);
    startTransition(async () => {
      try {
        if (await renewal.holdsBackSave()) return;

        const result = await revokeInvitationAction(id);

        if (!result.ok) {
          setError(copy.errors[result.error] ?? copy.errors.unavailable);
          return;
        }

        router.refresh();
      } catch (error) {
        setError(copy.errors.unavailable);
        renewal.saveFailed(error, true);
      }
    });
  }

  async function copyLink() {
    if (link) {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    }
  }

  return (
    <div className="grid gap-4">
      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <label className="grid flex-1 gap-1.5 text-sm font-medium text-[var(--color-text-secondary)]">
          {copy.invitationNote}
          <input
            autoComplete="off"
            className={inputClass}
            disabled={pending}
            maxLength={200}
            placeholder={copy.invitationNotePlaceholder}
            type="text"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <button className={buttonClass} disabled={pending} type="submit">
          {copy.newInvitation}
        </button>
      </form>

      {link ? (
        <div className="grid gap-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] p-3" data-shown-once>
          <p className="text-sm font-medium">{copy.invitationLinkOnce}</p>
          <div className="flex items-center gap-2">
            <input className={`${inputClass} font-mono text-xs`} readOnly type="text" value={link} />
            <button className={secondaryButtonClass} type="button" onClick={copyLink}>
              {copied ? copy.copied : copy.copy}
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
          {error}
        </p>
      ) : null}

      {invitations.length === 0 ? (
        <p className="text-sm text-[var(--color-text-muted)]">{copy.noInvitations}</p>
      ) : (
        <table className={adminTableClass}>
          <thead>
            <tr>
              <th className={adminThClass}>{copy.invitationNote}</th>
              <th className={adminThClass}>{copy.invitationCreatedBy}</th>
              <th className={adminThClass}>{copy.columnCreated}</th>
              <th className={adminThClass}>{copy.invitationExpires}</th>
              <th className={adminThClass} />
            </tr>
          </thead>
          <tbody>
            {invitations.map((invitation) => (
              <tr key={invitation.id}>
                <td className={adminTdClass}>{invitation.note ?? ""}</td>
                <td className={adminTdClass}>{invitation.createdByEmail ?? ""}</td>
                <td className={adminTdClass}>{invitation.createdAt.slice(0, 10)}</td>
                <td className={adminTdClass}>{invitation.expiresAt.slice(0, 10)}</td>
                <td className={`${adminTdClass} text-right`}>
                  <button
                    className={smallDestructiveButtonClass}
                    disabled={pending}
                    type="button"
                    onClick={() => revoke(invitation.id)}
                  >
                    {copy.revoke}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
