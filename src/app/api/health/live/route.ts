/**
 * Alive (#550, ADR 0046): the process is up and answers. Needs no sign-in, touches nothing, and
 * says nothing beyond the status. Restart the process when it stops answering.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ status: "alive" }, { headers: { "cache-control": "no-store" } });
}
