import { redirect } from "next/navigation";

import { ExternalAuthCard, externalAuthPrimaryLinkClass } from "@/app/sign-in/external-auth-card";
import { getCurrentSession } from "@/server/auth/currentContext";
import { isExternalIdentity } from "@/server/auth/identitySource";

export const dynamic = "force-dynamic";

const copy = {
  title: "Signed out",
  body: "You are signed out of OhmSweetOhm.",
  providerSessionKept:
    "You may still be signed in at your sign-in provider. Sign out there too if this is a shared computer.",
  signIn: "Sign in"
};

type SignedOutPageProps = { searchParams?: Promise<{ "provider-session"?: string }> };

/**
 * Where signing out ends in external identity mode (ADR 0045 § 5). It offers *Sign in* and sends the
 * browser nowhere by itself: a person who pressed *Sign out* on a shared computer must not be one
 * click from being signed in again. Local mode signs out to `/sign-in`.
 */
export default async function SignedOutPage({ searchParams }: SignedOutPageProps) {
  if (!isExternalIdentity()) {
    redirect("/sign-in");
  }

  if (await getCurrentSession()) {
    redirect("/");
  }

  const providerSessionKept = (await searchParams)?.["provider-session"] === "kept";

  return (
    <ExternalAuthCard title={copy.title}>
      <p className="mt-4 text-sm leading-6 text-[var(--color-text-secondary)]">{copy.body}</p>
      {providerSessionKept ? (
        <p className="mt-3 text-sm leading-6 text-[var(--color-text-secondary)]">{copy.providerSessionKept}</p>
      ) : null}
      <div className="mt-6">
        <a className={externalAuthPrimaryLinkClass} href="/sign-in/start">
          {copy.signIn}
        </a>
      </div>
    </ExternalAuthCard>
  );
}
