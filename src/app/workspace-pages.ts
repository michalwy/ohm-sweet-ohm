import type { NavIconName } from "@/app/nav-icons";
import type { PermissionKey } from "@/server/access-control/permissions";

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
  /** Its icon: all that is left of the link when the sidebar is collapsed (#76). */
  icon: NavIconName;
  title: string;
  intro: string;
  /** The intro in external identity mode, where the provider manages what the page is about (ADR 0045). */
  externalIntro?: string;
  loadingShape: WorkspacePageLoadingShape;
  /** Without this right there is no such page: no link, no heading, and the page itself says "not found" (#894). */
  permission?: PermissionKey;
};

export const workspacePages = {
  parts: {
    label: "Parts",
    icon: "cpu-chip",
    title: "Parts",
    intro: "Parts in this workspace.",
    loadingShape: "list"
  },
  designs: {
    label: "Designs",
    icon: "clipboard-list",
    title: "Designs",
    intro: "Designs represent recipes for building parts in-house.",
    loadingShape: "list"
  },
  builds: {
    label: "Builds",
    icon: "wrench-screwdriver",
    title: "Builds",
    intro: "Builds are production runs of a design revision that consume stock and produce the output part.",
    loadingShape: "list"
  },
  locations: {
    label: "Storage Locations",
    icon: "archive-box",
    title: "Storage locations",
    intro: "Manage the location tree used to track inventory balances.",
    loadingShape: "list"
  },
  equipment: {
    label: "Equipment",
    icon: "presentation-chart-line",
    title: "Equipment",
    intro: "Meters, tools and their accessories: what there is, where it lies, who has it and how long its warranty lasts.",
    loadingShape: "list",
    permission: "equipment:read"
  },
  "stock-value": {
    label: "Stock Value",
    icon: "banknotes",
    title: "Stock value",
    intro:
      "What the stock on hand is worth: on-hand quantity × average net cost, in the workspace's primary currency.",
    loadingShape: "content"
  },
  "low-stock": {
    label: "Low Stock",
    icon: "arrow-trending-down",
    title: "Low stock",
    intro:
      "Parts whose stock plus what is on order is below their minimum. The gap is what is missing: minimum − in stock − on order.",
    loadingShape: "content"
  },
  "shopping-lists": {
    label: "Shopping Lists",
    icon: "shopping-cart",
    title: "Shopping Lists",
    intro: "Informal lists of parts you want to buy.",
    loadingShape: "list"
  },
  "purchase-orders": {
    label: "Purchase Orders",
    icon: "truck",
    title: "Purchase Orders",
    intro: "Formal orders sent to a supplier.",
    loadingShape: "list"
  },
  organizations: {
    label: "Organizations",
    icon: "building",
    title: "Organizations",
    intro: "Manufacturers, suppliers, and other organizations you work with.",
    loadingShape: "list"
  },
  "part-categories": {
    label: "Part categories",
    icon: "folder",
    title: "Part categories",
    intro: "Manage the category tree used to organize electronic parts.",
    loadingShape: "list"
  },
  attributes: {
    label: "Attributes",
    icon: "tag",
    title: "Attributes",
    intro: "Manage the workspace dictionary of typed attributes used by part categories.",
    loadingShape: "list"
  },
  units: {
    label: "Units",
    icon: "scale",
    title: "Units",
    intro: "Manage workspace units used by parts and inventory quantities.",
    loadingShape: "list"
  },
  "settings/general": {
    label: "General",
    icon: "adjustments",
    title: "General",
    intro: "Workspace name, URL, archive, and reset options.",
    loadingShape: "content"
  },
  "settings/members": {
    label: "Members",
    icon: "users",
    title: "Members",
    intro: "Who belongs to this workspace, what each person may do, and who is invited.",
    loadingShape: "content"
  },
  "settings/integrations": {
    label: "Integrations",
    icon: "link",
    title: "Integrations",
    intro: "Configure workspace-level integrations used by the parts workflow.",
    loadingShape: "content"
  },
  "settings/ordering": {
    label: "Ordering",
    icon: "receipt-percent",
    title: "Ordering defaults",
    intro: "Set default price entry mode and tax rate applied to new purchase orders.",
    loadingShape: "content"
  },
  "settings/inventory": {
    label: "Inventory",
    icon: "inbox-stack",
    title: "Inventory defaults",
    intro: "Set the default storage location used for parts that have no default location of their own.",
    loadingShape: "content"
  },
  "settings/stock-integrity": {
    label: "Stock integrity",
    icon: "shield-check",
    title: "Stock integrity",
    intro:
      "Each stored stock quantity of this workspace next to the value recomputed from what it comes from. Only the rows that differ are listed; nothing here changes any data.",
    loadingShape: "content"
  },
  "settings/display": {
    label: "Display",
    icon: "eye",
    title: "Display",
    intro: "Personal preferences for how dates and times are shown to you.",
    loadingShape: "content"
  },
  "settings/api-tokens": {
    label: "API tokens",
    icon: "key",
    title: "API tokens",
    intro:
      "Personal tokens that let scripts, the REST API and MCP clients act as you, in the workspaces you choose.",
    externalIntro: "Tokens that let scripts, the REST API and MCP clients act as you.",
    loadingShape: "content"
  },
  "settings/connected-apps": {
    label: "Connected apps",
    icon: "puzzle-piece",
    title: "Connected apps",
    intro:
      "Apps you connected through OAuth, such as a claude.ai custom connector. Each acts as you, in the workspaces you chose, with the access you approved. To change them, connect the app again.",
    externalIntro: "Apps that act as you, such as a claude.ai custom connector.",
    loadingShape: "content"
  }
} as const satisfies Record<string, WorkspacePage>;

export type WorkspacePagePath = keyof typeof workspacePages;

export type WorkspaceNavGroup = { label: string; pages: readonly WorkspacePagePath[] };

/** The sidebar: its groups, and the pages of each in their order (#75). */
export const workspaceNavGroups: readonly WorkspaceNavGroup[] = [
  {
    label: "Inventory",
    pages: ["parts", "locations", "equipment", "low-stock", "stock-value"]
  },
  {
    label: "Production",
    pages: ["designs", "builds"]
  },
  {
    label: "Purchases",
    pages: ["shopping-lists", "purchase-orders", "organizations"]
  },
  {
    label: "Dictionaries",
    pages: ["part-categories", "attributes", "units"]
  }
];

/**
 * The settings, behind the sidebar's one "Settings" link and listed beside every settings page: the
 * workspace's own, and those of the person who is signed in (#75).
 */
export const workspaceSettingsGroups: readonly WorkspaceNavGroup[] = [
  {
    label: "Workspace",
    pages: [
      "settings/general",
      "settings/members",
      "settings/integrations",
      "settings/ordering",
      "settings/inventory",
      "settings/stock-integrity"
    ]
  },
  {
    label: "Personal",
    pages: ["settings/display", "settings/api-tokens", "settings/connected-apps"]
  }
];

/** Where the sidebar's "Settings" link leads. */
export const SETTINGS_ENTRY_PATH: WorkspacePagePath = "settings/general";

/** Whether the page at these segments is one of the settings. */
export function isSettingsPage(segments: readonly string[]): boolean {
  return segments[0] === "settings";
}

/** The pages that do not exist for somebody, by what they may do. */
export function getHiddenPages(may: (permission: PermissionKey) => boolean): WorkspacePagePath[] {
  return (Object.entries(workspacePages) as [WorkspacePagePath, WorkspacePage][])
    .filter(([, { permission }]) => permission && !may(permission))
    .map(([path]) => path);
}

/** The page at a path below `/w/<slug>/`, given as its segments; null when no page is there. */
export function findWorkspacePage(segments: readonly string[]): WorkspacePage | null {
  const path = segments.join("/");

  return Object.hasOwn(workspacePages, path) ? workspacePages[path as WorkspacePagePath] : null;
}
