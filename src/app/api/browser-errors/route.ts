import { takeBrowserError } from "@/server/telemetry/browserErrors";

export const dynamic = "force-dynamic";

/** Where the pages of signed-in people send their browser's unexpected errors (#658). See `browserErrors.ts`. */
export async function POST(request: Request) {
  return new Response(null, { status: await takeBrowserError(request), headers: { "Cache-Control": "no-store" } });
}
