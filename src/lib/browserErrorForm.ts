/**
 * What a page and its server agree on when a browser reports an error (#658, ADR 0054). The page fills it
 * in (`src/app/browser-errors.ts`), and the server holds every field again
 * (`src/server/telemetry/browserErrors.ts`).
 */

/** The installation's own address for it. A browser never sends anything anywhere else. */
export const BROWSER_ERRORS_PATH = "/api/browser-errors";

/** A script of the app as a browser names it, below the address of the installation. */
export const BROWSER_FILE = /^_next\/static\/chunks\/[\w~.-]{1,100}\.js$/;

export type BrowserErrorBody = {
  /** The build the page is from. */
  build: string;
  /** The pattern of the page. */
  route: string;
  /** The error and what caused it. */
  errors: {
    type: string;
    code: string | null;
    message: string | null;
    places: { file: string; line: number; column: number }[];
  }[];
};
