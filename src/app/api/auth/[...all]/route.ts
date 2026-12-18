import { withArrivalRequest } from "@/server/auth/admission";
import { auth, ensureExternalProvider } from "@/server/auth/auth";
import { isExternalIdentity } from "@/server/auth/identitySource";

/**
 * The sign-in library's endpoints. In external mode (ADR 0045) the provider is registered again
 * first when the process could not read its discovery document at start, and the request's headers
 * stay at hand for the admission rule.
 */
async function handler(request: Request) {
  if (isExternalIdentity()) {
    await ensureExternalProvider();
  }

  return withArrivalRequest(request, () => auth.handler(request));
}

export { handler as GET, handler as POST, handler as PATCH, handler as PUT, handler as DELETE };
