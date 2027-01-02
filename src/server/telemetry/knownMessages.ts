/**
 * The messages an error report may carry (#657, ADR 0054): each is a fixed sentence of ours, of Node.js or
 * of a library, and holds no value. **Only an error whose whole message is one of these is reported with
 * it**; any other goes without, because a message can repeat what somebody typed.
 *
 * Add a sentence only when it is written out whole in the code that throws it. One with a part filled
 * in, even a name, an id or a number, never goes here.
 */
export const KNOWN_ERROR_MESSAGES: ReadonlySet<string> = new Set([
  // Ours
  "A registered client has an id.",
  "A scoped handle runs a transaction from a function, not from a list of queries.",
  "A database handle needs a value for oso.workspace_id.",
  "A database handle needs a value for oso.user_id.",
  "An MCP request reached the server without an authenticated caller.",
  "discovery does not match the configured issuer",
  "discovery names no usable jwks_uri",
  "usePageRenewal needs the PageRenewalProvider above it",
  "useWorkspaceSlug must be used within a WorkspaceProvider",
  "Stored files could not be deleted after many tries.",
  "Unusually many stored files have no record; none was deleted.",
  "The file store did not answer as it should.",
  "An object of a file was given up before the file was stored.",
  "A stored file has no object.",
  "The installation has no identifier for its file store.",
  "Not a name of a stored object.",
  // The connection to the database (pg)
  "Connection terminated",
  "Connection terminated unexpectedly",
  "Connection terminated due to connection timeout",
  "timeout exceeded when trying to connect",
  "Client has encountered a connection error and is not queryable",
  "Cannot use a pool after calling end on the pool",
  // Node.js and the browser
  "fetch failed",
  "terminated",
  "aborted",
  "socket hang up",
  "other side closed",
  "This operation was aborted",
  "The operation was aborted due to timeout",
  "Body is unusable: Body has already been read",
  "Unexpected end of JSON input",
  "Maximum call stack size exceeded",
  "Invalid array length",
  "Invalid string length",
  "Invalid time value",
  "Reduce of empty array with no initial value",
  "Division by zero",
  "Failed to fetch",
  "Load failed",
  "NetworkError when attempting to fetch resource.",
  "ResizeObserver loop completed with undelivered notifications."
]);
