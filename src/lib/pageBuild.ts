/**
 * Which build this code is from: in the browser the page's, on the server the one that answers
 * (`next.config.mjs` writes it into both; empty outside a build).
 */
export const PAGE_BUILD = process.env.OSO_BUILD_ID ?? "";

/** What a save answers to a page of another build, before it does anything. */
export const PAGE_TOO_OLD = "page-too-old";

/**
 * Whether the page that asks is of the build that answers. **An action whose answer is shown only once asks
 * this before it makes anything** (#688, ADR 0051): after such a call a page of another build may load again
 * in full, and what it was to show is gone.
 */
export function isPageOfThisBuild(pageBuild: unknown) {
  return pageBuild === PAGE_BUILD;
}
