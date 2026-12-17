# ADR 0037 — Database rules for stock quantities and stored numbers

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

6. **Number rules (#467, migration `20261217090000_number_rules`).** A NaN passes every rule
   above (to PostgreSQL it equals itself and sorts above every number), so:
   - no stored quantity, price, amount, rate or average cost may be NaN: one
     `<Table>_numbers_not_nan` constraint per table, covering every numeric column of `Part`,
     `PartLocationStock`, `InventoryEntry`, `PurchaseOrder`, `PurchaseOrderItem`,
     `PurchaseOrderAdditionalCost`, `ShoppingListItem`, `BuildLineAllocation`,
     `BuildDesignatorAssignment`, `BuildLineItem`, `BomLineItem`, `PartSupplierPriceBreak`,
     `ExchangeRate` and `WorkspaceExchangeRate`, answered `value-not-a-number`;
   - a movement's quantity is never zero (`movement-quantity-zero`); an order item's and a shopping
     list item's quantity is above zero (`quantity-not-positive`); an order item's received
     quantity, unit price and line values, an additional cost's amounts and a part's average costs
     are never negative (`amount-below-zero`). All answer 409.
   - **No data is rewritten, and no data is assumed absent** (owner delegated, #467). The
     constraints are added `NOT VALID`: PostgreSQL checks every new insert and update, but not the
     rows already stored, so the migration needs no scan, takes only a brief lock and cannot fail on
     an old row. Such a row stays as it was; the stock integrity report lists stored NaN values
     (#462). NULL passes every rule, as in SQL; the columns that may be NULL stay so.

## Consequences

- A bug that would leave a negative or over-reserved figure now fails the whole write, with a code
  that says which kind of rule it broke; the application's own checks still explain the ordinary
  cases first (`insufficient-stock`, `stock-reserved-by-build`).
- The integrity report's negative-balance section can no longer be produced by a write; it stays as
  a safety net, and its test asserts that the database refuses the state.
- Tests that seed counters directly must seed consistent ones.
- A row stored before the number rules that breaks one cannot be updated until the update repairs
  the offending value: PostgreSQL checks the whole new row of an update, not only the changed
  columns. Such a row is found with the integrity report and repaired with a statement that sets
  the bad value too; `VALIDATE CONSTRAINT` can then be run, by hand, once none is left.
- Tests that need a stored NaN (the integrity report's) drop the table's rule, write the row and
  add the rule back in one transaction.
