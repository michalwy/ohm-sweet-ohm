import Module from "node:module";

// Import this before a client component that imports server actions, to render it in a unit test: the
// actions then are empty modules, so that neither `server-only` nor the database client is loaded.
// Nothing calls them, because `renderToStaticMarkup` runs no effects and no queries.

const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const load = loader._load;

loader._load = function loadWithoutServer(request, ...rest) {
  return request === "server-only" || request.startsWith("@/server/") ? {} : load.call(this, request, ...rest);
};
