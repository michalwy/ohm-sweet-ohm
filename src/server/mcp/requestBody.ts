/**
 * Reading one MCP call (#644). A call is held whole in memory, so its size is bounded, and so is the
 * number of large ones held at once. A call of up to 4 MiB, the SDK's own default, is read as ever;
 * only what is over that, files sent with feedback in practice, takes one of the few places.
 *
 * Pure (no Prisma, no `server-only`), so unit tests drive it.
 */

/** The most one call may be: 6,000,000 bytes of files are 8,000,000 in base64, with room for the rest. */
export const MCP_CALL_MAX_BYTES = 8 * 1024 * 1024;

/** From here on a call is large and takes a place. */
export const MCP_LARGE_CALL_BYTES = 4 * 1024 * 1024;

/** How many large calls one copy of the app holds at once. */
export const MCP_LARGE_CALLS_AT_ONCE = 2;

export type LargeCallPlaces = { tryAcquire(): boolean; release(): void };

export type McpCallBody =
  /** `release` gives the place back, if the call took one; call it once the call is answered. */
  { ok: true; bytes: Uint8Array<ArrayBuffer>; release: () => void } | { ok: false; reason: "too-large" | "busy" };

/**
 * The body of a call. What it announces is refused unread when that is too much already; otherwise it
 * is counted while it arrives, whatever it announced, and reading stops as soon as it is refused.
 */
export async function readMcpCall(request: Request, places: LargeCallPlaces): Promise<McpCallBody> {
  const announced = Number(request.headers.get("content-length"));

  if (announced > MCP_CALL_MAX_BYTES) {
    return { ok: false, reason: "too-large" };
  }

  let holdsPlace = false;
  const release = () => {
    if (holdsPlace) {
      holdsPlace = false;
      places.release();
    }
  };

  if (announced > MCP_LARGE_CALL_BYTES) {
    if (!places.tryAcquire()) {
      return { ok: false, reason: "busy" };
    }

    holdsPlace = true;
  }

  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  const reader = request.body?.getReader();

  try {
    while (reader) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      total += value.byteLength;

      let refused: "too-large" | "busy" | null = null;

      if (total > MCP_CALL_MAX_BYTES) {
        refused = "too-large";
      } else if (total > MCP_LARGE_CALL_BYTES && !holdsPlace) {
        holdsPlace = places.tryAcquire();
        refused = holdsPlace ? null : "busy";
      }

      if (refused) {
        await reader.cancel().catch(() => undefined);
        release();
        return { ok: false, reason: refused };
      }

      chunks.push(value);
    }
  } catch (error) {
    release();
    throw error;
  }

  const bytes = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, bytes, release };
}

/** The answer to a call that was not read: a JSON-RPC error, as the SDK's own, in words. */
export function mcpCallRefused(reason: "too-large" | "busy"): Response {
  const [status, message] =
    reason === "too-large"
      ? [
          413,
          "Payload Too Large: one call can be at most 8 MiB. Files sent with feedback can be at most 6,000,000 bytes together, counted before base64."
        ]
      : [429, "Another large call is being handled. Nothing was done. Try again in a few seconds."];

  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message }, id: null },
    { status: status as number, headers: reason === "busy" ? { "retry-after": "5" } : {} }
  );
}
