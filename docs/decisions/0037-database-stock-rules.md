# ADR 0037 — Database rules for stock quantities

**Status:** Accepted
**Date:** 2026-12-17

Built by #381 (milestone "Stock and pricing integrity"; finding H6 of the stock and pricing audit of
2026-12-16, the owner's decisions Q4 and Q11). A statement marked **(reading)** is this ADR's own.

## Context

A part's stock, planned, on-order, reserved, allocated and in-production quantities and the stored
stock per location (ADR 0034) are counters the application keeps beside the movements. The audit
found several bugs that drove them below zero silently. The owner decided that negative stock is
never acceptable (Q11) and that a manual movement may not eat into a build's reservation (Q4,
#409), so reserved never exceeds stock.

## Decision

1. **CHECK constraints** in the database (migration `20261217050000_stock_quantity_rules`):
   `Part.currentStock`, `plannedQty`, `onOrderQty`, `reservedQty`, `allocatedQty`,
   `inProductionQty` and `PartLocationStock.quantity` are `>= 0`, and `Part.reservedQty <=
   currentStock`. Prisma's schema cannot express them, so they live only in the migration;
   `prisma migrate diff` does not see them.
2. **Fixed error codes.** A violation becomes `stock-quantity-below-zero` (any "not below zero"
   rule) or `stock-reserved-above-stock` (`src/server/db/stockRules.ts`), mapped by name of the
   constraint. The mapping is done once, in the Prisma client: a query extension
   (`$allOperations`) rethrows the code for every query, in or out of a transaction and for raw
   SQL, so every server action, REST and MCP caller gets the code and never the database's text.
   `toOperationFailure` and `toActionErrorCode` map it too, as a second line. REST answers 409.
3. **The extended client keeps the `PrismaClient` type (reading).** A query extension changes no
   method or result type, but its TypeScript type is not assignable to `Prisma.TransactionClient`,
   which about fifty functions take. The client is cast back to `PrismaClient`; at run time its
   transaction clients carry the extension. Do not add result or model extensions to it: those
   would make the cast a lie.
4. **Writes may not pass through a forbidden state.** A constraint is checked per statement, so a
   write that breaks a rule for a moment fails. Two writers were changed (reading):
   - booking a movement into a location's row no longer upserts (PostgreSQL checks the proposed
     insert, the bare change, before it finds the existing row): it makes the row at 0 if missing
     (`INSERT … ON CONFLICT DO NOTHING`), then applies the change;
   - assembling a build issues the stock and releases its reservation in one statement
     (`issueQuantitiesWithinTx`'s `releaseReserved`), not one after the other.
5. **Existing rows (reading).** There is no production data (the owner, 2026-12-16), so the rules
   are added outright. A development or demo database whose rows break a rule is corrected first
   (a negative quantity becomes 0, reserved is capped at stock) so the migration applies; the admin
   stock integrity report (#422) then shows any part whose figures disagree with its history.

## Consequences

- A bug that would leave a negative or over-reserved figure now fails the whole write, with a code
  that says which kind of rule it broke; the application's own checks still explain the ordinary
  cases first (`insufficient-stock`, `stock-reserved-by-build`).
- The integrity report's negative-balance section can no longer be produced by a write; it stays as
  a safety net, and its test asserts that the database refuses the state.
- Tests that seed counters directly must seed consistent ones.
