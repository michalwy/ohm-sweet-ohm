import { unstable_isUnrecognizedActionError } from "next/navigation";

/**
 * What an open page does when OSO is updated under it, and when a call gets no answer (#676, ADR
 * 0051). The rules are here, without a browser; `page-renewal-provider.tsx` connects them to one.
 */

/** A person who was away at least this long comes back to a renewed page. */
export const AWAY_BEFORE_RENEWAL_MS = 5 * 60_000;
/** While two versions answer in turn, a page must not reload over and over. */
export const PAUSE_BETWEEN_RELOADS_MS = 60_000;

/**
 * - `page-too-old`: the server does not know the action the page asked for, and ran nothing.
 * - `refused`: the server answered; the call failed there.
 * - `no-answer`: anything else: no connection, or a page of the proxy in front while no copy of the
 *   app was up. Whether the call was run is unknown.
 */
export type CallFailure = "page-too-old" | "refused" | "no-answer";

/** Domain errors are codes (`build-not-fully-allocated`), which is what the server's answer holds. */
export function isErrorCode(text: string) {
  return /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(text);
}

export function callFailure(error: unknown): CallFailure {
  if (unstable_isUnrecognizedActionError(error)) {
    return "page-too-old";
  }

  if (error instanceof Error && ("digest" in error || isErrorCode(error.message))) {
    return "refused";
  }

  return "no-answer";
}

/**
 * A read is repeated: for about half a minute without an answer, which covers an update; else for 7
 * seconds. A save never is: it may have been run, and one button can stand for several calls.
 */
export function shouldRepeatRead(failures: number, error: unknown) {
  return failures < (callFailure(error) === "no-answer" ? 6 : 3);
}

export function repeatDelay(failures: number) {
  return Math.min(1000 * 2 ** failures, 8000);
}

export type PageNotice = "page-too-old" | "no-answer" | "save-refused";

export type PageRenewalEnvironment = {
  /** The build this page was made by; empty when it is not known (development). */
  pageBuild: string;
  /** The build that answers now. May throw. */
  serverBuild: () => Promise<string>;
  now: () => number;
  /**
   * Something would be lost by a reload: typed text, an open dialog, a save on its way, a secret shown once.
   * What is typed in `except` does not count.
   */
  hasWork: (except?: Element | null) => boolean;
  lastReload: () => number | null;
  reload: () => void;
  notify: (notice: PageNotice) => void;
};

export function createPageRenewal(environment: PageRenewalEnvironment) {
  let awaySince: number | null = null;
  let usedSinceReturn = false;

  async function isUpdated() {
    if (!environment.pageBuild) {
      return false;
    }

    try {
      const build = await environment.serverBuild();
      return build !== "" && build !== environment.pageBuild;
    } catch {
      return false;
    }
  }

  function reload() {
    const last = environment.lastReload();

    if (last !== null && environment.now() - last < PAUSE_BETWEEN_RELOADS_MS) {
      return false;
    }

    environment.reload();
    return true;
  }

  return {
    /** The person left the page: another tab, another window. */
    left() {
      awaySince ??= environment.now();
    },

    /** The person is back. Renews the page if they were away for a while and touch nothing meanwhile. */
    async returned() {
      const since = awaySince;
      awaySince = null;

      if (since === null || environment.now() - since < AWAY_BEFORE_RENEWAL_MS) {
        return;
      }

      usedSinceReturn = false;

      if ((await isUpdated()) && !usedSinceReturn && !environment.hasWork()) {
        reload();
      }
    },

    /** A key or a click: the person works on the page. */
    used() {
      usedSinceReturn = true;
    },

    /** A read was refused because the page is too old. Nothing is lost by a reload unless it holds work. */
    async readRefused() {
      if ((await isUpdated()) && (environment.hasWork() || !reload())) {
        environment.notify("page-too-old");
      }
    },

    /**
     * A save failed for good. Never reloads: the person has to see that it was not done.
     * `isShown` says that the screen shows a message of its own.
     */
    saveFailed(error: unknown, isShown: boolean) {
      const failure = callFailure(error);

      if (failure === "page-too-old") {
        environment.notify("page-too-old");
      } else if (!isShown) {
        environment.notify(failure === "refused" ? "save-refused" : "no-answer");
      }
    },

    /** A save was refused, before it did anything, because the page is of another build. */
    saveRefusedAsTooOld() {
      environment.notify("page-too-old");
    },

    /**
     * Before a save that brings the page up to date: whether that would take away what another part of the
     * page shows only once or holds typed (#700). It says so then, and the save is not to be done.
     * `form` is the one being saved: what it holds is on its way.
     */
    async holdsBackSave(form: Element | null = null) {
      if (!environment.hasWork(form) || !(await isUpdated())) {
        return false;
      }

      environment.notify("page-too-old");
      return true;
    },

    /** The page itself broke, so it holds nothing to lose. True when it is being renewed. */
    async broke() {
      return (await isUpdated()) && reload();
    }
  };
}

export type PageRenewal = ReturnType<typeof createPageRenewal>;
