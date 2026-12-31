# ADR 0024 — Shortage Analysis for Design Revisions

**Status:** Accepted  
**Date:** 2026-07-03

> **Extended by [ADR 0025](0025-shortage-to-shopping-list.md).** `ProcurementItem` gained a
> `candidates` field for shopping-list substitution (issue #166).

> **Extended by [ADR 0055](0055-designs-with-parameters.md)** (#826): the analysis takes values for the design's
> parameters, and a line whose formula comes to 0 is not in it. A matcher that compares with a parameter takes its value (#829).

## Context

A Design revision has a bill of materials (ADR 0020, issue #62) and an output part
(ADR 0019, issue #61), and builds consume stock through a state machine (ADR 0021).
Before committing to a build, a user needs to know — for a chosen target quantity — which
BOM components cannot be fulfilled from current stock and what must be purchased or
sub-built (issue #65). Nothing surfaced this: match counts show whether *any* part matches
a spec, but not whether *enough* stock exists.

Complicating factors: a BOM line can match several parts; a matched part can itself be the
output part of another Design (a sub-assembly); and the same part can be demanded by
several lines or sub-designs.

## Decision

Add a read-only domain service `analyzeShortage()`
(`src/server/designs/shortageAnalysis.ts`) that explodes a revision's BOM against stock for
a target quantity and returns per-line shortages, an exploded leaf-level procurement list,
and any detected cycles. It reuses `findMatchingParts()` (ADR 0020) for spec resolution and
is authorized by `designs:read` — no new permission or schema change.

### Availability

Part availability = `currentStock − reservedQty`. `allocatedQty`, `onOrderQty`, and
`plannedQty` do **not** reduce it. This matches the availability formula already used across
the parts list and build flow.

**Amended 2026-12-16 (#364, the owner's decision).** Available means only what is physically on
hand. Incoming stock (`onOrderQty + inProductionQty`) is a second, separate pool: per line, the
on-hand stock of every matching part is consumed first, then incoming stock. Each line reports
`availableQty` (on hand), `incomingQty`, `gapQty` (short now) and `gapAfterIncomingQty` (short
after delivery). Procurement and sub-assembly explosion use the shortage after delivery, so stock
already on order is not bought again; `requiresIncoming` is true when anything relies on incoming
stock.

**Amended 2026-12-16 (#420, the owner's decision on audit question Q14).** What other builds
hold is not available: per part, on hand is reduced by the reservations of started builds
(`reservedQty`) and by the allocations of builds still `ALLOCATING` that draw on a source location;
incoming stock is reduced by their allocations without a source location (against incoming stock)
and by whatever they hold beyond what is on hand. An optional `buildId` names the build the
analysis is for, whose own allocations and reservations stay available to it; without one (the
design panel, the build create dialog) every build's holdings are another build's. Each top-level
line lists `heldByOtherBuilds` — the builds holding stock of its matching parts and how much each
holds — for a caller with `builds:read`; without it the list is empty and the numbers are the
same. Holdings are read in a fixed number of grouped queries per pool load (#380). The build
creation pre-fill (ADR 0025, continuous allocation) leaves other builds' allocations out of the
stock it suggests from in the same way.

**Amended 2026-12-30 (#735).** Lines are matched to stock, not served greedily: see *Shared pool,
netted once*. A line's `availableQty` and `incomingQty` are what it gets in that matching, read
before any sub-assembly takes stock, so they show what a build of this revision would be pre-filled
with.

**Amended 2026-12-30 (#749, the owner's decisions).** What a build still `ALLOCATING` will produce
is incoming, with its whole target. #420 took its parts off what is available without counting its
output, so a design needing it was told to buy the same parts again until the build started.

- Production is read from the builds (target less units received; the whole target while
  allocating), in one query, not from `Part.inProductionQty`: a build that starts meanwhile is
  counted once. The build named by `buildId` is left out, so it never counts its own output.
- What such a build is **itself short of** is procured too, when a line counts on its output: its
  lines less their allocations, plus allocations that nothing backs because several builds hold the
  same stock, served from what is left in the pool after the design's own tree. It is always the
  whole build's shortage, since a build starts with all its parts or not at all. A build it counts on
  in turn is treated the same way, each build once.
- These builds come last (`StockSource.tier`): a line takes on-hand stock, then incoming stock, then
  builds with all parts allocated, and only then builds that miss some.
- The pre-fill of a new build and the rules for allocations do not change: an allocation without a
  location still needs stock on order or in production. So a line can be covered in the analysis by
  units it cannot be allocated yet.

### Aggregate across matches

A line's available quantity is the summed available stock of **all** parts matching its
spec. A line is short only when the combined pool cannot cover `designatorCount × target`.
This is consistent with builds splitting one line's allocation across multiple parts
(ADR 0023, #64).

### Shared pool, netted once

Each part's available stock is a single pool consumed as the BOM tree is walked, so a part
used by multiple lines or sub-designs competes for one pool. This keeps the procurement
list honest instead of double-counting the same stock.

**Amended 2026-12-30 (#735).** The pool stays, but which part covers which line is decided for all
lines together. Serving lines one by one in BOM order, each from its parts in catalog-number order,
let a line that several parts fit use up the only part a later line accepts, and report a shortage
that was not there. Now `src/lib/stockMatching.ts` finds a maximum flow from parts to lines with
augmenting paths: a line left short makes earlier lines that other parts also fit change parts. An
earlier line never loses coverage to a later one, on-hand stock is still used before incoming stock,
and where nothing would be short the result is the same as before. The build creation pre-fill uses
the same function, so the two agree. Serving pinned lines first was the smaller alternative; it does
not settle two unpinned lines whose parts only overlap.

- A revision's own lines are served before the lines of the sub-assemblies it is short of. Before,
  a sub-assembly was exploded as soon as its line was reached and could take stock from a later line
  of the revision itself.
- The analysis counts amounts; the pre-fill gives whole designators (ADR 0036). The matching is exact
  when all lines sharing parts take the same quantity per designator. With different ones it is a
  packing problem, solved well but not always perfectly: the pre-fill may then leave a line partly
  allocated although some other split would have fitted.

### Recursive resolution

When a matched part is the output part of another Design, its own available stock is netted
first, then the still-unmet remainder explodes into that Design's **latest** revision
(multiplied by the remaining unit count). Only leaf (non-Design-output) parts land in the
procurement list; intermediate sub-assemblies never appear there. A part has one entry per set of
substitutes (ADR 0025, amended by #750).

A design with parameters has an output part per *variant* (ADR 0055, #827). The matched part says which variant is
needed: its own stock and its own builds are netted, and the remainder explodes with that variant's values.

### Sourcing choice and cycle detection

The unmet remainder of a line is sourced from the **first** matching candidate in the
deterministic order `findMatchingParts()` returns (catalog number ascending): build it if
it is a sub-design output, otherwise add it to procurement. Design ids on the current
recursion path are tracked; re-entering a design is reported as a `CycleReport` (path of
design names) and that branch stops, so cycles are surfaced rather than looped infinitely.

### UI

The analysis is rendered by a shared client component `ShortagePanel`
(`src/app/shortage-panel.tsx`) used in two places: the Design revision details panel (with
its own target-quantity input) and the build create dialog (a preview keyed to the selected
revision and target quantity). It never blocks build creation — it only informs.

## Consequences

- Users get an actionable "what to buy / what to build" answer before starting a build.
- The analysis is computed on demand in application code (like match counts), re-running
  `findMatchingParts()` per line. At workshop scale this is acceptable; if BOMs/inventory
  grow, the pool walk and matching can be pushed toward the query layer later.
  *Update 2026-12-16 (#380):* matching now runs for all lines of a revision at once
  (`findMatchingPartsForSpecs()`, ADR 0020) and the pool is seeded in one query per revision;
  the pool walk itself is unchanged.
- Sourcing the remainder from the first candidate is a deterministic simplification: it does
  not optimize which specific parts to buy when several could satisfy a spec. A future
  revision could add a smarter sourcing/optimization policy without changing the semantics
  above.
- The service is read-only; no migration accompanies this feature.
