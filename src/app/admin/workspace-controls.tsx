"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "@tanstack/react-query";

import { adminCopy as copy } from "@/app/admin/admin-copy";
import { DialogActions, DialogBody, DialogShell, closeDialog, openDialog } from "@/app/dialog-shell";
import type { AdminActionResult } from "@/server/admin/adminActionCore";
import {
  archiveWorkspaceAction,
  attachUserAction,
  deleteWorkspaceAction,
  detachUserAction,
  restoreWorkspaceAction,
  setMemberRolesAction
} from "@/server/admin/adminActions";

/**
 * The admin panel's workspace controls (#437) and membership controls (#438): each is a button
 * that opens a dialog, runs one admin server action and refreshes the page.
 */

const buttonClass =
  "inline-flex min-h-9 items-center justify-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2";
const smallButtonClass =
  "inline-flex min-h-7 items-center justify-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2";
const destructiveButtonClass =
  "inline-flex min-h-9 items-center justify-center rounded-md border border-[var(--color-error-border)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--color-error)] transition hover:bg-[var(--color-error-soft)] focus:outline-none focus:ring-2 focus:ring-[var(--color-error-border)] focus:ring-offset-2";
const smallDestructiveButtonClass =
  "inline-flex min-h-7 items-center justify-center rounded-md border border-[var(--color-error-border)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--color-error)] transition hover:bg-[var(--color-error-soft)] focus:outline-none focus:ring-2 focus:ring-[var(--color-error-border)] focus:ring-offset-2";
const inputClass =
  "min-h-9 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";
const labelClass = "text-sm font-medium text-[var(--color-text-secondary)]";

/** A button and its dialog; the dialog runs `run` and closes on success. */
function ActionDialog({
  triggerLabel,
  triggerClassName,
  title,
  body,
  actionLabel,
  destructive = false,
  confirmText,
  confirmInstruction,
  confirmPlaceholder,
  canSubmit = true,
  onOpen,
  run,
  successHref,
  children
}: {
  triggerLabel: string;
  triggerClassName: string;
  title: string;
  body: string;
  actionLabel: string;
  destructive?: boolean;
  /** When set, the action waits until this text is typed. */
  confirmText?: string;
  confirmInstruction?: string;
  confirmPlaceholder?: string;
  canSubmit?: boolean;
  onOpen?: () => void;
  run: () => Promise<AdminActionResult<unknown>>;
  successHref?: string;
  children?: ReactNode;
}) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const idSuffix = useId();
  const [confirmInput, setConfirmInput] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: run,
    onSuccess: (result) => {
      if (!result.ok) {
        setErrorMsg(copy.errors[result.error] ?? copy.errors.unavailable);
        return;
      }

      closeDialog(dialogRef.current);

      if (successHref) {
        router.push(successHref);
      }

      router.refresh();
    },
    onError: () => setErrorMsg(copy.errors.unavailable)
  });

  const titleId = `admin-action-dialog-${idSuffix}-title`;
  const confirmId = `admin-action-dialog-${idSuffix}-confirm`;
  const confirmed = confirmText === undefined || confirmInput.trim() === confirmText;
  const enabled = canSubmit && confirmed && !mutation.isPending;

  function open() {
    setConfirmInput("");
    setErrorMsg(null);
    onOpen?.();
    openDialog(dialogRef.current);
  }

  function close() {
    if (!mutation.isPending) {
      closeDialog(dialogRef.current);
    }
  }

  return (
    <>
      <button className={triggerClassName} type="button" onClick={open}>
        {triggerLabel}
      </button>
      <DialogShell
        ref={dialogRef}
        closeLabel={copy.close}
        title={title}
        titleId={titleId}
        widthClassName="w-[min(34rem,calc(100vw-3rem))]"
        onCloseClick={close}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (enabled) mutation.mutate();
          }}
        >
          <DialogBody>
            <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{body}</p>
            {children ? <div className="mt-4 grid gap-3">{children}</div> : null}
            {confirmText !== undefined ? (
              <div className="mt-4 grid gap-1.5">
                <label className={labelClass} htmlFor={confirmId}>
                  {confirmInstruction}
                </label>
                <input
                  autoComplete="off"
                  className={inputClass}
                  data-dialog-initial-focus
                  disabled={mutation.isPending}
                  id={confirmId}
                  placeholder={confirmPlaceholder}
                  type="text"
                  value={confirmInput}
                  onChange={(event) => setConfirmInput(event.target.value)}
                />
              </div>
            ) : null}
            {errorMsg ? (
              <p className="mt-3 rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
                {errorMsg}
              </p>
            ) : null}
          </DialogBody>
          <DialogActions
            actionLabel={actionLabel}
            disabled={!enabled}
            variant={destructive ? "destructive" : "primary"}
          />
        </form>
      </DialogShell>
    </>
  );
}

/** Archive, restore and permanent deletion of a workspace (#437). */
export function WorkspaceLifecycleActions({
  workspaceId,
  slug,
  state,
  retentionDays
}: {
  workspaceId: string;
  slug: string;
  state: "active" | "archived" | "deleting";
  retentionDays: number;
}) {
  if (state === "deleting") {
    return <p className="text-sm text-[var(--color-text-muted)]">{copy.deletingNote}</p>;
  }

  if (state === "active") {
    return (
      <div className="flex shrink-0 items-center gap-2">
        <ActionDialog
          actionLabel={copy.archiveWorkspace}
          body={copy.archiveWorkspaceBody(retentionDays)}
          destructive
          run={() => archiveWorkspaceAction(workspaceId)}
          title={copy.archiveWorkspaceTitle}
          triggerClassName={destructiveButtonClass}
          triggerLabel={copy.archiveWorkspace}
        />
      </div>
    );
  }

  return (
    <div className="flex shrink-0 items-center gap-2">
      <ActionDialog
        actionLabel={copy.restoreWorkspace}
        body={copy.restoreWorkspaceBody}
        run={() => restoreWorkspaceAction(workspaceId)}
        title={copy.restoreWorkspaceTitle}
        triggerClassName={buttonClass}
        triggerLabel={copy.restoreWorkspace}
      />
      <ActionDialog
        actionLabel={copy.delete}
        body={copy.deleteWorkspaceBody}
        confirmInstruction={copy.confirmSlugInstruction}
        confirmPlaceholder={slug}
        confirmText={slug}
        destructive
        run={() => deleteWorkspaceAction(workspaceId, slug)}
        title={copy.deleteWorkspaceTitle}
        triggerClassName={destructiveButtonClass}
        triggerLabel={copy.deleteWorkspace}
      />
    </div>
  );
}

function RoleSelect({
  id,
  roles,
  value,
  onChange
}: {
  id: string;
  roles: readonly string[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="grid gap-1.5">
      <label className={labelClass} htmlFor={id}>
        {copy.attachRole}
      </label>
      <select className={inputClass} id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {roles.map((role) => (
          <option key={role} value={role}>
            {role}
          </option>
        ))}
      </select>
    </div>
  );
}

function defaultRole(roles: readonly string[]) {
  return roles.includes("owner") ? "owner" : (roles[0] ?? "");
}

/** Attach an existing account, by email, to this workspace (#438). */
export function AttachUserToWorkspace({ workspaceId, roles }: { workspaceId: string; roles: string[] }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState(defaultRole(roles));

  return (
    <ActionDialog
      actionLabel={copy.attach}
      body={copy.attachUserBody}
      canSubmit={email.trim().length > 0 && role.length > 0}
      onOpen={() => {
        setEmail("");
        setRole(defaultRole(roles));
      }}
      run={() => attachUserAction({ workspaceId, email: email.trim(), roleNames: [role] })}
      title={copy.attachUserTitle}
      triggerClassName={buttonClass}
      triggerLabel={copy.attachUser}
    >
      <div className="grid gap-1.5">
        <label className={labelClass} htmlFor="admin-attach-email">
          {copy.attachEmail}
        </label>
        <input
          autoComplete="off"
          className={inputClass}
          data-dialog-initial-focus
          id="admin-attach-email"
          placeholder="name@example.com"
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </div>
      <RoleSelect id="admin-attach-role" roles={roles} value={role} onChange={setRole} />
    </ActionDialog>
  );
}

/** Attach this account to one of the workspaces it is not in yet (#438). */
export function AttachWorkspaceToUser({
  userId,
  workspaces
}: {
  userId: string;
  workspaces: { id: string; name: string; slug: string; roles: string[] }[];
}) {
  const [workspaceId, setWorkspaceId] = useState(workspaces[0]?.id ?? "");
  const selected = workspaces.find((workspace) => workspace.id === workspaceId);
  const roles = selected?.roles ?? [];
  const [role, setRole] = useState(defaultRole(roles));

  return (
    <ActionDialog
      actionLabel={copy.attach}
      body={workspaces.length === 0 ? copy.noWorkspaceToAttach : copy.attachToWorkspaceBody}
      canSubmit={Boolean(selected) && role.length > 0}
      onOpen={() => {
        setWorkspaceId(workspaces[0]?.id ?? "");
        setRole(defaultRole(workspaces[0]?.roles ?? []));
      }}
      run={() => attachUserAction({ workspaceId, userId, roleNames: [role] })}
      title={copy.attachToWorkspaceTitle}
      triggerClassName={buttonClass}
      triggerLabel={copy.attachToWorkspace}
    >
      {workspaces.length > 0 ? (
        <>
          <div className="grid gap-1.5">
            <label className={labelClass} htmlFor="admin-attach-workspace">
              {copy.attachWorkspaceLabel}
            </label>
            <select
              className={inputClass}
              data-dialog-initial-focus
              id="admin-attach-workspace"
              value={workspaceId}
              onChange={(event) => {
                const next = workspaces.find((workspace) => workspace.id === event.target.value);
                setWorkspaceId(event.target.value);
                setRole(defaultRole(next?.roles ?? []));
              }}
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name} (/w/{workspace.slug})
                </option>
              ))}
            </select>
          </div>
          <RoleSelect id="admin-attach-workspace-role" roles={roles} value={role} onChange={setRole} />
        </>
      ) : null}
    </ActionDialog>
  );
}

/** A member's roles and detaching them, in a member's (or a workspace's) row (#438). */
export function MemberRowActions({
  workspaceId,
  workspaceName,
  userId,
  email,
  workspaceRoles,
  memberRoles,
  showRoles = true
}: {
  workspaceId: string;
  workspaceName: string;
  userId: string;
  email: string;
  workspaceRoles: string[];
  memberRoles: string[];
  showRoles?: boolean;
}) {
  const [selected, setSelected] = useState<string[]>(memberRoles);

  return (
    <div className="flex items-center justify-end gap-2">
      {showRoles ? (
        <ActionDialog
          actionLabel={copy.save}
          body={copy.editRolesBody}
          canSubmit={selected.length > 0}
          onOpen={() => setSelected(memberRoles)}
          run={() => setMemberRolesAction({ workspaceId, userId, roleNames: selected })}
          title={copy.editRolesTitle(email)}
          triggerClassName={smallButtonClass}
          triggerLabel={copy.editRoles}
        >
          <fieldset className="grid gap-2">
            {workspaceRoles.map((role) => (
              <label key={role} className="flex items-center gap-2 text-sm text-[var(--color-text-secondary)]">
                <input
                  checked={selected.includes(role)}
                  type="checkbox"
                  onChange={(event) =>
                    setSelected((current) =>
                      event.target.checked ? [...current, role] : current.filter((name) => name !== role)
                    )
                  }
                />
                {role}
              </label>
            ))}
          </fieldset>
        </ActionDialog>
      ) : null}
      <ActionDialog
        actionLabel={copy.detach}
        body={copy.detachBody(email, workspaceName)}
        destructive
        run={() => detachUserAction({ workspaceId, userId })}
        title={copy.detachTitle}
        triggerClassName={smallDestructiveButtonClass}
        triggerLabel={copy.detach}
      />
    </div>
  );
}
