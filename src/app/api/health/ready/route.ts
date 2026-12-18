import { isReady } from "@/server/health/readiness";

/**
 * Ready (#550, ADR 0046): the database answers and its schema is the one this build needs. Needs no
 * sign-in and says nothing beyond the status: 200 `ready` or 503 `not-ready`. Send requests to a
 * copy only while it is ready.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const ready = await isReady();

  return Response.json({ status: ready ? "ready" : "not-ready" }, { status: ready ? 200 : 503, headers: { "cache-control": "no-store" } });
}
