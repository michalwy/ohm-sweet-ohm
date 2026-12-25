import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { SendFeedback } from "@/app/feedback/send-feedback";
import {
  ExternalAuthCard,
  externalAuthLinkClass,
  externalAuthPrimaryLinkClass
} from "@/app/sign-in/external-auth-card";
import { WorkspaceStartingDataFields } from "@/app/workspaces/workspace-starting-data-fields";
import { getCurrentSession } from "@/server/auth/currentContext";
import { getExternalIdentityConfig } from "@/server/auth/identitySource";
import { checkWorkspaceGrantForUser } from "@/server/auth/workspaceGrant";
import {
  isWorkspaceGrantError,
  WORKSPACE_GRANT_COOKIE,
  WORKSPACE_GRANT_PATH,
  workspaceGrantErrorCopy
} from "@/server/auth/workspaceGrantPolicy";
import { createWorkspaceWithGrant } from "@/server/workspaces/actions";
import { workspaceListAddress } from "@/server/workspaces/workspaceListAddress";

export const dynamic = "force-dynamic";

const copy = {
  title: "Create workspace",
  refusedTitle: "Workspace not created",
  address: "Address",
  addressHelp: "Set by your sign-in provider.",
  name: "Workspace name",
  namePlaceholder: "Bench projects",
  nameFixedHelp: "Set by your sign-in provider.",
  create: "Create workspace",
  missingName: "Enter a workspace name.",
  missingCurrency: "Choose a primary currency.",
  unavailable: "Workspace could not be created. Try again.",
  startAgain: "Start again",
  account: "Account",
  anotherAccount: "Use another account",
  backToWorkspaces: "Back to workspaces"
};

type NewWorkspacePageProps = { searchParams?: Promise<{ error?: string }> };

/**
 * Creating a workspace from the provider's grant (external identity mode, ADR 0045 § 6, #553). The
 * grant arrives as `?grant=`; the proxy moves it into a cookie and, for a person who is not signed
 * in, sends them through sign-in first. The page shows the slug the grant fixes, the name when it
 * fixes one, and the rest of the creation form. In local mode a workspace is created on the picker.
 */
export default async function NewWorkspacePage({ searchParams }: NewWorkspacePageProps) {
  const config = getExternalIdentityConfig();

  if (!config) {
    redirect("/workspaces");
  }

  const session = await getCurrentSession();

  if (!session) {
    redirect(`/sign-in?next=${encodeURIComponent(WORKSPACE_GRANT_PATH)}`);
  }

  const token = (await cookies()).get(WORKSPACE_GRANT_COOKIE)?.value ?? "";
  const checked = await checkWorkspaceGrantForUser(token, session.user.id);
  const error = (await searchParams)?.error;

  if (!checked.ok) {
    return (
      <ExternalAuthCard title={checked.error === "workspace-grant-required" ? copy.title : copy.refusedTitle}>
        <p className="mt-4 text-sm leading-6 text-[var(--color-text-secondary)]">
          {workspaceGrantErrorCopy[checked.error]}
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          {config.newWorkspaceUrl ? (
            <a className={externalAuthPrimaryLinkClass} href={config.newWorkspaceUrl} rel="noreferrer">
              {copy.startAgain}
            </a>
          ) : null}
          {checked.error === "workspace-grant-other-person" ? (
            <a className={externalAuthLinkClass} href="/sign-in/switch">
              {copy.anotherAccount}
            </a>
          ) : null}
          <Link className={externalAuthLinkClass} href={workspaceListAddress(config)}>
            {copy.backToWorkspaces}
          </Link>
        </div>
        <div className="mt-5 flex justify-end">
          <SendFeedback variant="link" />
        </div>
      </ExternalAuthCard>
    );
  }

  const { grant } = checked;
  const errorText =
    error === "missing-name"
      ? copy.missingName
      : error === "missing-currency"
        ? copy.missingCurrency
        : isWorkspaceGrantError(error)
          ? workspaceGrantErrorCopy[error]
          : error
            ? copy.unavailable
            : null;

  return (
    <ExternalAuthCard title={copy.title}>
      {errorText ? (
        <p className="mt-4 rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
          {errorText}
        </p>
      ) : null}

      <form action={createWorkspaceWithGrant} className="mt-5 grid gap-4">
        <div className="grid gap-1">
          <p className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.address}</p>
          <p className="font-mono text-sm text-[var(--color-text-primary)]">/w/{grant.slug}</p>
          <p className="text-xs text-[var(--color-text-muted)]">{copy.addressHelp}</p>
        </div>
        {grant.name ? (
          <div className="grid gap-1">
            <p className="text-sm font-medium text-[var(--color-text-secondary)]">{copy.name}</p>
            <p className="text-base text-[var(--color-text-primary)]">{grant.name}</p>
            <p className="text-xs text-[var(--color-text-muted)]">{copy.nameFixedHelp}</p>
          </div>
        ) : (
          <label className="grid gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
            {copy.name}
            <input
              className="min-h-11 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-base text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
              name="name"
              placeholder={copy.namePlaceholder}
              required
              type="text"
            />
          </label>
        )}
        <WorkspaceStartingDataFields />
        <button
          className="min-h-10 rounded-md border border-[var(--color-action-primary)] bg-[var(--color-action-primary)] px-4 py-2 text-sm font-semibold text-white transition hover:border-[var(--color-action-primary-hover)] hover:bg-[var(--color-action-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-action-focus)] focus:ring-offset-2"
          type="submit"
        >
          {copy.create}
        </button>
      </form>
      <div className="mt-5 flex flex-wrap gap-3">
        <a className={externalAuthLinkClass} href={config.accountUrl} rel="noreferrer">
          {copy.account}
        </a>
        <Link className={externalAuthLinkClass} href={workspaceListAddress(config)}>
          {copy.backToWorkspaces}
        </Link>
      </div>
      <div className="mt-5 flex justify-end">
        <SendFeedback variant="link" />
      </div>
    </ExternalAuthCard>
  );
}
