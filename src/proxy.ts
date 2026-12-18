import { getSessionCookie } from "better-auth/cookies";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import {
  getLastWorkspaceCookieOptions,
  LAST_WORKSPACE_COOKIE_NAME
} from "@/lib/lastWorkspaceCookie";
import { isExternalIdentity } from "@/server/auth/identitySource";
import { isSignInPath } from "@/server/auth/returnPath";

export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // External identity mode (ADR 0045 § 5): a page visit without a session goes to the provider
  // through `/sign-in`, and comes back to the page that was asked for. A session cookie that turns
  // out to be stale is still refused by the page itself, which signs in again to the landing page.
  if (
    isExternalIdentity() &&
    request.method === "GET" &&
    !isSignInPath(pathname) &&
    !getSessionCookie(request)
  ) {
    const signIn = new URL("/sign-in", request.url);
    signIn.searchParams.set("next", `${pathname}${request.nextUrl.search}`);
    return NextResponse.redirect(signIn);
  }

  const response = NextResponse.next();
  const workspaceSlug = getWorkspaceSlugFromPath(pathname);

  if (workspaceSlug) {
    response.cookies.set(
      LAST_WORKSPACE_COOKIE_NAME,
      workspaceSlug,
      getLastWorkspaceCookieOptions()
    );
  }

  return response;
}

export const config = {
  // Pages only: the API, the sign-in library, Next.js assets and the files served at the root
  // (icons, the manifest, `.well-known`) are never sent to sign in.
  matcher: "/((?!api/|_next/|\\.well-known/|oauth/|favicon\\.ico|icon\\.svg|apple-icon\\.png|manifest\\.webmanifest).*)"
};

function getWorkspaceSlugFromPath(pathname: string) {
  const [, routeSegment, slugSegment] = pathname.split("/");

  if (routeSegment !== "w" || !slugSegment) {
    return "";
  }

  try {
    return decodeURIComponent(slugSegment);
  } catch {
    return "";
  }
}
