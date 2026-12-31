import { withArrivalRequest } from "@/server/auth/admission";
import { auth, ensureExternalProvider } from "@/server/auth/auth";
import { isExternalIdentity } from "@/server/auth/identitySource";
import { PUBLIC_BODY_MAX_BYTES, withBoundedBody } from "@/server/boundedBody";

/**
 * The sign-in library's endpoints. In external mode (ADR 0045) the provider is registered again
 * first when the process could not read its discovery document at start, and the request's headers
 * stay at hand for the admission rule. The library is given the body read, at most 64 KB of it.
 */
async function handler(request: Request) {
  const read = await withBoundedBody(request, PUBLIC_BODY_MAX_BYTES);

  if (!read) {
    return Response.json(
      { code: "PAYLOAD_TOO_LARGE", message: "The body can be at most 64 KB." },
      { status: 413, headers: { "cache-control": "no-store" } }
    );
  }

  if (isExternalIdentity()) {
    await ensureExternalProvider();
  }

  return withArrivalRequest(read, () => auth.handler(read));
}

export { handler as GET, handler as POST, handler as PATCH, handler as PUT, handler as DELETE };
