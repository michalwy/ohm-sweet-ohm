/**
 * The pages of a workspace: their navigation link, heading and the shape of their loading state, by
 * the path below `/w/<slug>/` (#578).
 *
 * The frame around the pages (`workspace-shell.tsx`) reads them from the address, not from the page,
 * so the link, the heading and the loading state answer a click before the page's data is read. A
 * new page is added here; `tests/unit/workspacePages.test.ts` fails for one that is not.
 */

/**
 * `list`: a card that fills the page, with a toolbar and rows. `content`: text, forms and reports
 * straight on the page.
 */
export type WorkspacePageLoadingShape = "list" | "content";

export type WorkspacePage = {
  /** The text of the navigation link. */
  label: string;
  title: string;
  intro: string;
  /** The intro in external identity mode, where the provider manages what the page is about (ADR 0045). */
  externalIntro?: string;
  loadingShape: WorkspacePageLoadingShape;
};

export const workspacePages = {
  parts: {
    label: "Parts",
    title: "Parts",
    intro: "Parts in this workspace.",
    loadingShape: "list"
  },
  designs: {
    label: "Designs",
    title: "Designs",
    intro: "Designs represent recipes for building parts in-house.",
    loadingShape: "list"
  },
  builds: {
    label: "Builds",
    title: "Builds",
    intro: "Builds are production runs of a design revision that consume stock and produce the output part.",
    loadingShape: "list"
  },
  locations: {
    label: "Storage Locations",
    title: "Storage locations",
    intro: "Manage the location tree used to track inventory balances.",
    loadingShape: "list"
  },
  "stock-value": {
    label: "Stock Value",
    title: "Stock value",
    intro:
      "What the stock on hand is worth: on-hand quantity × average net cost, in the workspace's primary currency.",
    loadingShape: "content"
  },
  "low-stock": {
    label: "Low Stock",
    title: "Low stock",
    intro:
      "Parts whose stock plus what is on order is below their minimum. The gap is what is missing: minimum − in stock − on order.",
    loadingShape: "content"
  },
  "shopping-lists": {
    label: "Shopping Lists",
    title: "Shopping Lists",
    intro: "Informal lists of parts you want to buy.",
    loadingShape: "list"
  },
  "purchase-orders": {
    label: "Purchase Orders",
    title: "Purchase Orders",
    intro: "Formal orders sent to a supplier.",
    loadingShape: "list"
  },
  organizations: {
    label: "Organizations",
    title: "Organizations",
    intro: "Manufacturers, suppliers, and other organizations you work with.",
    loadingShape: "list"
  },
  "part-categories": {
    label: "Part categories",
    title: "Part categories",
    intro: "Manage the category tree used to organize electronic parts.",
    loadingShape: "list"
  },
  attributes: {
    label: "Attributes",
    title: "Attributes",
    intro: "Manage the workspace dictionary of typed attributes used by part categories.",
    loadingShape: "list"
  },
  units: {
    label: "Units",
    title: "Units",
    intro: "Manage workspace units used by parts and inventory quantities.",
    loadingShape: "list"
  },
  "settings/general": {
    label: "General",
    title: "General",
    intro: "Workspace name, URL, archive, and reset options.",
    loadingShape: "content"
  },
  "settings/members": {
    label: "Members",
    title: "Members",
    intro: "Who belongs to this workspace, what each person may do, and who is invited.",
    loadingShape: "content"
  },
  "settings/integrations": {
    label: "Integrations",
    title: "Integrations",
    intro: "Configure workspace-level integrations used by the parts workflow.",
    loadingShape: "content"
  },
  "settings/ordering": {
    label: "Ordering",
    title: "Ordering defaults",
    intro: "Set default price entry mode and tax rate applied to new purchase orders.",
    loadingShape: "content"
  },
  "settings/inventory": {
    label: "Inventory",
    title: "Inventory defaults",
    intro: "Set the default storage location used for parts that have no default location of their own.",
    loadingShape: "content"
  },
  "settings/stock-integrity": {
    label: "Stock integrity",
    title: "Stock integrity",
    intro:
      "Each stored stock quantity of this workspace next to the value recomputed from what it comes from. Only the rows that differ are listed; nothing here changes any data.",
    loadingShape: "content"
  },
  "settings/display": {
    label: "Display",
    title: "Display",
    intro: "Personal preferences for how dates and times are shown to you.",
    loadingShape: "content"
  },
  "settings/api-tokens": {
    label: "API tokens",
    title: "API tokens",
    intro:
      "Personal tokens that let scripts, the REST API and MCP clients act as you, in the workspaces you choose.",
    externalIntro: "Tokens that let scripts, the REST API and MCP clients act as you.",
    loadingShape: "content"
  },
  "settings/connected-apps": {
    label: "Connected apps",
    title: "Connected apps",
    intro:
      "Apps you connected through OAuth, such as a claude.ai custom connector. Each acts as you, in the workspaces you chose, with the access you approved. To change them, connect the app again.",
    externalIntro: "Apps that act as you, such as a claude.ai custom connector.",
    loadingShape: "content"
  }
} as const satisfies Record<string, WorkspacePage>;

export type WorkspacePagePath = keyof typeof workspacePages;

/** The navigation: its sections, and the pages of each in their order. */
export const workspaceNavSections: readonly { label: string; pages: readonly WorkspacePagePath[] }[] = [
  {
    label: "Inventory",
    pages: ["parts", "designs", "builds", "locations", "stock-value", "low-stock"]
  },
  {
    label: "Purchases",
    pages: ["shopping-lists", "purchase-orders"]
  },
  {
    label: "Configuration",
    pages: [
      "organizations",
      "part-categories",
      "attributes",
      "units",
      "settings/general",
      "settings/members",
      "settings/integrations",
      "settings/ordering",
      "settings/inventory",
      "settings/stock-integrity",
      "settings/display",
      "settings/api-tokens",
      "settings/connected-apps"
    ]
  }
];

/** The page at a path below `/w/<slug>/`, given as its segments; null when no page is there. */
export function findWorkspacePage(segments: readonly string[]): WorkspacePage | null {
  const path = segments.join("/");

  return Object.hasOwn(workspacePages, path) ? workspacePages[path as WorkspacePagePath] : null;
}
