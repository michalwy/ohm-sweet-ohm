import { feedbackCopy as copy } from "@/app/feedback/feedback-copy";
import type { ExternalIdentityConfig } from "@/server/auth/identitySource";

/**
 * What My feedback says about its own reach. Only where accounts are kept outside this installation
 * (#652, #655): a person can have workspaces in other installations too, whose reports are not here;
 * and, when the sign-in service sends mail about reports, when it comes and where to turn it off.
 * Only where closed reports are deleted after a time (#668): after how many days. Otherwise there is
 * nothing to say.
 */
export function MyFeedbackNotes({
  external,
  retentionDays
}: {
  external: Pick<ExternalIdentityConfig, "accountUrl" | "feedbackMail"> | null;
  retentionDays: number | null;
}) {
  if (!external && retentionDays === null) {
    return null;
  }

  return (
    <div className="mt-1 grid gap-1 text-sm leading-6 text-[var(--color-text-secondary)]">
      {external ? <p>{copy.sentFromHere}</p> : null}
      {external?.feedbackMail ? (
        <p>
          {copy.mail}{" "}
          <a className="font-medium underline underline-offset-2" href={external.accountUrl} rel="noreferrer">
            {copy.mailAccount}
          </a>
          .
        </p>
      ) : null}
      {retentionDays !== null ? <p>{copy.retention(retentionDays)}</p> : null}
    </div>
  );
}
