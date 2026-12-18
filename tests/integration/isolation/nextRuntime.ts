import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Next.js creates its async-local storages (the request scope that `headers()` reads) when its
 * modules first load, and only when the runtime offers `AsyncLocalStorage` globally, as its own
 * server sets up. A test that calls server actions imports this module **before anything else**,
 * so that every Next.js module the app's code loads afterwards gets real storages
 * (`requestScope.ts`).
 */
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;
