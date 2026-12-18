# Architecture Overview

## Current State

This repository contains a Next.js App Router application with TypeScript, Tailwind CSS, Prisma, PostgreSQL, Better Auth authentication, workspace routing, workspace-scoped access control, parts, part categories, attributes, units, storage locations, stock movements, supplier integration settings, shopping lists, and purchase orders.

The project is no longer only a scaffold. Core architecture now includes:

- Global users with workspace memberships.
- Workspace-scoped domain data using internal `workspaceId` values.
- Public workspace routes under `/w/[workspaceSlug]/...`.
- Permission-based server-side authorization with an `admin` wildcard permission.
- Prisma migrations for authentication, workspace access control, parts, categories, attributes, units, locations, inventory entries, supplier settings, and purchases workflow.
- Transaction-safe inventory stock validation for issue, transfer, and negative adjustment writes. Stock never goes below zero at a location; an issue or a negative adjustment takes only the location's balance net of the hard reservations started builds hold there, and `startBuild` (and reassigning a designator's source) checks each location the same way, net of other builds' reservations (#409). A refusal is `stock-reserved-by-build` (`StockReservedByBuildError`), whose details name the free quantity and the builds holding the rest; a transfer may take reserved stock and carries the reservations along.
- Storage-location lifecycle guard that blocks archiving locations with non-zero stock balances.
- Default locations (#39): a part's own default location, else the workspace's (`Workspace.defaultLocationId`, Settings → Inventory), is preselected when receiving a purchase order and as a build's output location; `src/lib/defaultLocation.ts` resolves it.
- Storage-location generator (#127): `src/lib/locationGenerator.ts` expands per-level counter definitions into a plan and matches it against existing locations by normalized sibling name; the dialog uses it for a live preview and `generateStorageLocations` (`src/server/inventory/locationMutations.ts`) re-runs it inside one transaction, reusing existing locations and inserting the new ones one level at a time (at most 1,000 per run).
- Part archiving (#410): `Part.isArchived` hides a part from the parts list, search and pickers (`getPartsListPage`'s archived filter, `active` by default); a pinned or by-id read still returns it. `InventoryEntry` and `PartLocationStock` RESTRICT deleting their part, so the database refuses deleting a part with stock or history; `deletePartForActor` refuses it first with `part-in-use` (`PartInUseError`, reason `stock-or-history` or `referenced`, both offering archiving).
- Adjustment reasons (#416): `InventoryEntry.adjustmentReason` (enum `InventoryAdjustmentReason`: `LOST`, `DAMAGED`, `FOUND`, `STOCK_TAKE`, `OTHER`, shared with the UI and the API schemas through `src/lib/adjustmentReasons.ts`) is set on every adjustment and on nothing else; `createInventoryEntryWithinTx` records `OTHER` when an adjustment gives none and refuses one on any other movement (`invalid-adjustment-reason`). The movement history (`getPartInventoryHistory`, `getPartInventoryHistoryPage`) filters by it. The migration gave existing adjustments `OTHER`.
- Stored per-location stock (ADR 0034, #378): `PartLocationStock` holds each part's balance per location, the sum of its `InventoryEntry` movements there, booked by `applyMovementToLocationStock` in the same transaction as every movement, so a stock check never reads the history. The movement history stays the record; the migration filled the table from it.
- Divisible parts (ADR 0036, #418): `Part.divisible` decides whether a part takes fractional quantities — in movements, receipts, BOM lines (`BomLineItem.quantityPerDesignator`), build allocations and reservations. It defaults from `Unit.allowsFraction` on create and is the part's own afterwards; it cannot be turned off while the part holds a fraction (`part-has-fractional-stock`). Quantities stay `Decimal` end to end (shortage analysis included); a fractional BOM line matches only divisible parts (`MatchSpec.requiresDivisible`).
- Large builds (#379): starting a build and assembling a unit write their rows in batches, in a number of statements that grows with neither the designators nor the parts (still one issue movement per assembled designator, ADR 0024). Transactions whose work grows with the input take a 30 s limit instead of Prisma's 5 s, and an action returns a fixed error code, never an internal error's text.
- Per-location stock read (`src/server/inventory/locationStock.ts`): non-zero balances per part at a location, optionally across its whole subtree, read from the stored `PartLocationStock` balances, and available = balance − hard reservations held at that location.
- Build units received one by one (`src/server/builds/builds.ts`, #419): `BuildUnitReceipt` (one row per received unit). A finished unit (every designator row assembled) is received by `receiveBuildUnits`, by the assembly of the last unit (every unit not received yet) or by `closeBuild`, each unit at the cost of its own consumed rows (units of equal cost share one receipt), lowering the output's `inProductionQty` by the units received. `closeBuild` releases the unassembled rows' reservations and the never-finished units' in-production count; cancel and the integrity report count received units out of in-production.
- Database stock rules (`src/server/db/stockRules.ts`, #381, ADR 0037): CHECK constraints keep every part quantity and each location's stock at or above zero and reserved at or below stock; the Prisma client (`src/server/db/prisma.ts`, a query extension) turns a violation into `stock-quantity-below-zero` or `stock-reserved-above-stock`. Number rules (#467) refuse a stored NaN in every quantity, price, amount and rate column (`value-not-a-number`) and add sign rules for movements, order and shopping list items, prices and costs (`movement-quantity-zero`, `quantity-not-positive`, `amount-below-zero`); they were added `NOT VALID`, so rows stored before them were not checked or rewritten. A write may not pass through a forbidden state between statements. A request the database aborts as a deadlock or serialization failure becomes `concurrent-change-try-again` (`src/server/db/retryableErrors.ts`, #463); requests that change several parts lock them in one statement, in id order, after the record they act on (`src/server/inventory/partLocks.ts`). `create_inventory_entry` and `receive_purchase_order_items` take an optional caller `requestId` (#469, ADR 0039): `bookOnce` (`src/server/db/appliedRequests.ts`) claims it in the booking's transaction (`AppliedRequest`), so a repeat books nothing and answers as the first; another request under the same id is `request-id-reused`. A movement records its source (#468, ADR 0038): the purchase order item a receipt received or the build that issued or produced it.
- Supplier price lists (`src/server/parts/supplierPrices.ts`, #421): `PartSupplierPrice` (one per part and supplier organization: currency, supplier SKU, `recordedAt`, `source` MANUAL / DIGIKEY / TME) with `PartSupplierPriceBreak` rows (`minQuantity`, `unitPrice` with 4 decimals). DigiKey's keyword-search answers are read for prices (`extractDigiKeyPrices`: the packaging variation whose breaks start lowest) and saved by `savePricesFromLookup` wherever OSO already searches (`supplierLookup.ts`, `lookupSupplierItem`). `refreshPartSupplierPrices` sends the same search for one part when it is opened or refreshed, guarded by `PartSupplierPriceCheck` (per supplier: not again within 24 hours, recorded before asking) and by `parts:write`. For TME (#483), whose search answers carry no prices, it sends the dialog's search and then `GET /products/data` with `scope[]=prices` (`fetchTmeProductPrices` in `tme.ts`) for the TME symbols equal to the part's catalog number, and saves them through `savePricesFromLookup`. The shopping list estimate (`src/server/shopping-lists/shoppingListEstimates.ts`) prices each open line at its break, at the last-ordered supplier if priced, else the cheapest, converts at the latest stored (else fetched) rate and names a cheaper supplier.
- Minimum stock and the low-stock list (`src/server/parts/lowStock.ts`, #415): `Part.minimumStock` (nullable) and `Part.lowStockGapQty`, a STORED generated column = `GREATEST(minimumStock − currentStock − onOrderQty, 0)`, null without a minimum, indexed with the workspace. A part is low when the gap is above 0; the low-stock list (Low Stock page, `GET /api/v1/parts/low-stock`, `list_low_stock_parts`), the parts list's `lowStockFilter` and "add the gap to a shopping list" all read that column, so they agree. Archived parts are left out.
- Stock value report (`src/server/inventory/stockValue.ts`, #413): read-only; value = on-hand quantity × `avgNetCostPrimary`, in the primary currency, totalled per part's primary category (direct, not rolled up) and per location from the stored `PartLocationStock` balances; totals are summed unrounded and rounded to 2 decimals once; parts with stock and no average cost are listed apart, never counted as zero. Served by the Stock Value page, `GET /api/v1/inventory/stock-value` and the `get_stock_value_report` MCP tool.
- Stock integrity report (#422, a workspace's since #547; `src/server/inventory/stockIntegrity.ts`): a read-only comparison of every stored stock quantity of a workspace with the value recomputed from its source, for the workspace's administrators. Served by Settings → Stock integrity, `GET /api/v1/inventory/stock-integrity` and the `get_stock_integrity_report` MCP tool.
- Stock-take (`src/server/inventory/stockTake.ts`, #417): a count of one assignable location's direct stock; preview computes recorded/counted/difference and the reservation held there per counted part; posting locks the counted parts in id order, recomputes under the lock and records one `STOCK_TAKE` adjustment per difference in one transaction, refusing the whole count (`stock-take-blocked`) when a line is below the reservation, a fraction of a non-divisible part or not a number. Parts not counted stay as recorded. Served by the Locations page's Stock-take dialog, `POST /api/v1/locations/{id}/stock-take` and the `post_stock_take` MCP tool.
- Purchases workflow: shopping lists (informal, no supplier, no status) and purchase orders (per-supplier, DRAFT → ORDERED → RECEIVED, or CLOSED / CANCELLED to end one early (#408), with automatic RECEIPT inventory entry on receive; a receipt may exceed the ordered quantity, and only the outstanding part leaves On order). A receive is one transaction for the whole delivery, its RECEIPT entries included, and validates every item before it writes; every status transition, receive and item change first locks the order row (`SELECT … FOR UPDATE`) and decides from what it reads under that lock, so overlapping requests on one order apply one after the other (#370).
- Purchase platform (#435, the owner, 2026-12-17): `PurchaseOrder.platform`, an optional free-text name of the marketplace a purchase went through, next to the seller in `supplierId` (not an organization, not on the supplier). Set on create and update and editable after a receipt; `getPurchaseOrders` filters on it ignoring case (`platformFilter`, the API's `platform`) and its search matches it; `getPurchaseOrderPlatforms` lists the names in use for the dialog's suggestions and the list filter. Indexed with the workspace.
- Movement costs (`src/server/inventory/entryMutations.ts`, #412, ADR 0015): a receipt or positive adjustment without a cost records the part's current average (`unitCostPrimary` set, `unitCost` null = taken from the average, `costFromAverage` in REST/MCP); a build's finished unit records Σ(row quantity × the part average recorded on the row when it was assembled, #525; the average at receipt for rows assembled before #525), in the primary currency, as its own cost (`getBuildUnitCostsWithinTx` in `src/server/builds/builds.ts`).
- Designs: workspace-scoped entities that represent build recipes. Each Design owns an output Part linked via `Design.outputPartId`; the output part is created under a per-workspace internal manufacturer organization (`Organization.isInternal = true`) that is hidden from user-facing queries. Designs maintain an immutable revision history (`DesignRevision`); revision notes are editable. Each revision holds a bill of materials of `BomLineItem` specs (designator range + derived quantity, a decimal `quantityPerDesignator` (ADR 0036, #418), optional category scope, optional pinned part) with `BomMatcher` attribute matchers; parts are resolved against live inventory by attribute comparison rather than fixed references (see ADR 0020).
- Builds: workspace-scoped production runs of a `DesignRevision` for a target quantity (see ADR 0021, ADR 0023, ADR 0024, ADR 0025). A `Build` freezes the revision's BOM into `BuildLineItem` snapshots; each line's editable allocation plan is a set of `BuildLineAllocation` entries (part + source location + quantity, possibly split across several parts). An entry's `sourceLocationId` may be null, meaning it plans against incoming stock (`onOrderQty`/`inProductionQty`) rather than on-hand stock (ADR 0025, #185) — such an entry always keeps its line from being start-ready. At `startBuild` the plan is distributed into `BuildDesignatorAssignment` rows at a per-(designator × physical unit) grain — one row per unit of the build's target quantity per designator, each naming a concrete part/location, its `quantity` (the line's frozen quantity per designator, so reservations and consumption are sums of row quantities; ADR 0036) and an `assembled` boolean. The build advances through `allocating → started → in_progress → completed`, plus `cancelled` — `allocating` merges the old `created`/`allocated` states into one continuously-editable phase (ADR 0025); there is no separate "allocate"/"reopen" transition. Stock side-effects are denormalized onto `Part.allocatedQty` (soft) and `Part.reservedQty` (hard; `available = currentStock − reservedQty`); `allocatedQty` is maintained live as allocation entries are saved, not applied in bulk. Assembling a unit's designator issues stock from its source location via the shared inventory primitive, and completion receives the output part once every unit's every designator is assembled. The output part's `Part.inProductionQty` (ADR 0021, #184) is likewise denormalized: it holds the sum of `targetQuantity` across that part's builds currently in `started`/`in_progress`, purely informational like `onOrderQty`/`plannedQty`. An `allocating` build (not yet a hard reservation) contributes its `targetQuantity` to the output part's existing `plannedQty` instead, live from creation, moving over to `inProductionQty` once the build starts. `Part.balanceQty` (ADR 0026, #186) is a Postgres `GENERATED ALWAYS ... STORED` column — `(currentStock − reservedQty) + onOrderQty + inProductionQty − allocatedQty` — combining every one of those signals into one at-a-glance figure, same pattern as `availableQty` (#173): no independent write path, so no application code maintains it.
- Self-hosted deployment path (ADR 0022): CI publishes a multi-arch image (amd64 + arm64) to `ghcr.io/michalwy/ohm-sweet-ohm` on release tags (`v*`); `docker-compose.prod.yml` runs that prebuilt image against an operator-provided external PostgreSQL database; `scripts/install.sh` is a curl-able interactive installer. The release version is baked into the image via `OSO_VERSION` and exposed at runtime through `src/lib/version.ts`. A release ends at the published GitHub Release and its image (ADR 0035); this repository deploys nothing, and no workflow may use a self-hosted runner (`scripts/check-self-hosted-runners.mjs`, in `Unit tests`).
- Several copies and updates without a stop (#550, ADR 0046): the web process and the worker may each run as several copies against one database. Schema migrations are a step of their own, `pnpm migrate` (Prisma's migrations, then the job queue's tables; the `migrate` service of `docker-compose.prod.yml`), run before a new version starts; the web process never migrates and answers `GET /api/health/ready` with 200 only when the database answers and has every migration in its `prisma/migrations` (`src/server/health/readiness.ts`), `GET /api/health/live` while it is up. On `SIGTERM` Next.js (`next start`, run by node itself) takes no new requests and finishes the running ones; the worker (`src/server/jobs/worker.ts`) finishes its jobs in hand or gives them back after `OSO_WORKER_STOP_TIMEOUT_MS`. Shared state lives in the database: Better Auth's rate limits (`RateLimit`) and OSO's own fixed-window limits (`RateLimitWindow`, `src/server/db/rateLimits.ts`, used by feedback); keys that must agree between copies are derived from `BETTER_AUTH_SECRET` (`src/server/auth/authSecret.ts`). What stays per process is a cache or a guard of the process's own memory, listed in ADR 0046. Configuration comes only from the environment, and nothing that must survive is written to the container's disk.
- Identity sources (#552, ADR 0045): an installation has exactly one, chosen by configuration read at start (`src/server/auth/identitySource.ts`; a wrong value stops the process in `src/instrumentation.ts`). *Local* (the default) keeps its own accounts as always. *External* signs people in through one OpenID Connect provider with Better Auth's `genericOAuth` plugin (`src/server/auth/auth.ts`): a sign-in starts at `/sign-in/start`, the account row is keyed by issuer and `sub` (`Account.accountId`, unique with `providerId`) and never found by email, an address a stale provider row still holds is freed first, and the row follows the provider's email and name at every sign-in. The admission rule (`src/server/auth/admission.ts`, `admissionPolicy.ts`) lets in only a person with a membership, a pending workspace invitation (#58) or a workspace creation grant (#553); it runs before the library looks the person up and again in its `user.validateUserInfo` gate, and a refusal writes nothing and lands on `/sign-in/refused`. Sessions last 24 hours and are not extended; sign-out ends the session and then signs out at the provider, returning to `/signed-out`. In external mode the library's password, registration and account endpoints are not served, the registration switch and sign-up invitations do not exist, nobody is the instance administrator, workspace creation without the provider's grant refuses (`workspace-grant-required`) and the REST API and MCP refuse every call until the provider's access tokens are accepted (#555). The proxy sends a page visit without a session to sign in with the page as `next`. When the provider was unreachable at start, `ensureExternalProvider` registers it again once it answers. A workspace is created from the provider's grant (#553): the proxy moves `?grant=` on `/workspaces/new` into an HTTP-only cookie (through sign-in when needed, where it is the arrival's ground for admission), the grant is verified against the provider's published keys (`src/server/auth/providerKeys.ts`, `workspaceGrant.ts`, `workspaceGrantPolicy.ts`), and `createGrantedWorkspace` (`src/server/workspaces/grantedWorkspace.ts`) records its `jti` in `SpentWorkspaceGrant` in the transaction that creates the workspace under the granted slug.
- Instance administration (#324): one administrator per instance (`User.isInstanceAdmin`, or the oldest account while none is flagged), an `/admin` panel and `admin_…` MCP tools listing accounts and what they own, deleting an account softly (#513, ADR 0040: credentials removed, everything else kept, restorable for 30 days, then purged by the worker's daily `account-purge` job) or permanently at once, deleting its solely owned workspaces, listing every workspace with its members and archiving, restoring or permanently deleting it (#437), attaching accounts to workspaces, changing their roles and detaching them (#438), measuring storage in the database, a runtime registration setting (`InstanceSettings`) that overrides `OSO_AUTH_ALLOW_SIGN_UP` and one-time sign-up invitations while registration is closed (#439, `SignUpInvitation`). `src/server/admin/`.
- In-app feedback (#325) is a setting of the installation (#546): off by default, `OSO_FEEDBACK_ENABLED=1` turns it on; off, every feedback entry point, page, tool and the triage token level are gone, the app links to the project's GitHub issues instead, and stored reports are kept. When on: "Send feedback" in the workspace sidebar, on the Workspaces screen and on the sign-in and sign-up pages saves a `FeedbackReport` (instance-wide, not workspace-scoped) with diagnostic context — page (credentials redacted), app version, browser, window, language, time zone, theme, recent page errors, and the signed-in reporter and workspace; anonymous reports are allowed, text only, and rate-limited per address and instance-wide (#536), counted in the database (#550). Administrators list and triage reports (six statuses, GitHub issue URL, internal note, fix commit) in `/admin/feedback` and with the `admin_…_feedback` MCP tools. A signed-in reporter follows their reports under `/feedback` and with the `…_my_feedback` MCP tools: a `FeedbackComment` conversation with the administrator, a status in their own words, and reopening within 30 days. A resolved report is "done" for its reporter once the running build's commit time (`OSO_COMMIT_DATE`, set by the image build) is at or after the fix's; the worker records that delivery at start and daily (#514, ADR 0041). Up to 5 files (10 MB each, 20 MB together) travel with a report, posted to `/api/feedback` as multipart when there are any, kept as `bytea` in `FeedbackAttachment`, and served to administrators only, as an image only when the bytes are one (#515, ADR 0042). Files come only from signed-in reporters, the upload's body is counted while it is read (never buffered past the limit) with at most 2 read at once, and quotas cap an account's files per day and the instance's files on untriaged reports (#536, ADR 0042 § Amendment). `src/server/feedback/`.
- Feedback triage access (#537, ADR 0043): the `admin_…_feedback` MCP tools start their answers with a notice that the reporter's fields are untrusted data, strip characters a person cannot see, and hand over a file's bytes only when it is an image. A `feedback-triage` API token (instance administrators only) is offered those five tools and nothing else; it resolves to no workspace actor, other administration tools refuse it (`requireInstanceAdminActor`), and the REST API refuses it.
- E2E (browser-level) tests are currently paused; unit and integration tests are the active test layers.

## Public API and MCP

A public REST API under `/api/v1` (OpenAPI 3.1, generated from zod schemas) and an MCP server over
Streamable HTTP at `/api/mcp` are being added as two adapters over the same service layer the server
actions use, authenticated by per-user personal access tokens with a workspace scope and a permission
set. The design, what is exposed and what is not, is in
[ADR 0030](../decisions/0030-public-api-and-mcp.md) (milestone tracked in #79).

Personal API tokens (#273) are the `ApiToken` model: one user, a workspace scope — chosen workspaces
or all of them (#349, ADR 0032) — an access level
(`read-only`, `read-write` — resolved to permission keys when used — or `custom` with its own keys;
never `admin`), an optional expiry and a last-used time. Only the SHA-256 hash of a token value
(`oso_` + 32 random bytes, base64url) is stored, and revoking deletes the row. The domain code is
`src/server/api-tokens/`; `resolveApiTokenConnection` turns a token into the workspaces it reaches
now (never an archived one) and resolves it per call in one of them, named by the MCP `workspace`
argument or the REST `OSO-Workspace` header. Users manage their tokens at **Settings → API tokens**.

The MCP server also accepts OAuth 2.1 access tokens from **connected apps** such as a claude.ai
custom connector (#322, [ADR 0031](../decisions/0031-oauth-for-the-mcp-connector.md)): the app is its
own authorization server (`src/server/oauth/`, metadata under `/.well-known/`, consent at
`/oauth/authorize`; clients register dynamically or identify themselves by a Client ID Metadata
Document, fetched behind an SSRF guard, #358), and a grant binds one user's approval of one client to a read-only or
read-write preset and a workspace scope — chosen workspaces or all of them (#348, ADR 0032); every
MCP call acts in one, named by the tool's optional `workspace` argument. Users disconnect apps at **Settings → Connected apps**.
The same page offers a **Claude plugin** for download (#350, `src/server/plugin/`): generated per
instance on each download, it bundles the connector entry (this instance's MCP address, from
`BETTER_AUTH_URL`) with skills kept in the repository as Markdown files. The MCP server serves
the same skill files itself through MCP's Skills extension (#351), for clients that load skills from
a connector.
A tool can also point at an **MCP App view** (#355, [ADR 0033](../decisions/0033-mcp-app-views.md),
`src/server/mcp/apps/`): an interactive page served as a `ui://` resource that hosts supporting MCP
Apps render in the conversation — a read-only parts and stock table for `list_parts`, the design
shortage for `analyze_shortage` (#359), which can add what is missing to a shopping list through
`add_shopping_list_items`, and a build's pick list for `get_build_pick_list` (#360), whose ticks
assemble designators through `assemble_build_designator`, and a purchase order for
`get_purchase_order` (#356), whose ticked lines are received through `receive_purchase_order_items`.
Tool results are unchanged by them.

[ADR 0032](../decisions/0032-mcp-sdk-v2-and-workspace-scope.md) (2026-12-16) moved the MCP server to the
SDK's second generation, `@modelcontextprotocol/server` (#345), which serves protocol revision
2026-07-28 beside the 2025-era revisions on the same address, still statelessly (#346), and gave
grants (#348) and tokens (#349) a scope of chosen workspaces or all of them, with every call still
acting in exactly one.

The foundations (#274, #275) are in `src/server/api/` and `src/server/mcp/`. An operation (zod
schemas plus permission, `*Operations.ts`) is bound to its service function by `implementOperation`;
`executeOperation` checks the permission on the actor, validates the input, runs it and checks the
output against its schema, for both adapters. The REST adapter (`restOperation`, route files under
`src/app/api/v1/`) authenticates the bearer token, reads a `GET` input from the query string and
other methods' from a JSON body, with a record's id from the path (`/parts/{id}`), and answers
`{ "error": { code, message, issues? } }` on failure (401 token, 403 permission, 404 not in the workspace, 400 input, 409 state). `restEndpoints.ts`
lists the endpoints, and `/api/v1/openapi.json` is generated from it. The MCP server
(`src/app/api/mcp/route.ts`) is stateless: each POST is authenticated by its token and served by a
fresh SDK server whose tools — the registry in `src/server/mcp/tools.ts` — run as that token's actor;
a failure is a tool error carrying the same error object. The first endpoints are `GET /api/v1/me`,
`GET /api/v1/workspace` and the `whoami` tool; parts (#277) share their domain code with the parts
dialog through `src/server/parts/partMutations.ts`.

MCP coverage (#276): `src/server/mcp/coverage.ts` maps every server action to its MCP tool, to an
exclusion with a reason, or to the area issue still pending; a unit test reads the `"use server"`
modules and fails on an action without an entry.

## Identity sources

Decided, not built yet ([ADR 0045](../decisions/0045-identity-sources.md), 2026-12-18): what this
document describes above is the **local** identity source, which is all the app has today and stays
the default. An installation keeps its own accounts, signs people in with email and password, is its
own OAuth authorization server and issues its own API tokens.

An installation will be able to choose a second source by configuration
(`OSO_IDENTITY_SOURCE=external`, read at start; a wrong configuration stops the process rather than
falling back to local). It then takes identity from one **external OpenID Connect provider**, of
which the app knows an issuer address and nothing else:

- **Who someone is** comes from the provider; **what they may do** stays with memberships and roles
  in the app, in both modes.
- **Accounts.** No registration, sign-in form or password in the app. A person's `User` row is a
  local record made on arrival, found only by the provider's issuer and subject (never by email),
  with the email and name the provider reports, refreshed at every sign-in.
- **Admission.** Only a person with a membership here, a pending workspace invitation for the
  verified email the provider reports, or a valid workspace creation grant is let in; anyone else is
  refused and gets no row.
- **Sessions** are the app's own, as in local mode, but live 24 hours and are not extended.
  Sign-out also signs the person out at the provider.
- **Workspaces** are created only with a signed, single-use grant from the provider that fixes the
  slug; the app still creates the workspace itself.
- **MCP and the REST API** accept the provider's short-lived signed access tokens, which name the
  person, the workspaces reached (a list or all) and the access level; ADR 0032's rules apply to
  them unchanged. The app's own authorization server and API tokens are off.
- **Administration.** Nobody is the instance administrator through sign-in: the administration
  panel and tools are not reachable, and the registration switch and sign-up invitations do not
  apply. The person's account pages are the provider's; the app links to them and keeps display
  preferences.

The parts are built by #552 (sign-in, the row, admission, configuration), #553 (the grant), #58
(invitations as a ground for admission) and #555 (tokens). An existing installation stays local
with nothing to do.

## Intended Shape

- `src/app`: Next.js App Router entry points and route-level UI.
- `src/lib`: shared application utilities.
- `src/server`: server-side application, authorization, workspace, authentication, and domain code.
- `prisma`: database schema and migrations.
- `docs`: product, architecture, development, and decision records.

## Boundaries To Preserve

- UI components should not accumulate domain rules.
- Database schema and permission changes should follow explicit product decisions and ADR-documented architecture.
- Workspace-scoped reads and mutations should authorize by internal workspace identity, not by public slug alone.
- User-facing strings should remain easy to localize.
- Local development and cloud deployment should both remain viable.
