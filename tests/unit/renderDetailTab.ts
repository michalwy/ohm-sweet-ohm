import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import "./withoutServerActions";

import { WorkspaceProvider } from "@/app/workspace-context";

// For the tests of a details panel's tabs: the page around them, and what their queries give.

export const loaded = <Data>(data: Data) => ({ data, isLoading: false, isError: false });
export const loading = { data: undefined, isLoading: true, isError: false };
export const failed = { data: undefined, isLoading: false, isError: true };

/** Every text is its own key, so a test names what it looks for without the page's words. */
export const keysAsCopy = <Copy extends object>(nested: string[] = []) =>
  new Proxy({} as Copy, {
    get: (_, key) =>
      nested.includes(String(key)) ? new Proxy({}, { get: (_target, name) => name }) : key
  });

/** `client` is for a test that says what was read already. */
export function renderDetailTab(content: ReactNode, client = new QueryClient()) {
  const workspace = { workspaceSlug: "bench", children: content };
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(WorkspaceProvider, workspace))
  );
}

/**
 * The page without what arranges its lists (#30): the sorting in their headings and the choice of columns. What is
 * left is what a test means by "nothing else can be pressed here"; `innerList.test.ts` looks at the rest.
 */
export const withoutListControls = (html: string) =>
  html.replace(/<table data-inner-list[^>]*>.*?<\/thead>/g, (heading) =>
    heading.replace(/<button[^>]*aria-label="Configure list: [^>]*>.*?<\/button>/, "").replace(/<\/?button[^>]*>/g, "")
  );
