import { exchangeOAuthToken } from "@/server/oauth/oauthServer";
import {
  localAuthorizationServer,
  localAuthorizationServerPost,
  oauthJson,
  oauthResultResponse,
  preflight,
  readFormBody
} from "@/server/oauth/oauthHttp";

/** The OAuth token endpoint (#322): authorization code with PKCE, and refresh token rotation. */
async function handlePost(request: Request) {
  const form = await readFormBody(request);

  if (!form) {
    return oauthJson({ error: "invalid_request", error_description: "Unreadable body." }, 400);
  }

  return oauthResultResponse(await exchangeOAuthToken(form, request.headers.get("authorization")));
}

export const POST = localAuthorizationServerPost(handlePost);
export const OPTIONS = localAuthorizationServer(preflight);
