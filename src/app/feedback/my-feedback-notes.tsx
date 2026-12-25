import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import type { ExternalIdentityConfig } from "@/server/auth/identitySource";

/**
 * What My feedback says about its own reach (#652, #655), only where accounts are kept outside this
 * installation: a person can have workspaces in other installations too, whose reports are not here;
 * and, when the sign-in service sends mail about reports, when it comes and where to turn it off.
 * With accounts of its own the installation has neither, and there is nothing to say.
 */
export function MyFeedbackNotes({
  external
}: {
  external: Pick<ExternalIdentityConfig, "accountUrl" | "feedbackMail"> | null;
}) {
  if (!external) {
    return null;
  }

  return (
    <div className="mt-1 grid gap-1 text-sm leading-6 text-[var(--color-text-secondary)]">
      <p>{copy.sentFromHere}</p>
      {external.feedbackMail ? (
        <p>
          {copy.mail}{" "}
          <a className="font-medium underline underline-offset-2" href={external.accountUrl} rel="noreferrer">
            {copy.mailAccount}
          </a>
          .
        </p>
      ) : null}
    </div>
  );
}
