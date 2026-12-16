/** User-facing copy of the connector consent screen (#322), kept together so it can be localized. */
export const oauthConsentCopy = {
  appShortName: "OSO",
  appName: "OhmSweetOhm",
  title: "Connect an app",
  intro: "{app} wants to use OhmSweetOhm as you, through its MCP tools.",
  redirectNote: "After you answer, you go back to {host}.",
  identityNote: "The app identifies itself by an address at {host}; its name is what it says about itself.",
  loopbackWarning:
    "{host} is a program on your own computer. Any program running there can claim to be this app: approve only if you just started connecting it yourself, for example from Claude Code.",
  warning:
    "Only approve an app you are adding yourself, for example a custom connector you just added in claude.ai.",
  workspaceLabel: "Workspaces",
  scopeSelected: "Chosen workspaces",
  scopeSelectedHelp: "The app acts only in the workspaces you tick.",
  scopeAll: "All workspaces",
  scopeAllHelp:
    "Every workspace you are a member of, including workspaces you create or join later, until you disconnect the app.",
  accessLabel: "Access",
  accessReadOnly: "Read-only",
  accessReadOnlyHelp: "Read everything you can read in those workspaces.",
  accessReadWrite: "Read-write",
  accessReadWriteHelp:
    "Read and change everything you can in those workspaces. Where your role only lets you read, the app only reads too.",
  approve: "Approve",
  deny: "Deny",
  settingsNote:
    "You can disconnect it at any time in Settings → Connected apps. To change its workspaces or access, connect it again.",
  noWorkspaces: "You have no active workspace to connect. Create one first, then add the app again.",
  goToWorkspaces: "Go to workspaces",
  errorTitle: "This request cannot be completed",
  errors: {
    "unknown-client": "The app is not registered here. Remove it in the app and add it again.",
    "invalid-redirect-uri": "The app sent a return address it did not register.",
    "client-metadata-forbidden": "The app identifies itself by an address OhmSweetOhm does not contact.",
    "client-metadata-unreachable":
      "The app's description could not be loaded from the address it identifies itself by. Try again later.",
    "client-metadata-invalid": "The app's description, at the address it identifies itself by, cannot be used.",
    "workspace-not-found": "Choose at least one of your active workspaces, or all of them.",
    "invalid-access": "Choose an access level.",
    "signed-out": "Your session ended. Sign in and try again.",
    generic: "Something went wrong. Please try again."
  } as Record<string, string>
};

export type OAuthConsentCopy = typeof oauthConsentCopy;
