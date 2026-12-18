import { getExternalIdentityConfig } from "@/server/auth/identitySource";
import { getOAuthBaseUrl } from "@/server/oauth/oauthServer";
import { oauthJson, preflight } from "@/server/oauth/oauthHttp";
import { externalProtectedResourceMetadata, protectedResourceMetadata } from "@/server/oauth/oauthValues";

/**
 * Protected resource metadata (RFC 9728) for the MCP server at `/api/mcp` (#322). In external
 * identity mode it names the provider's issuer as the authorization server (ADR 0045 § 7).
 */
export function GET() {
  const external = getExternalIdentityConfig();

  return oauthJson(
    external
      ? externalProtectedResourceMetadata(external.publicUrl, "mcp", external.issuer)
      : protectedResourceMetadata(getOAuthBaseUrl())
  );
}

export { preflight as OPTIONS };
