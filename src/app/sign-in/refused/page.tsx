import { redirect } from "next/navigation";

import {
  ExternalAuthCard,
  externalAuthLinkClass,
  externalAuthPrimaryLinkClass
} from "@/app/sign-in/external-auth-card";
import { refusalPageFor } from "@/server/auth/admissionPolicy";
import { getExternalIdentityConfig } from "@/server/auth/identitySource";

export const dynamic = "force-dynamic";

const copy = {
  noAccessTitle: "No access",
  noAccessBody:
    "This account has no workspace and no invitation in this installation. Ask someone who works here to invite you, or sign in with another account.",
  notVerifiedTitle: "Email not verified",
  notVerifiedBody:
    "Your email address has to be verified at your sign-in provider before you can sign in here. Verify it in your account, then sign in again.",
  failedTitle: "Sign-in did not complete",
  failedBody: "Something went wrong while signing you in. Try again in a moment.",
  tryAgain: "Try again",
  account: "Account",
  anotherAccount: "Use another account"
};

type RefusedPageProps = { searchParams?: Promise<{ error?: string }> };

/**
 * What a person the external provider signed in, but this installation did not let in, sees
 * (ADR 0045 § 4). It never sends the browser to the provider by itself, so a refusal cannot loop.
 */
export default async function SignInRefusedPage({ searchParams }: RefusedPageProps) {
  const config = getExternalIdentityConfig();

  if (!config) {
    redirect("/sign-in");
  }

  const page = refusalPageFor((await searchParams)?.error);
  const [title, body] =
    page === "no-access"
      ? [copy.noAccessTitle, copy.noAccessBody]
      : page === "email-not-verified"
        ? [copy.notVerifiedTitle, copy.notVerifiedBody]
        : [copy.failedTitle, copy.failedBody];

  return (
    <ExternalAuthCard title={title}>
      <p className="mt-4 text-sm leading-6 text-[var(--color-text-secondary)]">{body}</p>
      <div className="mt-6 flex flex-wrap gap-3">
        {page === "failed" ? (
          <a className={externalAuthPrimaryLinkClass} href="/sign-in/start">
            {copy.tryAgain}
          </a>
        ) : null}
        <a className={externalAuthLinkClass} href={config.accountUrl} rel="noreferrer">
          {copy.account}
        </a>
        <a className={externalAuthLinkClass} href="/sign-in/switch">
          {copy.anotherAccount}
        </a>
      </div>
    </ExternalAuthCard>
  );
}
