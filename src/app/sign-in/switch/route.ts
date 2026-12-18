import { externalEndSessionUrl } from "@/server/auth/auth";
import { getExternalIdentityConfig } from "@/server/auth/identitySource";

export const dynamic = "force-dynamic";

/**
 * *Use another account* on a refusal page (ADR 0045 § 4): through the provider's sign-out when it
 * has one, back to `/signed-out`, which offers *Sign in* and sends the browser nowhere by itself.
 * Not found in local mode.
 */
export async function GET() {
  const config = getExternalIdentityConfig();

  if (!config) {
    return new Response("Not Found", { status: 404 });
  }

  const endSession = await externalEndSessionUrl();

  return Response.redirect(endSession ?? `${config.publicUrl}/signed-out?provider-session=kept`, 302);
}
