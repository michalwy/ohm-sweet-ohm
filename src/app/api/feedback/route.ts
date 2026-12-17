import { submitFeedbackUpload } from "@/server/feedback/feedbackUpload";

export const dynamic = "force-dynamic";

/**
 * "Send feedback" with files (#515): the dialog posts here, as multipart form data, when files are
 * attached; a report without files goes through the server action. Server actions take at most 1 MB,
 * a report up to 20 MB of files. See `feedbackUpload.ts`.
 */
export async function POST(request: Request) {
  const { status, body } = await submitFeedbackUpload(request);

  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
