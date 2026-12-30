# ADR 0025 — Create Shopping List From Shortage Analysis

**Status:** Accepted
**Date:** 2026-07-05

**Amended 2026-12-30 (#750, the owner's decision):** candidates are no longer united over the lines
behind a shortage; see *Split by candidates* below.

## Context

[ADR 0024](0024-shortage-analysis.md) added `analyzeShortage()` and the shared `ShortagePanel`
UI, which reports a leaf-level procurement list of parts the user needs to buy or sub-build
for a Design revision, but offers no path from that insight to action (issue #166). A BOM
line's shortage can be filled by more than one matching part (ADR 0020), and
`analyzeShortage()` already resolves that ambiguity internally — sourcing the unmet
remainder from the first matching candidate, catalog number ascending — purely to compute a
single procurement total per part. ADR 0024 left open whether a smarter or user-driven
sourcing choice should exist.

## Decision

Add a **shopping-list-creation-time** part choice, without touching `analyzeShortage()`'s
existing deterministic output.

### `ProcurementItem.candidates`

`ProcurementItem` (`src/server/designs/shortageAnalysis.ts`) gains a `candidates:
ProcurementCandidate[]` field: the other leaf (purchasable) parts that also matched the
spec(s) contributing to that shortage, alongside the already-chosen `partId`. Candidates are:

- Sourced from the `findMatchingParts()` result each contributing BOM line already computes
  (previously discarded after picking `candidates[0]`).
- **Leaf-only**: any candidate that is itself the output part of another Design is excluded.
  Substitution is offered only among parts the user could actually buy, not among
  sub-assemblies the analysis would otherwise recurse into and build — offering a "build"
  candidate as a shopping-list line would contradict the leaf-only procurement principle
  ADR 0024 already established.
- **Unioned across contributions**: the same leaf part can be the deterministic sourcing
  target for several different BOM lines or recursion branches (shared pool, netted once).
  Each contributing line may have a different candidate set (different specs can still
  source the same part), so `candidates` is the deduplicated union across all of them, not
  just the last line's candidate set.

`partId` and `shortageQty` are completely unchanged: they still reflect the same
deterministic first-candidate sourcing rule as before. `candidates` is read-only, additive
data for the UI.

### Split by candidates (#750)

**Amended 2026-12-30, the owner's decision.** The union above offered a substitute for a quantity of
which only a part could be substituted: with 5 for a line that A and B fit and 5 for a line pinned to
A, choosing B put 10 of B on the list. Now quantities are added up only where the candidates are the
same, so `procurement` can hold several items of one part, and every candidate of an item fits its
whole `shortageQty`.

- Each item has an `id`, derived from the part and its candidates: it stays the same when the
  analysis runs again, and changes when the candidates do.
- `add_shortage_to_shopping_list` takes `itemId` beside `partId` in an override. Without it, a part
  with one item works as before; with several, the call is refused (`shortage-item-ambiguous`) rather
  than applied to one of them.
- What is added is still merged by part. The dialog and the interactive view keep the user's choice
  per item; the panel names the substitutes under a part listed more than once.

### Shopping list creation flow

A new dialog, `ShortageToShoppingListDialog` (`src/app/shortage-to-sl-dialog.tsx`), is
triggered from a "Create shopping list" action next to the "To acquire" table in
`ShortagePanel`/`ShortageResults` (`src/app/shortage-panel.tsx`) — surfaced identically in
both places `ShortagePanel` is used (design revision detail panel, build create dialog).

- One row per procurement item, quantity defaulting to `shortageQty` (editable).
- A per-row substitute-part `<select>` appears only when `candidates.length > 1`, defaulting
  to the item's own `partId`.
- The user picks an existing shopping list or creates a new one (same UX as the existing
  single-part quick-add flow, extracted into a shared `useShoppingListTarget` hook).
- On submit, rows are deduplicated/summed by the (possibly overridden) part id client-side,
  then added via the existing bulk-add mutation
  (`addMultipleShoppingListItemsForWorkspace`, from issue #45).

No new permission is introduced: the action is gated on the caller already holding
`shopping-lists:write` (checked where `ShortagePanel`/`ShortageAnalysisModal` are rendered),
and the underlying mutations self-authorize as they already did.

### Resolution of ADR 0024's open question

The override is **purely a shopping-list-creation-time convenience**. It has no effect on
`analyzeShortage()`'s sourcing rule, the shared availability pool, or any other consumer of
the analysis (e.g. the build-create shortage preview). A future smarter sourcing/optimization
policy, if ever added, remains a separate concern.

## Consequences

- Users can go from "what's short" straight to a shopping list without manually looking up
  each part, with a substitution choice when the spec is ambiguous.
- `ProcurementItem` responses grow modestly (an extra small array per item); acceptable at
  the same workshop scale ADR 0024 already accepted for the rest of the analysis.
- Until 2026-12-30 candidates were unioned across contributing lines/recursions, a
  simplification that did not guarantee that every candidate fits the whole shortage. #750
  replaced it (*Split by candidates*).

> **Extended by this ADR.** See [ADR 0024](0024-shortage-analysis.md) for the base shortage
> analysis this builds on.
