# ADR 0036 — Divisible parts and the quantity per designator

**Status:** Accepted
**Date:** 2026-12-16

> **Extended by [ADR 0055](0055-designs-with-parameters.md)** (#826): the quantity per designator can also be a formula
> over the design's parameters.

Built by #418 (milestone "Stock and pricing integrity"; the owner's decision Q12 of the stock and
pricing audit of 2026-12-16). The issue left to the thread how a fractional consumable is placed on
the per-unit designator rows. A statement marked **(reading)** is this ADR's own.

## Context

Whether a quantity could be fractional was a property of the **unit** (`Unit.allowsFraction`), and
only stock movements checked it. A BOM line's quantity was its designator count, a build's
allocation entries were integers, and a started build reserved and consumed exactly one of a part
per designator row (ADR 0024): a reservation was a row count. A line of 0.5 m of wire per board
could not be expressed at all, and shortage analysis summed in JavaScript numbers.

The owner decided (Q12): fractional quantities are a per-part setting, **divisible**, defaulting
from the unit (on for m, g, ml; off for pieces) and changeable per part; fractions are allowed in
the BOM, builds and stock only for divisible parts; shortage, allocation, reservations and the
shopping list must be exact.

## Decision

1. **`Part.divisible`** (boolean). On create it defaults to the unit's `allowsFraction`; afterwards
   it is the part's own: changing the part's unit, or the unit's flag, does not change it
   **(reading)**. Existing parts took their unit's flag in the migration. Every check that read
   `unit.allowsFraction` for a quantity now reads `part.divisible`; the unit flag only sets the
   default for new parts.
2. **Turning `divisible` off is refused while the part holds a fraction** — a fractional balance in
   `PartLocationStock`, a fractional allocation entry, or a fractional unassembled designator row —
   with `part-has-fractional-stock` **(reading)**: otherwise the part would hold a quantity its own
   setting forbids. Turning it on is always allowed.
3. **`BomLineItem.quantityPerDesignator`** (decimal, default 1): how much of the part each
   designator takes. A line needs `designators × quantityPerDesignator` per built unit. It is a
   property of the line, not of each designator **(reading)**: a line groups designators that take
   the same part the same way. A fractional value needs a divisible part: a pinned part that is not
   is refused (`fractional-quantity-not-allowed`), and only divisible parts match the line
   (`MatchSpec.requiresDivisible`) — in the match count, the preview, shortage analysis and the
   build's candidates and suggestions. A replacing update of a line that leaves the field out sets
   it back to 1, as the update replaces the whole line **(reading)**.
4. **The build freezes it**: `BuildLineItem.quantityPerDesignator` is copied at `createBuild`, as
   the rest of the line is, so later BOM edits do not change a running build.
5. **Each designator row takes its whole quantity from one source** **(reading)** — the answer to
   the issue's open point. `BuildDesignatorAssignment.quantity` holds the line's quantity per
   designator; a started build reserves, and assembly issues, the sum of its rows' quantities (one
   `ISSUE` per row of the row's quantity, ADR 0024's grain kept). So an allocation entry
   (`BuildLineAllocation.quantity`, now decimal) covers a whole number of rows: its quantity is a
   multiple of the line's quantity per designator, else `invalid-allocation-quantity`. 0.5 m per
   designator for 4 boards is 2 m, allocated as 0.5 m steps, reserved as four rows of 0.5 m and
   consumed 0.5 m per assembled designator. Splitting one designator across two reels was rejected:
   it would need a second grain below the row, for an amount the user can always allocate from one
   reel.
6. **Exact arithmetic everywhere**: allocation, reservation, the transfer that carries reservations
   along (whole rows, oldest first, until they cover the moved amount), shortage analysis and the
   integrity report work in `Prisma.Decimal` / SQL `numeric`; numbers in API results are converted
   at the edge. Build progress (`unitsAllocated`, `unitsAssembled`) still counts designator rows.
7. **API**: `divisible` on parts (read, create, update); `quantityPerDesignator` as a decimal string
   on BOM lines and build lines; allocation entry quantities and build quantities stay JSON numbers,
   no longer integers **(reading)**, as the existing build API used numbers.

### 2026-12-17 (#460): a transfer that would strand a reservation is refused

Point 6's transfer moves whole rows, so a row may need more than the transfer brought: 3 moved to an
empty location cannot cover a row of 4. Such a transfer is now **refused** with
`stock-reserved-by-build` (the free quantity at the source and the builds holding the rest), and
nothing moves: after any transfer, every location holds at least what started builds reserve there
for the part. Decided under the owner's delegation of 2026-12-17 (recommended option). Rejected:
splitting a row across two locations (point 5 keeps each designator on one source) and moving the
reservation to a location that cannot cover it (the earlier behaviour). Which rows follow is
unchanged: oldest first, until they cover the deficit.

## Consequences

- A part that is not divisible behaves as before: every quantity derived from a line with the
  default quantity per designator of 1 is the same as before, so existing builds and tests are
  unchanged.
- The stock integrity report's `reservedQty` is now the sum of unassembled row quantities, not
  their count.
- The shopping list takes its quantities from shortage analysis, so it is exact for fractions too.
