import { getExternalIdentityConfig } from "@/server/auth/identitySource";
import { notFoundResponse, oauthJson, preflight } from "@/server/oauth/oauthHttp";
import { externalProtectedResourceMetadata } from "@/server/oauth/oauthValues";

/**
 * Protected resource metadata (RFC 9728) for the REST API at `/api/v1`, in external identity mode
 * only (#555, ADR 0045 § 7): it names the provider's issuer as the authorization server, so a client
 * finds the provider from the API's address alone. In local mode the REST API takes personal API
 * tokens, which no authorization server issues, and this address is not found.
 */
export function GET() {
  const external = getExternalIdentityConfig();

  return external
    ? oauthJson(externalProtectedResourceMetadata(external.publicUrl, "api", external.issuer))
    : notFoundResponse();
}

export function OPTIONS() {
  return getExternalIdentityConfig() ? preflight() : notFoundResponse();
}
