import { auth } from "@/server/auth/auth";
import { serveFeedbackAttachment } from "@/server/feedback/feedbackAttachmentServing";

export const dynamic = "force-dynamic";

/**
 * A file sent with a feedback report (#515), for instance administrators only: anyone else, signed
 * in or not, gets "not found". Images are shown, everything else is downloaded; see
 * `feedbackAttachmentServing.ts` for the headers.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ feedbackId: string; attachmentId: string }> }
) {
  const [session, { feedbackId, attachmentId }] = await Promise.all([
    auth.api.getSession({ headers: request.headers }),
    params
  ]);

  return serveFeedbackAttachment(session?.user.id ?? null, feedbackId, attachmentId);
}
