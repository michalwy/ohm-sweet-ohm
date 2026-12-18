import "./nextRuntime";

import { createRequire } from "node:module";

/**
 * Calls a server action as the browser would, with a request's cookies (#551).
 *
 * A server action reads the session through `headers()` from `next/headers`, which works only inside
 * the request scope Next.js opens for each request. This opens the same two scopes — the work store
 * and a `request` work unit in its `action` phase — around the call, from Next.js's own store
 * factory, so the action runs its real code: the session, the workspace slug, the permission check.
 * `revalidatePath` is recorded in the store and goes nowhere.
 *
 * The test file imports `nextRuntime.ts` first, so that Next.js's storages are real ones.
 */

const load = createRequire(import.meta.url);

type Storage = { run<T>(store: unknown, callback: () => T): T };

const { workAsyncStorage } = load("next/dist/server/app-render/work-async-storage.external") as {
  workAsyncStorage: Storage;
};
const { workUnitAsyncStorage } = load("next/dist/server/app-render/work-unit-async-storage.external") as {
  workUnitAsyncStorage: Storage;
};
const { createRequestStoreForAPI } = load("next/dist/server/async-storage/request-store") as {
  createRequestStoreForAPI: (...args: unknown[]) => unknown;
};

export function runInRequest<T>(cookie: string, action: () => Promise<T>): Promise<T> {
  const request = { headers: new Headers({ cookie }) };
  const requestStore = createRequestStoreForAPI(
    request,
    new URL("http://localhost/isolation"),
    [],
    undefined,
    undefined,
    undefined
  );
  const workStore = {
    page: "/isolation",
    route: "/isolation",
    forceStatic: false,
    dynamicShouldError: false,
    isStaticGeneration: false,
    // revalidatePath needs a cache to exist; it only records the path in the store.
    incrementalCache: {},
    pendingRevalidatedTags: [],
    pendingRevalidates: {},
    pendingRevalidateWrites: []
  };

  return workAsyncStorage.run(workStore, () => workUnitAsyncStorage.run(requestStore, action));
}
