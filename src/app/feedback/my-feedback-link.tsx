import { Suspense } from "react";

import { MyFeedbackLinkView, type MyFeedbackLinkVariant as Variant } from "@/app/feedback/my-feedback-link-view";
import { getCurrentSession } from "@/server/auth/currentContext";
import { countFeedbackWaitingOnReporter } from "@/server/feedback/feedbackConversation";
import { isFeedbackEnabled } from "@/server/feedback/feedbackSetting";

/**
 * "My feedback" in a menu (#514), with the number of the person's reports that wait for their answer
 * (#654). The page does not wait for the number: the link is there first. Nothing while in-app
 * feedback is off (#546).
 */
export function MyFeedbackLink({ variant }: { variant: Variant }) {
  if (!isFeedbackEnabled()) {
    return null;
  }

  return (
    <Suspense fallback={<MyFeedbackLinkView variant={variant} waiting={0} />}>
      <CountedLink variant={variant} />
    </Suspense>
  );
}

async function CountedLink({ variant }: { variant: Variant }) {
  const session = await getCurrentSession();
  const waiting = session ? await countFeedbackWaitingOnReporter(session.user.id) : 0;

  return <MyFeedbackLinkView variant={variant} waiting={waiting} />;
}
