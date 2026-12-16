import { getCurrentSession } from "@/server/auth/currentContext";
import { getOAuthBaseUrl } from "@/server/oauth/oauthServer";
import {
  buildPluginArchive,
  PLUGIN_ARCHIVE_FILE_NAME,
  readPluginSkills
} from "@/server/plugin/pluginArchive";
import { getAppVersion } from "@/lib/version";

export const dynamic = "force-dynamic";

/**
 * The Claude plugin of this instance (#350), offered in Settings → Connected apps: generated on each
 * download, its connector entry pointing at this instance's public address. For signed-in users
 * only — the plugin holds no secret, but it names the instance.
 */
export async function GET() {
  const session = await getCurrentSession();

  if (!session) {
    return Response.json({ error: "unauthenticated" }, { status: 401 });
  }

  const archive = buildPluginArchive({
    baseUrl: getOAuthBaseUrl(),
    appVersion: getAppVersion(),
    skills: readPluginSkills()
  });

  return new Response(new Uint8Array(archive), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${PLUGIN_ARCHIVE_FILE_NAME}"`,
      "Cache-Control": "no-store"
    }
  });
}
