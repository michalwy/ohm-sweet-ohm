/**
 * Where a sign-in through the external provider returns to (ADR 0045 § 5): the page that was asked
 * for, when it is a path of this installation, never another site and never a page that would send
 * the browser to the provider again. Anything else is dropped, so it cannot be an open redirect or
 * a loop. Pure.
 */
export function safeReturnPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 2000) {
    return null;
  }

  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\u0000-\u001f\u007f]/.test(value)) {
    return null;
  }

  let url: URL;

  try {
    url = new URL(value, "http://return.invalid");
  } catch {
    return null;
  }

  if (url.origin !== "http://return.invalid") {
    return null;
  }

  // Judged as it is given back: reading an address takes its `.` and `..` segments out.
  if (url.pathname.startsWith("//") || isSignInPath(url.pathname) || url.pathname.startsWith("/api/")) {
    return null;
  }

  return `${url.pathname}${url.search}`;
}

/** The pages of signing in and out themselves. */
export function isSignInPath(pathname: string): boolean {
  return (
    pathname === "/sign-in" ||
    pathname.startsWith("/sign-in/") ||
    pathname === "/signed-out" ||
    pathname === "/sign-up" ||
    pathname.startsWith("/sign-up/")
  );
}
