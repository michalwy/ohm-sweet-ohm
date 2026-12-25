import Link from "next/link";
import { notFound } from "next/navigation";

import { SendFeedback } from "@/app/feedback/send-feedback";
import { getCurrentSession } from "@/server/auth/currentContext";
import { isExternalIdentity } from "@/server/auth/identitySource";
import { acceptInvitationLink } from "@/server/members/memberActions";
import { joinPath } from "@/server/members/invitationPolicy";
import { findInvitationByToken } from "@/server/members/workspaceInvitations";

export const dynamic = "force-dynamic";

/**
 * The page an invitation link opens (#58, local identity mode). The person signs in, or creates an
 * account even when registration is closed, and joins the workspace; a signed-in person joins with
 * one press. The link works once, for whoever opens it first. An installation that signs people in
 * through an external provider has no links: the page is not found there.
 */

const copy = {
  appShortName: "OSO",
  appName: "OhmSweetOhm",
  title: "Join a workspace",
  invited: (workspace: string) => `You were invited to join the workspace ${workspace}.`,
  invitedBy: (name: string) => `Invited by ${name}.`,
  invitedByOperator: "Invited by the operator.",
  signedInAs: (email: string) => `You are signed in as ${email}.`,
  join: "Join workspace",
  notNow: "Not now",
  signIn: "Sign in to join",
  signUp: "Create an account",
  newHere: "New here? Create an account and you join the workspace with it.",
  invalid:
    "This invitation can no longer be used: it was used, cancelled or has expired. Ask whoever invited you for a new one.",
  toWorkspaces: "Go to your workspaces",
  errors: {
    "already-member": "You are already a member of this workspace.",
    "member-requires-role": "This invitation no longer gives any role. Ask whoever invited you for a new one."
  } as Record<string, string>,
  failed: "You could not join the workspace. Try again."
};

const primaryButton =
  "inline-flex min-h-10 items-center justify-center rounded-md border border-[var(--color-action-primary)] bg-[var(--color-action-primary)] px-4 py-2 text-sm font-semibold text-white transition hover:border-[var(--color-action-primary-hover)] hover:bg-[var(--color-action-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-action-focus)] focus:ring-offset-2";
const secondaryButton =
  "inline-flex min-h-10 items-center justify-center rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-4 py-2 text-sm font-medium text-[var(--color-text-secondary)] transition hover:border-[var(--color-border-hover)] hover:bg-[var(--color-bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--color-ring-strong)] focus:ring-offset-2";

type JoinPageProps = {
  params: Promise<{ token: string }>;
  searchParams?: Promise<{ error?: string }>;
};

export default async function JoinPage({ params, searchParams }: JoinPageProps) {
  if (isExternalIdentity()) {
    notFound();
  }

  const { token } = await params;
  const error = (await searchParams)?.error;
  const [session, invitation] = await Promise.all([getCurrentSession(), findInvitationByToken(token)]);

  return (
    <main className="grid min-h-screen place-items-center bg-[var(--color-bg-page)] px-4 py-8 text-[var(--color-text-primary)]">
      <section
        aria-labelledby="join-heading"
        className="w-full max-w-md rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-6 shadow-sm"
      >
        <div className="mb-6 flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-md bg-[var(--color-accent)] text-sm font-semibold text-white">
            {copy.appShortName}
          </div>
          <p className="text-sm font-semibold leading-5 text-[var(--color-text-primary)]">{copy.appName}</p>
        </div>

        <h1 id="join-heading" className="text-2xl font-semibold tracking-normal text-[var(--color-text-primary)]">
          {copy.title}
        </h1>

        {error ? (
          <p className="mt-4 rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-soft)] px-3 py-2 text-sm text-[var(--color-error)]">
            {copy.errors[error] ?? (error === "invitation-not-found" ? copy.invalid : copy.failed)}
          </p>
        ) : null}

        {!invitation ? (
          <>
            {error ? null : <p className="mt-4 text-sm text-[var(--color-text-secondary)]">{copy.invalid}</p>}
            <div className="mt-6">
              <Link className={secondaryButton} href={session ? "/workspaces" : "/sign-in"}>
                {copy.toWorkspaces}
              </Link>
            </div>
          </>
        ) : (
          <>
            <p className="mt-4 text-sm text-[var(--color-text-secondary)]">{copy.invited(invitation.workspaceName)}</p>
            {invitation.invitedByOperator || invitation.invitedBy ? (
              <p className="mt-1 text-sm text-[var(--color-text-muted)]">
                {invitation.invitedBy ? copy.invitedBy(invitation.invitedBy) : copy.invitedByOperator}
              </p>
            ) : null}

            {session ? (
              <>
                <p className="mt-4 text-sm text-[var(--color-text-muted)]">{copy.signedInAs(session.user.email)}</p>
                <div className="mt-6 flex items-center gap-2">
                  <form action={acceptInvitationLink}>
                    <input name="token" type="hidden" value={token} />
                    <button className={primaryButton} type="submit">
                      {copy.join}
                    </button>
                  </form>
                  <Link className={secondaryButton} href="/workspaces">
                    {copy.notNow}
                  </Link>
                </div>
              </>
            ) : (
              <>
                <div className="mt-6 flex items-center gap-2">
                  <Link className={primaryButton} href={`/sign-in?next=${encodeURIComponent(joinPath(token))}`}>
                    {copy.signIn}
                  </Link>
                  <Link className={secondaryButton} href={`/sign-up?join=${encodeURIComponent(token)}`}>
                    {copy.signUp}
                  </Link>
                </div>
                <p className="mt-4 text-sm text-[var(--color-text-muted)]">{copy.newHere}</p>
              </>
            )}
          </>
        )}
        <div className="mt-5 flex justify-end">
          <SendFeedback variant="link" />
        </div>
      </section>
    </main>
  );
}
