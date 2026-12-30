# ADR 0034 — Stored per-location stock beside the movement history

**Status:** Accepted
**Date:** 2026-12-16
**Amended by:** [ADR 0049](0049-condition-of-stock.md) (2026-12-25, #627): the balance is also split by
the condition of the pieces.

Built by #378 (milestone "Stock and pricing integrity"; finding P1 of the stock and pricing audit of
2026-12-16). The issue left the how to the thread and asked for an ADR if a stored balance was
added. A statement marked **(reading)** is this ADR's own.

## Context

A part's stock per location was worked out by reading every `InventoryEntry` the part ever had and
summing it in JavaScript (`getPartLocationBalancesWithDb`). Every issue, transfer and negative
adjustment did that to check the source location could not go below zero, and so did every
assembled designator, starting a build, saving an allocation and opening a build for each candidate
part. Assembly writes one movement per designator per unit, so the history of a common part grows by
tens of rows per board, and every stock check grew with it: 2–9 ms for a part with one movement,
30–70 ms with 5,000, 350–530 ms with 50,000; assembling 40 placements of one part took 0.55 s with
100 movements on it and 4.2 s with 20,000. The target is thousands of parts in daily use.

Summing in SQL (`GROUP BY`, as `getLocationStock` already did) makes each check cheaper but still
reads the whole history: it only moves the growth into the database.

## Decision

1. **A `PartLocationStock` row per part and location holds the balance**: `workspaceId`, `partId`,
   `locationId`, `quantity`, primary key `(partId, locationId)`, index `(workspaceId, locationId)`.
   It is the sum of the part's movements at that location with the semantics the application always
   used: receipts, adjustments and incoming transfers add at the destination; issues and outgoing
   transfers subtract at the source.
2. **The movement history stays the record**; the row is derived from it and never edited on its own.
   Every writer of an `InventoryEntry` books the same movement into the row **in the same
   transaction**, through one function, `applyMovementToLocationStock`
   (`src/server/inventory/entryMutations.ts`), or its batch form `applyMovementsToLocationStock`
   (#379), which books the net change of many movements per part and location in a few statements.
   Today that is `createInventoryEntryWithinTx` (every other receipt, issue, transfer, adjustment and
   build output), `issueQuantitiesWithinTx` (assembly, #379; named `issueSingleUnitsWithinTx` until
   #418), `receiveQuantitiesWithinTx` (receiving an order, #799) and the demo preset. A new
   writer must call it too; `tests/integration/part-location-stock.test.ts` compares the stored rows
   with the sum of the movements.
3. **Every stock read uses the rows**: a part's balances (`getPartLocationBalancesWithDb`), many parts'
   at once (`getLocationBalancesForParts`, #380), what a location holds (`getLocationStock`) and the
   check that a location holds nothing before it is archived. Only the movement-history pages read
   `InventoryEntry`.
4. **Concurrency is unchanged**: a movement still locks the part row (`SELECT … FOR UPDATE`) before
   it reads the balance, so the check and the update of one part never interleave.
5. **A row exists for every location a movement of the part touched, even at zero** (reading): the
   part stock breakdown always listed every such location, so the row is kept rather than deleted
   when the balance reaches zero. `getLocationStock` leaves zero rows out, as it did.
6. **Rows go with what they describe**: they cascade with the workspace, and restrict deleting a
   location, as the movements do. Since #410 they also restrict deleting the part, as the movements
   now do: a part with stock or history is archived, never deleted. Workspace deletion and reset delete them beside the
   movements.
7. **Reservations are not stored** (reading): the available quantity per location still subtracts the
   hard reservations counted from `BuildDesignatorAssignment`, which grow with running builds, not
   with history. Storing them belongs to the issues about builds, not this one.
8. **The migration fills the table from the existing movements** with one `INSERT … SELECT … GROUP
   BY`, so a development or demo database stays consistent. It changes no existing row. There is no
   production data (the owner, 2026-12-16).

## Consequences

- A stock check is one indexed read of a few rows, whatever the history: 1.8 ms for a part with
  20,000 movements in the integration test, where the history read took hundreds of milliseconds.
- A movement writes one or two more rows. A bug that writes a movement without booking it would
  make the two disagree; the integration test and the single function are the guard.
- A database `CHECK (quantity >= 0)` on the row becomes possible; that is #381's to decide.
- `Part.currentStock` remains the part-level total maintained beside the movements, as before.
