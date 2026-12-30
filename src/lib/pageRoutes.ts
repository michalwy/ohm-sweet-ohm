import { workspacePages } from "@/app/workspace-pages";

/**
 * The app's pages as patterns, for what may say on which page something happened but not whose or which
 * record (#657): `/w/[workspaceSlug]/parts`. `tests/unit/pageRoutes.test.ts` holds the list to the pages
 * there are. A page of a workspace comes from `workspacePages`.
 */
export const PAGE_ROUTES: readonly string[] = [
  "/",
  "/admin",
  "/admin/feedback",
  "/admin/feedback/[feedbackId]",
  "/admin/users/[userId]",
  "/admin/workspaces",
  "/admin/workspaces/[workspaceId]",
  "/feedback",
  "/feedback/[feedbackId]",
  "/join/[token]",
  "/oauth/authorize",
  "/sign-in",
  "/sign-in/refused",
  "/sign-up",
  "/signed-out",
  "/workspaces",
  "/workspaces/new",
  "/w/[workspaceSlug]",
  "/w/[workspaceSlug]/builds/[buildId]/assembly-list",
  "/w/[workspaceSlug]/builds/[buildId]/pick-list",
  ...Object.keys(workspacePages).map((page) => `/w/[workspaceSlug]/${page}`)
];

/** What a path that is no page of the app is called. */
export const OTHER_ROUTE = "other";

const patterns = PAGE_ROUTES.map((route) => ({ route, parts: route.split("/") }));

/** The pattern of the page at a path; `other` for a path without one. */
export function pageRouteOf(pathname: string): string {
  const parts = (pathname.replace(/\/+$/, "") || "/").split("/");
  // A page with a fixed name wins over one that takes any name there, as in the router.
  const matching = patterns
    .filter(
      (pattern) =>
        pattern.parts.length === parts.length &&
        pattern.parts.every((part, index) => part === parts[index] || (part.startsWith("[") && parts[index] !== ""))
    )
    .sort((a, b) => a.route.split("[").length - b.route.split("[").length);

  return matching[0]?.route ?? OTHER_ROUTE;
}

/**
 * The pattern of a route as Next.js names it, which is the path of its file:
 * `/w/[workspaceSlug]/(shell)/parts/page`.
 */
export function routePattern(routePath: string): string {
  const route = routePath.replace(/\/\([^/]+\)/g, "").replace(/\/(?:page|route)$/, "") || "/";

  return PAGE_ROUTES.includes(route) || /^\/(?:api|\.well-known|sign-in|admin)\/[\w.[\]/-]{1,150}$/.test(route)
    ? route
    : OTHER_ROUTE;
}
