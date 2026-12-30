# Telemetry

Reports of unexpected errors, of the server and of signed-in people's browsers, to an address the
installation configures (#657, #658). The decision and its reasons:
[ADR 0054](../decisions/0054-telemetry.md). The code: `src/server/telemetry/`.

- **An installation that somebody runs themselves never sends anything to us** (the owner, 2026-12-25). No
  default address, and **no address or token of a provider anywhere in this repository**, also not in an
  example, a comment or a test. `tests/unit/telemetryOff.test.ts` reads every file.
- **While it is not configured, the app shows nothing about it**: no switch, no text that says data is
  collected.
- **Never in what is sent**: names, addresses, titles, anything typed, file names, links, tokens, prices and
  other amounts, identifiers of people or things, also not hashed. The list of what a report holds is closed
  (ADR 0054 § 2): a new field is the owner's decision.
- **Call `reportError(error)` beside every `console.error` of an unexpected error object.** With
  `{ route }` when the caller knows the pattern of its route; otherwise it is found: the page of a server
  action, the endpoint of the REST API, `/api/mcp`. Not for a domain code.
- **A background job is served with `workJobs`** (`src/server/jobs/jobQueue.ts`), which reports what the
  handler throws.
- **A layout of pages that only signed-in people see draws `<BrowserErrorsReporter />`**, and its part of the
  address stands in `SIGNED_IN_PAGE` (`src/app/browser-errors.ts`). A page that others can open never does.
- **What a browser sends is never believed**: a new field is held to its form in
  `src/server/telemetry/browserErrors.ts`, whatever the page did with it.
- **A message is reported only from the list in `knownMessages.ts`**, which takes only sentences written out
  whole in the code that throws them.
- **A new page goes into `PAGE_ROUTES`** (`src/lib/pageRoutes.ts`), unless `workspacePages` has it.
- The code must stay loadable by the worker and by unit tests: no Prisma and no `server-only` in it (`browserErrors.ts` is
  the web process's alone).
- Never say of it that it is anonymous.
