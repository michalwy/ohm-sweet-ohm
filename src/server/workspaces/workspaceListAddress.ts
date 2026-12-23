import { getIdentityConfig, type IdentityConfig } from "@/server/auth/identitySource";

/** The app's own list: the workspaces of this installation, its invitations and archived ones. */
export const WORKSPACE_PICKER_PATH = "/workspaces";

/**
 * Where "my workspaces" leads: the person's full list at the provider when the installation is
 * configured with one (`OSO_OIDC_WORKSPACES_URL`, ADR 0045 § 6), otherwise the app's own list.
 *
 * The app's own list never sends the browser on to the provider's: that list may lead back to it,
 * for an invitation to accept or an archived workspace to restore.
 */
export function workspaceListAddress(config: IdentityConfig = getIdentityConfig()): string {
  return (config.source === "external" && config.workspacesUrl) || WORKSPACE_PICKER_PATH;
}
