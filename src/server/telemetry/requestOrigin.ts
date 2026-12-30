import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Which address a request came in by, for what telemetry says about it (#657, #659). The adapters of the REST API
 * and of MCP set it around a call; without it the request is one of the web app.
 */
export type RequestOrigin = {
  /** By which address, not who called. */
  surface: Exclude<Surface, "app">;
  /** The route as a pattern, never the real path. Asked for only when something is reported. */
  route: () => string | Promise<string>;
};

/** How something was done: in the web app, through MCP or through the REST API. */
export type Surface = "app" | "mcp" | "api";

/** On `globalThis`: a production build loads this module more than once (`db/prisma.ts`). */
const shared = globalThis as unknown as { osoRequestOrigin?: AsyncLocalStorage<RequestOrigin> };
const storage = (shared.osoRequestOrigin ??= new AsyncLocalStorage<RequestOrigin>());

export function withRequestOrigin<T>(origin: RequestOrigin, run: () => T): T {
  return storage.run(origin, run);
}

export function getRequestOrigin(): RequestOrigin | undefined {
  return storage.getStore();
}
