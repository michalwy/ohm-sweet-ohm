/**
 * Which build answers (#676, ADR 0051): an open page compares it with its own to learn that OSO was
 * updated since it was loaded. Needs no sign-in, reads nothing, and says nothing the page's own files
 * do not.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ build: process.env.OSO_BUILD_ID ?? "" }, { headers: { "cache-control": "no-store" } });
}
