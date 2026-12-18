/** User-facing copy of Settings → Connected apps (#322), kept together so it can be localized. */
export const connectedAppsCopy = {
  title: "Connected apps",
  intro:
    "Apps you connected through OAuth, such as a claude.ai custom connector. Each acts as you, in the workspaces you chose, with the access you approved. To change them, connect the app again.",
  externalIntro: "Apps that act as you, such as a claude.ai custom connector.",
  externalManaged:
    "This installation signs you in through your identity provider, which also connects your apps. Connect and disconnect them in your account there.",
  externalLink: "Open my account",
  empty: "You have not connected any apps. Add OhmSweetOhm as a custom connector in claude.ai to connect one.",
  nameColumn: "App",
  workspaceColumn: "Workspaces",
  allWorkspaces: "All workspaces",
  noWorkspaces: "None you are still a member of",
  accessColumn: "Access",
  connectedColumn: "Connected",
  lastUsedColumn: "Last used",
  notUsed: "Not used yet",
  accessReadOnly: "Read-only",
  accessReadWrite: "Read-write",
  disconnect: "Disconnect",
  disconnectTitle: "Disconnect",
  disconnectBody:
    "The app loses access at once and must be connected again to act. This cannot be undone.",
  cancel: "Cancel",
  close: "Close",
  errorGeneric: "Something went wrong. Please try again.",
  errorUnauthenticated: "You must be signed in to manage connected apps.",
  errorNotFound: "This app is no longer connected.",
  pluginTitle: "Claude plugin",
  pluginBody:
    "The plugin connects Claude to this OhmSweetOhm instance, as a custom connector does, and adds skills that teach Claude everyday workflows: receiving an order, adding a part from a supplier search, running a build, buying a design's shortage and checking a location's stock.",
  pluginInstall:
    "Upload the archive in claude.ai under Customize, Plugins, or unpack it and load the folder in Claude Code. The user guide's API and MCP page has the steps.",
  pluginDownload: "Download plugin"
};

export type ConnectedAppsCopy = typeof connectedAppsCopy;
