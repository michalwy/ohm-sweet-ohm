import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { FeedbackButton } from "@/app/feedback/feedback-dialog";
import { ReportIssueLink } from "@/app/feedback/report-issue-link";
import { isFeedbackEnabled } from "@/server/feedback/feedbackSetting";
import { signUpWithPassword } from "@/server/auth/actions";
import { canCreateAccount } from "@/server/auth/registration";
import { isSignUpInvitationUsable } from "@/server/auth/signUpInvitations";
import { getCurrentSession } from "@/server/auth/currentContext";
import { isExternalIdentity } from "@/server/auth/identitySource";
import { joinPath } from "@/server/members/invitationPolicy";
import { findInvitationByToken } from "@/server/members/workspaceInvitations";
import { getLastWorkspaceRedirectPath } from "@/server/workspaces/lastWorkspace";

export const dynamic = "force-dynamic";

const copy = {
  appShortName: "OSO",
  appName: "OhmSweetOhm",
  appSubtitle: "Home electronics workshop",
  title: "Create account",
  name: "Name",
  email: "Email",
  password: "Password",
  submit: "Create account",
  signInPrompt: "Already have an account?",
  signIn: "Sign in",
  namePlaceholder: "Ada Lovelace",
  emailPlaceholder: "owner@ohmsweetohm.local",
  missingFields: "Enter name, email, and password.",
  passwordTooShort: "Use at least 8 characters for the password.",
  emailTaken: "An account with this email already exists.",
  registrationClosed:
    "Registration is closed on this instance. Ask the administrator for an account.",
  invitationAccepted: "You were invited: create your account below. The invitation works once.",
  invitationInvalid:
    "This invitation can no longer be used: it was used, withdrawn or has expired. Ask the administrator for a new one.",
  joinAccepted: (workspaceName: string) =>
    `You were invited to the workspace ${workspaceName}: create your account below and you join it. The invitation works once.`,
  joinInvalid:
    "This invitation can no longer be used: it was used, cancelled or has expired. Ask whoever invited you for a new one."
};

type SignUpPageProps = {
  searchParams?: Promise<{
    error?: string;
    invitation?: string;
    join?: string;
  }>;
};

export default async function SignUpPage({ searchParams }: SignUpPageProps) {
  // External identity mode has no registration and no sign-up invitations (ADR 0045 § 5, § 9).
  if (isExternalIdentity()) {
    notFound();
  }

  const session = await getCurrentSession();

  if (session) {
    redirect(await getLastWorkspaceRedirectPath(session.user.id));
  }

  const resolvedSearchParams = await searchParams;
  const error = resolvedSearchParams?.error;
  // A workspace invitation link (#58) opens the form too, whatever the registration setting.
  const join = resolvedSearchParams?.invitation ? null : resolvedSearchParams?.join?.trim().slice(0, 200) || null;
  const joinInvitation = join ? await findInvitationByToken(join) : null;
  // An invitation link (#439) opens the form for one person while registration is closed.
  const invitation = resolvedSearchParams?.invitation?.trim().slice(0, 200) || null;
  const invitationUsable = invitation ? await isSignUpInvitationUsable(invitation) : false;
  const registrationOpen = invitation
    ? invitationUsable
    : join
      ? joinInvitation !== null
      : await canCreateAccount();

  return (
    <main className="grid min-h-screen place-items-center bg-[var(--color-bg-page)] px-4 py-8 text-[var(--color-text-primary)]">
      <section
        aria-labelledby="sign-up-heading"
        className="w-full max-w-sm rounded-lg border border-[var(--color-bg-elevated)] bg-[var(--color-bg-elevated)] p-6 shadow-sm"
      >
        <div className="mb-6 flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-md bg-[var(--color-accent)] text-sm font-semibold text-white">
            {copy.appShortName}
          </div>
          <div>
            <p className="text-sm font-semibold leading-5 text-[var(--color-text-primary)]">
              {copy.appName}
            </p>
            <p className="text-xs leading-4 text-[var(--color-text-muted)]">
              {copy.appSubtitle}
            </p>
          </div>
        </div>

        <h1
          id="sign-up-heading"
          className="text-2xl font-semibold tracking-normal text-[var(--color-text-primary)]"
        >
          {copy.title}
        </h1>

        {!registrationOpen ? (
          <p className="mt-4 rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
            {invitation ? copy.invitationInvalid : join ? copy.joinInvalid : copy.registrationClosed}
          </p>
        ) : null}

        {registrationOpen && invitation ? (
          <p className="mt-4 text-sm text-[var(--color-text-secondary)]">{copy.invitationAccepted}</p>
        ) : null}

        {registrationOpen && joinInvitation ? (
          <p className="mt-4 text-sm text-[var(--color-text-secondary)]">
            {copy.joinAccepted(joinInvitation.workspaceName)}
          </p>
        ) : null}

        {registrationOpen && error ? (
          <p className="mt-4 rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
            {error === "invitation-invalid" && join ? copy.joinInvalid : getErrorMessage(error)}
          </p>
        ) : null}

        {registrationOpen ? (
          <form action={signUpWithPassword} className="mt-6 grid gap-4">
            {invitation ? <input name="invitation" type="hidden" value={invitation} /> : null}
            {join ? <input name="join" type="hidden" value={join} /> : null}
            <label className="grid gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
              {copy.name}
              <input
                autoComplete="name"
                className="min-h-11 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-base text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                name="name"
                placeholder={copy.namePlaceholder}
                required
                type="text"
              />
            </label>

            <label className="grid gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
              {copy.email}
              <input
                autoComplete="email"
                className="min-h-11 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-base text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                name="email"
                placeholder={copy.emailPlaceholder}
                required
                type="email"
              />
            </label>

            <label className="grid gap-2 text-sm font-medium text-[var(--color-text-secondary)]">
              {copy.password}
              <input
                autoComplete="new-password"
                className="min-h-11 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-3 py-2 text-base text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-placeholder)] hover:border-[var(--color-border-hover)] focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]"
                minLength={8}
                name="password"
                required
                type="password"
              />
            </label>

            <button
              className="min-h-10 rounded-md border border-[var(--color-action-primary)] bg-[var(--color-action-primary)] px-4 py-2 text-sm font-semibold text-white transition hover:border-[var(--color-action-primary-hover)] hover:bg-[var(--color-action-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-action-focus)] focus:ring-offset-2"
              type="submit"
            >
              {copy.submit}
            </button>
          </form>
        ) : null}

        <p className="mt-5 text-sm text-[var(--color-text-secondary)]">
          {copy.signInPrompt}{" "}
          <Link
            className="font-semibold text-[var(--color-accent)] underline"
            href={join ? `/sign-in?next=${encodeURIComponent(joinPath(join))}` : "/sign-in"}
          >
            {copy.signIn}
          </Link>
        </p>
        <div className="mt-5 flex justify-end">
          {isFeedbackEnabled() ? <FeedbackButton variant="link" /> : <ReportIssueLink variant="link" />}
        </div>
      </section>
    </main>
  );
}

function getErrorMessage(error: string) {
  if (error === "invitation-invalid") {
    return copy.invitationInvalid;
  }

  if (error === "missing-fields") {
    return copy.missingFields;
  }

  if (error === "password-too-short") {
    return copy.passwordTooShort;
  }

  return copy.emailTaken;
}
