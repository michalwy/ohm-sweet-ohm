import { isExternalIdentity } from "@/server/auth/identitySource";
import { getOAuthBaseUrl } from "@/server/oauth/oauthServer";
import { localAuthorizationServer, notFoundResponse, oauthJson, preflight } from "@/server/oauth/oauthHttp";
import { authorizationServerMetadata } from "@/server/oauth/oauthValues";

/**
 * Authorization server metadata (RFC 8414) for the MCP connector (#322). Not found in external
 * identity mode, where the app is no authorization server (ADR 0045 § 7).
 */
export function GET() {
  return isExternalIdentity() ? notFoundResponse() : oauthJson(authorizationServerMetadata(getOAuthBaseUrl()));
}

export const OPTIONS = localAuthorizationServer(preflight);
