/**
 * Request bodies of a bounded size. A body is held whole in memory, and a route handler sets its own
 * limit, so **every handler that reads one reads it through this module** or, for `/api/mcp`, through
 * `mcp/requestBody.ts`. (A server action's body is limited by Next.js, to 1 MB.)
 *
 * Pure (no Prisma, no `server-only`), so unit tests drive it.
 */

/**
 * The most a body may be at an address that also answers people who are not signed in: the sign-in
 * library's and the authorization server's. What they take is a form or a small JSON object.
 */
export const PUBLIC_BODY_MAX_BYTES = 64 * 1024;

/**
 * Reads a request body of at most `maxBytes` (#536). One that announces more is refused unread;
 * otherwise the size is counted while the body arrives, whatever the request announced, and reading
 * stops as soon as it is over. Null when it is over (or has no body); otherwise the bytes.
 */
export async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!request.body || Number(request.headers.get("content-length")) > maxBytes) {
    return null;
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    total += value.byteLength;

    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }

    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

/**
 * The same request with its body read already, for code that reads a request itself (`json()`,
 * `formData()`, a library). Null when the body is more than `maxBytes` or broke off; a request without
 * one is given back as it is.
 */
export async function withBoundedBody(request: Request, maxBytes: number): Promise<Request | null> {
  if (!request.body) {
    return request;
  }

  const body = await readBoundedBody(request, maxBytes).catch(() => null);

  return body && new Request(request.url, { method: request.method, headers: request.headers, body, signal: request.signal });
}
