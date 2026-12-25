# ADR 0049 — Condition of Stock, and a Cost for Each Condition

**Status:** Accepted
**Date:** 2026-12-25

Built by #627. The owner's decisions of 2026-12-25 are recorded there. A statement marked
**(reading)** is this ADR's own and the owner can change it.

## Context

The same part can be held as new, new old stock (NOS), used or salvaged pieces. Condition describes
the pieces, not the part. Stock was one quantity per part and location (ADR 0034) with one moving
average cost per part (ADR 0015), so someone holding both new and salvaged pieces had to create the
part twice, and salvaged pieces at no cost would have pulled down what new ones are worth.

## Decision

The owner's five decisions:

1. **A fixed list**: New, NOS, Used and Salvaged. All existing stock and history is **not stated**.
2. **Defaults**: New for a received order line (changeable per line) and for what a build produces;
   not stated for a movement recorded by hand.
3. **Nothing is guessed**: where a location holds a part in several conditions, an issue, a transfer
   and an adjustment say which pieces they are about (`stock-condition-required` otherwise), and a
   stock-take counts each condition. Where there is one, nothing is asked.
4. **Every piece counts** for builds, shortages and low stock. A build takes New first, then NOS,
   not stated, Used and Salvaged. Choosing the condition in a build comes later.
5. **Each condition has its own average cost.** Salvaged pieces cost zero, or what is entered when
   they are received. The value of stock is the sum over all conditions, and a build costs the pieces
   it took. Existing stock keeps its average exactly, as not stated.

How it is stored:

- **`PartLocationStock` keeps the quantity of each stated condition** (`newQuantity`,
  `nosQuantity`, `usedQuantity`, `salvagedQuantity`) beside the total. **Not stated is what is left**
  and is never stored. So existing rows need no rewriting, the total cannot disagree with its parts,
  and a movement booked by the previous release, which knows only the total, is a not stated one.
- **`InventoryEntry.condition`** says which pieces a movement was about. **A change of condition is a
  `TRANSFER` from a location to itself with a `toCondition`**: the pieces stay, the history says what
  they became. Prisma refuses to read an enum value it does not know, so a new movement type would
  have broken the history of the previous release; this one it shows as a transfer that moves nothing.
- **`PartConditionCost` keeps an average per part and condition**, and only for a part that has had a
  movement in a stated condition. Until then the not stated pieces cost `Part.avgNetCostPrimary`,
  read and written by the same code as before, so nothing about such a part changes, not even a
  rounding. The first stated movement writes that average down as the not stated one.
- **`Part.avgNetCostPrimary` stays**, as the average over the pieces on hand whose cost is known:
  what the parts list and other readers of one figure show. A part with no stock keeps its last one.

What the owner's decisions left open **(reading)**:

- **A change of condition carries the cost along.** The pieces join the other condition at what they
  cost, so the value of stock does not change by relabelling, also when they become salvaged.
- **A cost by hand is taken for salvaged pieces only**, on a receipt, in the primary currency. For
  the other conditions a receipt without a cost takes the average of its condition (#412), or has no
  known cost when that condition has none.
- **New and not stated pieces stand in for each other where one of the two has no known cost.** An
  order now arrives as New beside stock entered by hand, which is not stated; without this the first
  purchase would no longer price that stock (#457), nor would a build without a cost take what the
  part's stock costs (#412). NOS, Used and Salvaged never lend or borrow a cost.
- **A positive adjustment of salvaged pieces** takes their average, or zero when there is none.
- **Reservations name no condition.** A started build reserves a quantity at a location, as before;
  which pieces it takes is settled when a designator is assembled. So an issue may take any
  condition as long as the location keeps what is reserved.

The migration only adds: an enum, columns with defaults, one table and its row-level security
policy. The new number rules are `NOT VALID`, as in ADR 0037.

## Alternatives considered

- **A stock row per part, location and condition.** Clean on its own, but every reader and writer of
  the previous release finds a row by part and location, so the change could not run beside it.
- **A database rule that stated quantities never exceed the total.** It would refuse the previous
  release's issues during an update. The application checks it under the part's lock, and the stock
  integrity report lists a location where not stated is below zero; "Change condition" puts it right.
  The rule can be added in a later release.
- **One average cost for the part**, the original recommendation. The owner turned it down: salvaged
  pieces would lower what new ones are worth.
- **Lots or batches** would answer more questions than were asked.

## Consequences

- Whatever writes an `InventoryEntry` passes its condition to `applyMovementsToLocationStock`; code
  that reads an average cost says for which condition (`getConditionCost`).
- After a first received order, a location with older, not stated stock holds two conditions, so an
  issue there asks which. Changing the older pieces to New ends that.
- The value report has a line per part and condition.
