# ADR 0038 — A movement records where it came from

**Status:** Accepted
**Date:** 2026-12-17

Built by #468 (milestone "Stock and pricing integrity"; found by the stock and pricing re-audit of
2026-12-17; the owner delegated the decision to the recommended option). A statement marked
**(reading)** is this ADR's own.

## Context

Before this change, a movement in a part's history did not say what booked it. A purchase order
receipt carried no reference to its order. A build's issues and output could be recognised only
by their note text (`Build <id> — output`). So the history could not answer "which order brought
these in?". Nothing could check that an order's received quantities equal what was booked into
stock, and a build's cost per unit depended on a note.

## Decision

1. **Two optional references on `InventoryEntry`** (migration `20261217110000_movement_sources`):
   - `purchaseOrderItemId` is set by receiving a purchase order item.
   - `buildId` is set by a build's assembly issues and by the receipts of its finished units.
   - Movements recorded by hand or by a stock-take name neither.
   - Only the code that books the movement sets them. No API or form input carries them.
2. **No back-fill.** Movements booked before the change keep both null (owner delegated). The
   columns are added without a default, so no existing row is changed or rewritten.
3. **`ON DELETE SET NULL` (reading).** Deleting an order item or a build never deletes or blocks a
   movement. The movement only loses its link, and the history stays complete.
4. **Reading the source.**
   - The history (UI, REST, MCP `list_inventory_entries`) returns `purchaseOrder`
     (`id`, `orderNumber`, `itemId`) or `build` (`id`, `designName`, `revisionNumber`). Each
     carries its record `url`.
   - A build's cost per unit is read from its output receipts that name the build, never from the
     note.
5. **Integrity comparison (reading).** The stock integrity report compares an order item's received
   quantity with the sum of the receipts that name it. Only items with at least one such receipt
   are compared, so items received before the change drop out. An item received partly before and
   partly after shows the earlier part as a difference. That case can only arise across the
   upgrade, and the report's documentation says so.

## Consequences

- A build completed before the change shows no cost per unit: its output receipts name no build.
  The output part's average cost is unaffected.
- The demo preset names the order item on the receipts it creates for received orders, so a demo
  workspace stays consistent.
