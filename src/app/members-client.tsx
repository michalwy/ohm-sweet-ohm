"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { DateDisplay } from "@/app/date-display";
import { DeleteConfirmationDialog } from "@/app/dialog-shell";
import { membersCopy } from "@/app/members-copy";
import { usePageRenewal } from "@/app/page-renewal-provider";
import { PAGE_BUILD, PAGE_TOO_OLD } from "@/lib/pageBuild";
import {
  cancelWorkspaceInvitationAction,
  getWorkspaceMembersForSettings,
  inviteMemberAction,
  removeWorkspaceMemberAction,
  setWorkspaceMemberRolesAction,
  type MemberActionResult
} from "@/server/members/memberActions";
import type {
  WorkspaceInvitationView,
  WorkspaceMembersView,
  WorkspaceMemberView
} from "@/server/members/workspaceMembers";

/**
 * Settings → Members (#58): the workspace's members with their roles, an invitation form and the
 * pending invitations. Shown to those who may manage members; the server checks every change again,
 * including that only an administrator gives or takes administration and that the last
 * administrator stays.
 */

type MembersClientProps = {
  workspaceSlug: string;
  currentUserId: string;
  canManage: boolean;
  external: boolean;
  initial: WorkspaceMembersView;
};

function errorText(error: string) {
  return membersCopy.errors[error] ?? membersCopy.failed;
}

const inputClass =
  "min-h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";
const primaryButton =
  "inline-flex min-h-10 items-center justify-center rounded-md border border-[var(--color-action-primary)] bg-[var(--color-action-primary)] px-4 py-2 text-sm font-semibold text-white transition hover:border-[var(--color-action-primary-hover)] hover:bg-[var(--color-action-primary-hover)] disabled:opacity-60";
const smallButton =
  "rounded-md border border-[var(--color-border-strong)] px-2 py-1 text-sm font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)] disabled:opacity-60";
const dangerButton =
  "rounded-md px-2 py-1 text-sm font-medium text-[var(--color-error)] hover:bg-[var(--color-error-soft)] disabled:opacity-60";

function RoleChoices({
  roles,
  selected,
  disabled,
  name,
  onChange
}: {
  roles: WorkspaceMembersView["roles"];
  selected: string[];
  disabled: boolean;
  name: string;
  onChange: (next: string[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      {roles.map((role) => (
        <label key={role.name} className="inline-flex items-center gap-1.5 text-sm text-[var(--color-text-secondary)]">
          <input
            checked={selected.includes(role.name)}
            disabled={disabled}
            name={name}
            type="checkbox"
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? [...selected, role.name]
                  : selected.filter((selectedName) => selectedName !== role.name)
              )
            }
          />
          {role.name}
          {role.administers ? <span className="text-xs text-[var(--color-text-muted)]">({membersCopy.administers})</span> : null}
        </label>
      ))}
    </div>
  );
}

function sameRoles(a: string[], b: string[]) {
  return a.length === b.length && a.every((name) => b.includes(name));
}

function MemberRow({
  member,
  roles,
  isCurrentUser,
  canManage,
  busy,
  onSave,
  onRemove
}: {
  member: WorkspaceMemberView;
  roles: WorkspaceMembersView["roles"];
  isCurrentUser: boolean;
  canManage: boolean;
  busy: boolean;
  onSave: (roles: string[]) => void;
  onRemove: () => void;
}) {
  const [selected, setSelected] = useState(member.roles);
  const changed = !sameRoles(selected, member.roles);

  return (
    <tr className="border-t border-[var(--color-border)] align-top text-[var(--color-text-secondary)]">
      <td className="px-3 py-2">
        <span className="font-medium text-[var(--color-text-primary)]">
          {member.name || member.email}
          {isCurrentUser ? <span className="ml-1 text-xs text-[var(--color-text-muted)]">({membersCopy.you})</span> : null}
        </span>
        {member.name ? <span className="block text-xs text-[var(--color-text-muted)]">{member.email}</span> : null}
      </td>
      <td className="px-3 py-2">
        {canManage ? (
          <RoleChoices
            disabled={busy}
            name={`roles-${member.userId}`}
            roles={roles}
            selected={selected}
            onChange={setSelected}
          />
        ) : (
          member.roles.join(", ")
        )}
      </td>
      <td className="px-3 py-2">
        <DateDisplay value={member.memberSince} />
      </td>
      {canManage ? (
        <td className="whitespace-nowrap px-3 py-2 text-right">
          {changed ? (
            <button className={`${smallButton} mr-2`} disabled={busy || selected.length === 0} type="button" onClick={() => onSave(selected)}>
              {membersCopy.saveRoles}
            </button>
          ) : null}
          <button className={dangerButton} disabled={busy} type="button" onClick={onRemove}>
            {membersCopy.remove}
          </button>
        </td>
      ) : null}
    </tr>
  );
}

export function MembersClient({ workspaceSlug, currentUserId, canManage, external, initial }: MembersClientProps) {
  const [view, setView] = useState(initial);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [inviteRoles, setInviteRoles] = useState<string[]>([]);
  const [created, setCreated] = useState<{ email: string; url: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<WorkspaceMemberView | null>(null);
  const [cancelTarget, setCancelTarget] = useState<WorkspaceInvitationView | null>(null);
  const renewal = usePageRenewal();

  async function refresh() {
    const result = await getWorkspaceMembersForSettings({ workspaceSlug });

    if (result.ok) {
      setView(result.data);
      // Rows start again from what the server holds.
      setVersion((current) => current + 1);
    }
  }

  async function handle<T>(result: MemberActionResult<T>, after?: (data: T) => void) {
    if (!result.ok && result.error === PAGE_TOO_OLD) {
      renewal.saveRefusedAsTooOld();
      return;
    }

    if (!result.ok) {
      setError(errorText(result.error));
      return;
    }

    setError(null);
    after?.(result.data);
    await refresh();
  }

  const inviteMutation = useMutation({
    mutationFn: () => inviteMemberAction({ workspaceSlug, email, roles: inviteRoles, pageBuild: PAGE_BUILD }),
    onSuccess: (result) =>
      handle(result, (data) => {
        setCreated(data);
        setCopied(false);
        setEmail("");
        setInviteRoles([]);
      })
  });
  const rolesMutation = useMutation({
    mutationFn: (input: { userId: string; roles: string[] }) => setWorkspaceMemberRolesAction({ workspaceSlug, ...input }),
    onSuccess: (result) => handle(result)
  });
  const removeMutation = useMutation({
    mutationFn: (userId: string) => removeWorkspaceMemberAction({ workspaceSlug, userId }),
    onSuccess: (result) => {
      setRemoveTarget(null);
      return handle(result);
    }
  });
  const cancelMutation = useMutation({
    mutationFn: (invitationId: string) => cancelWorkspaceInvitationAction({ workspaceSlug, invitationId }),
    onSuccess: (result) => {
      setCancelTarget(null);
      return handle(result);
    }
  });
  const busy = inviteMutation.isPending || rolesMutation.isPending || removeMutation.isPending || cancelMutation.isPending;

  return (
    <div className="space-y-8">
      {!canManage ? <p className="text-sm text-[var(--color-text-muted)]">{membersCopy.readOnly}</p> : null}

      {error ? (
        <p className="rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-4 py-3 text-sm text-[var(--color-error)]">
          {error}
        </p>
      ) : null}

      {canManage ? (
        <section aria-labelledby="invite-heading" className="space-y-3 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 py-4">
          <h2 id="invite-heading" className="text-sm font-semibold text-[var(--color-text-primary)]">
            {membersCopy.inviteTitle}
          </h2>
          <p className="text-sm text-[var(--color-text-muted)]">{external ? membersCopy.inviteExternal : membersCopy.inviteLocal}</p>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              inviteMutation.mutate();
            }}
          >
            <label className="grid max-w-md gap-1 text-sm font-medium text-[var(--color-text-secondary)]">
              {membersCopy.email}
              <input
                className={inputClass}
                disabled={busy}
                name="email"
                placeholder={membersCopy.emailPlaceholder}
                required
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <fieldset className="grid gap-1">
              <legend className="mb-1 text-sm font-medium text-[var(--color-text-secondary)]">{membersCopy.roles}</legend>
              <RoleChoices disabled={busy} name="invite-roles" roles={view.roles} selected={inviteRoles} onChange={setInviteRoles} />
            </fieldset>
            <div>
              <button className={primaryButton} disabled={busy || !email.trim() || inviteRoles.length === 0} type="submit">
                {inviteMutation.isPending ? membersCopy.inviting : membersCopy.invite}
              </button>
            </div>
          </form>
          {created ? (
            <div className="space-y-2 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-3 py-3">
              <p className="text-sm font-medium text-[var(--color-text-primary)]">{membersCopy.invited(created.email)}</p>
              {created.url ? (
                <>
                  <p className="text-xs text-[var(--color-text-muted)]">{membersCopy.linkLabel}</p>
                  <div className="flex items-center gap-2" data-shown-once>
                    <input aria-label={membersCopy.linkLabel} className={`${inputClass} flex-1 font-mono text-xs`} readOnly value={created.url} />
                    <button
                      className={smallButton}
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(created.url ?? "").then(() => setCopied(true));
                      }}
                    >
                      {copied ? membersCopy.copied : membersCopy.copyLink}
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      <section aria-labelledby="members-heading" className="space-y-3">
        <h2 id="members-heading" className="text-sm font-semibold text-[var(--color-text-primary)]">
          {membersCopy.membersTitle}
        </h2>
        <div className="overflow-hidden rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)]">
          <table className="w-full border-collapse text-sm">
            <thead className="bg-[var(--color-bg-subtle)] text-left text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
              <tr>
                <th className="px-3 py-2">{membersCopy.nameColumn}</th>
                <th className="px-3 py-2">{membersCopy.rolesColumn}</th>
                <th className="px-3 py-2">{membersCopy.sinceColumn}</th>
                {canManage ? (
                  <th className="px-3 py-2">
                    <span className="sr-only">{membersCopy.remove}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {view.members.map((member) => (
                <MemberRow
                  key={`${member.userId}:${version}`}
                  busy={busy}
                  canManage={canManage}
                  isCurrentUser={member.userId === currentUserId}
                  member={member}
                  roles={view.roles}
                  onRemove={() => setRemoveTarget(member)}
                  onSave={(roles) => rolesMutation.mutate({ userId: member.userId, roles })}
                />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="invitations-heading" className="space-y-3">
        <h2 id="invitations-heading" className="text-sm font-semibold text-[var(--color-text-primary)]">
          {membersCopy.invitationsTitle}
        </h2>
        {view.invitations.length === 0 ? (
          <p className="text-sm text-[var(--color-text-muted)]">{membersCopy.noInvitations}</p>
        ) : (
          <div className="overflow-hidden rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)]">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-[var(--color-bg-subtle)] text-left text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
                <tr>
                  <th className="px-3 py-2">{membersCopy.email}</th>
                  <th className="px-3 py-2">{membersCopy.rolesColumn}</th>
                  <th className="px-3 py-2">{membersCopy.invitedByColumn}</th>
                  <th className="px-3 py-2">{membersCopy.expiresColumn}</th>
                  {canManage ? (
                    <th className="px-3 py-2">
                      <span className="sr-only">{membersCopy.cancelInvitation}</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {view.invitations.map((invitation) => (
                  <tr key={invitation.id} className="border-t border-[var(--color-border)] text-[var(--color-text-secondary)]">
                    <td className="px-3 py-2 font-medium text-[var(--color-text-primary)]">{invitation.email}</td>
                    <td className="px-3 py-2">{invitation.roles.join(", ")}</td>
                    <td className="px-3 py-2">{invitation.invitedByOperator ? membersCopy.invitedByOperator : (invitation.invitedBy ?? "")}</td>
                    <td className="px-3 py-2">
                      <DateDisplay value={invitation.expiresAt} />
                    </td>
                    {canManage ? (
                      <td className="px-3 py-2 text-right">
                        <button className={dangerButton} disabled={busy} type="button" onClick={() => setCancelTarget(invitation)}>
                          {membersCopy.cancelInvitation}
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <DeleteConfirmationDialog
        body={membersCopy.removeBody}
        cancelLabel={membersCopy.keep}
        closeLabel={membersCopy.close}
        confirmLabel={membersCopy.remove}
        deleteLabel={membersCopy.removeTitle}
        isPending={removeMutation.isPending}
        itemName={removeTarget ? removeTarget.name || removeTarget.email : ""}
        open={removeTarget !== null}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={() => {
          if (removeTarget) removeMutation.mutate(removeTarget.userId);
        }}
      />
      <DeleteConfirmationDialog
        body={membersCopy.cancelBody}
        cancelLabel={membersCopy.keep}
        closeLabel={membersCopy.close}
        confirmLabel={membersCopy.cancelInvitation}
        deleteLabel={membersCopy.cancelTitle}
        isPending={cancelMutation.isPending}
        itemName={cancelTarget ? cancelTarget.email : ""}
        open={cancelTarget !== null}
        onCancel={() => setCancelTarget(null)}
        onConfirm={() => {
          if (cancelTarget) cancelMutation.mutate(cancelTarget.id);
        }}
      />
    </div>
  );
}
