import { getSessionCookie } from "better-auth/cookies";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import {
  getLastWorkspaceCookieOptions,
  LAST_WORKSPACE_COOKIE_NAME
} from "@/lib/lastWorkspaceCookie";
import { getExternalIdentityConfig, isExternalIdentity } from "@/server/auth/identitySource";
import { isSignInPath } from "@/server/auth/returnPath";
import {
  WORKSPACE_GRANT_COOKIE,
  WORKSPACE_GRANT_PATH,
  workspaceGrantCookieMaxAge
} from "@/server/auth/workspaceGrantPolicy";

export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // External identity mode (ADR 0045 § 6): a workspace creation grant arrives in the address. It is
  // moved into a cookie scripts cannot read, which ends with the grant, and out of the address bar;
  // a person who is not signed in goes through sign-in first, where the cookie is their ground for
  // admission, and comes back to the creation page.
  if (
    isExternalIdentity() &&
    request.method === "GET" &&
    pathname === WORKSPACE_GRANT_PATH &&
    request.nextUrl.searchParams.has("grant")
  ) {
    return storeWorkspaceGrant(request);
  }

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

  // Never on a server action (a POST): Next.js takes a cookie in its answer, also one set here, for a change of the
  // page and draws it anew after every read, and a page from before an update then loads again in full (#702).
  if (workspaceSlug && request.method === "GET") {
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

function storeWorkspaceGrant(request: NextRequest) {
  const grant = request.nextUrl.searchParams.get("grant") ?? "";
  const target = getSessionCookie(request)
    ? new URL(WORKSPACE_GRANT_PATH, request.url)
    : new URL(`/sign-in?next=${encodeURIComponent(WORKSPACE_GRANT_PATH)}`, request.url);
  const response = NextResponse.redirect(target);

  response.headers.set("cache-control", "no-store");

  if (grant !== "") {
    response.cookies.set(WORKSPACE_GRANT_COOKIE, grant, {
      httpOnly: true,
      sameSite: "lax",
      // Behind a proxy that ends TLS the request itself is plain http: the public address decides.
      secure: getExternalIdentityConfig()?.publicUrl.startsWith("https:") ?? false,
      path: "/",
      maxAge: workspaceGrantCookieMaxAge(grant, Math.floor(Date.now() / 1000))
    });
  }

  return response;
}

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
