import { BROWSER_ERRORS_PATH, BROWSER_FILE, type BrowserErrorBody } from "@/lib/browserErrorForm";
import { PAGE_BUILD } from "@/lib/pageBuild";
import { pageRouteOf } from "@/lib/pageRoutes";
import { CALL, callsOf, describeWith, MAX_PLACES, type Place } from "@/server/telemetry/errorReport";

/**
 * Unexpected errors of a signed-in person's browser, sent to this installation's own server, which holds
 * them again and passes them on (#658, ADR 0054). **Only where the installation reports errors**: otherwise
 * nothing turns this on, and the server takes nothing.
 *
 * No cookie, no storage, no script of anybody else. An error without a place in the app's own scripts is
 * not reported: it is a browser extension's or another site's.
 */

/**
 * The pages that only somebody who is signed in sees. Reporting stays on until the page loads again, so
 * after signing out this is what keeps it quiet.
 */
const SIGNED_IN_PAGE = /^\/(?:w|workspaces|admin|feedback)(?:\/|$)/;

/** An error that comes back at every step is reported once, and one page reports no more than this. */
const MAX_A_PAGE = 5;

export type BrowserErrorsWindow = {
  location: { origin: string; pathname: string };
  addEventListener(type: "error", listener: (event: { error: unknown }) => void): void;
  addEventListener(type: "unhandledrejection", listener: (event: { reason: unknown }) => void): void;
  fetch(path: string, init: RequestInit): Promise<{ ok: boolean }>;
};

export function createBrowserErrors(page: () => BrowserErrorsWindow) {
  let isOn = false;
  let isRefused = false;
  const reported = new Set<string>();

  function report(error: unknown, isFromOurPage = false) {
    if (!isOn || isRefused) {
      return;
    }

    try {
      const { location } = page();
      const route = pageRouteOf(location.pathname);
      const errors = describeBrowserError(error, location.origin);
      const isOurs = isFromOurPage || errors.some(({ places }) => places.length > 0);

      if (!SIGNED_IN_PAGE.test(route) || !isOurs || isCancelled(error)) {
        return;
      }

      const text = JSON.stringify({ build: PAGE_BUILD, route, errors } satisfies BrowserErrorBody);

      if (reported.has(text) || reported.size >= MAX_A_PAGE) {
        return;
      }

      reported.add(text);
      const request: RequestInit = {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: text,
        credentials: "same-origin",
        cache: "no-store",
        // Also when the person leaves the page at once.
        keepalive: true
      };

      page()
        .fetch(BROWSER_ERRORS_PATH, request)
        .then(
          ({ ok }) => {
            // Signed out, switched off since, or too many: it would say the same to the next one.
            if (!ok) isRefused = true;
          },
          () => undefined
        );
    } catch {
      // Reporting never breaks a page.
    }
  }

  return {
    /** Called by the pages of signed-in people, where the installation reports errors. */
    turnOn() {
      if (isOn) {
        return;
      }

      isOn = true;
      page().addEventListener("error", ({ error }) => report(error));
      page().addEventListener("unhandledrejection", ({ reason }) => report(reason));
    },

    /** An error that broke the page: React catches it, so the window never hears of it. */
    pageBroke(error: Error & { digest?: string }) {
      // One with a digest is the server's, which reported it itself.
      if (!error.digest) report(error, true);
    }
  };
}

export const browserErrors = createBrowserErrors(() => window as unknown as BrowserErrorsWindow);

/** A request given up because the person went on. */
function isCancelled(error: unknown) {
  return error instanceof Error && error.name === "AbortError";
}

export function describeBrowserError(error: unknown, origin: string): BrowserErrorBody["errors"] {
  let current = error;

  return describeWith(error, (one) => browserPlaces(one, origin)).map(({ type, code, message, places }) => {
    const reactCode = reactErrorCode(current);
    current = current instanceof Error ? current.cause : undefined;

    return { type, code: code ?? reactCode, message, places };
  });
}

/** React's errors in a production build are numbers, in a sentence that can also hold values. */
function reactErrorCode(error: unknown) {
  const number = error instanceof Error ? /^Minified React error #(\d{1,4});/.exec(error.message)?.[1] : undefined;

  return number === undefined ? null : `react-${number}`;
}

const CALL_WITHOUT_AT = /^[^@]*@(.+):(\d+):(\d+)$/;

/** The calls in the app's own scripts. Function names are shortened ones there, so they are left out. */
function browserPlaces(error: Error, origin: string): Place[] {
  const stack = typeof error.stack === "string" ? error.stack : "";
  const calls = /^\s+at /m.test(stack)
    ? callsOf(error).map((line) => CALL.exec(line)?.slice(2))
    : // Firefox and Safari write the calls only, `name@address:line:column`. What begins with a name and a
      // message is Chrome's without a call.
      /^[\w$.-]+(?:: |\n|$)/.test(stack)
      ? []
      : stack.split("\n").map((line) => CALL_WITHOUT_AT.exec(line)?.slice(1));

  return calls
    .flatMap((call) => {
      const [address = "", line, column] = call ?? [];
      const file = address.startsWith(`${origin}/`) ? address.slice(origin.length + 1).replace(/\?.*$/, "") : "";

      return BROWSER_FILE.test(file) ? [{ file, line: Number(line), column: Number(column) }] : [];
    })
    .slice(0, MAX_PLACES);
}
