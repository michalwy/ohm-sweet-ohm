import { auth, ensureExternalProvider } from "@/server/auth/auth";
import { EXTERNAL_PROVIDER_ID, getExternalIdentityConfig } from "@/server/auth/identitySource";
import { safeReturnPath } from "@/server/auth/returnPath";

export const dynamic = "force-dynamic";

/**
 * Starts a sign-in at the external provider (ADR 0045 § 5): the browser goes straight there and
 * comes back to `next` when it is a path of this installation, otherwise to the usual landing page.
 * A refusal or a failure lands on `/sign-in/refused`, which never sends the browser on by itself.
 * Not found in local mode.
 */
export async function GET(request: Request) {
  const config = getExternalIdentityConfig();

  if (!config) {
    return new Response("Not Found", { status: 404 });
  }

  const refused = `${config.publicUrl}/sign-in/refused`;

  if (!(await ensureExternalProvider())) {
    return Response.redirect(`${refused}?error=provider_unavailable`, 302);
  }

  const next = safeReturnPath(new URL(request.url).searchParams.get("next"));
  const started = await auth.api.signInSocial({
    body: {
      provider: EXTERNAL_PROVIDER_ID,
      callbackURL: next ?? "/",
      errorCallbackURL: "/sign-in/refused",
      disableRedirect: true
    },
    headers: request.headers,
    asResponse: true
  });
  const body = (await started.json().catch(() => null)) as { url?: unknown } | null;

  if (!started.ok || typeof body?.url !== "string") {
    return Response.redirect(`${refused}?error=sign_in_not_started`, 302);
  }

  const response = new Response(null, { status: 302, headers: { location: body.url, "cache-control": "no-store" } });

  // The library's state cookie, which the callback checks.
  for (const cookie of started.headers.getSetCookie()) {
    response.headers.append("set-cookie", cookie);
  }

  return response;
}
