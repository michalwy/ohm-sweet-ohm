# ADR 0039 — Request ids for the calls a repeat would book twice

**Status:** Accepted
**Date:** 2026-12-17

Built by #469 (milestone "Stock and pricing integrity"; found by the stock and pricing re-audit of
2026-12-17; the owner delegated the decision to the recommended option). A statement marked
**(reading)** is this ADR's own.

## Context

A script or assistant that gets no answer sends its call again. Most stock calls are safe against
that, because the state they find refuses a repeat. Recording a movement and a partial receipt of
a purchase order are not: a repeat books the stock twice.

## Decision

1. `create_inventory_entry` and `receive_purchase_order_items` (REST and MCP) take an optional
   `requestId` (1–100 characters), chosen by the caller and unique per workspace. The UI sends
   none. Without an id, nothing changes.
2. **Table `AppliedRequest`** (migration `20261217130000_applied_requests`). Each row holds the
   workspace, the id, the operation, the SHA-256 of the call's input without the id (canonical JSON
   with sorted keys) and the call's result (`{ entryId }` or `{ overDeliveries }`).
3. **Claimed in the booking's transaction** (`bookOnce`, `src/server/db/appliedRequests.ts`):
   - `INSERT … ON CONFLICT DO NOTHING` on the primary key. A second call with the same id waits
     for the first transaction; if the first commits, the second answers from its row, and if it
     fails, the second claims the id and books.
   - The answer is rebuilt from the stored result: the movement's current detail, or the order as
     it is now with the stored over-deliveries.
4. **A receive looks for an applied id before its checks (reading).** An order that the first call
   received in full would otherwise refuse the repeat with "already received".
5. **Reuse is refused** with `request-id-reused` (409) when the same id comes with another input
   or for the other call.
6. **Retention (reading).** An id is kept for 7 days, above the issue's minimum of 24 hours. Each
   claim prunes its workspace's expired ids, and an expired id is claimed afresh. The rows are a
   retry cache, not user data, and deleting a workspace deletes them (cascade).

## Consequences

- A retry with the same id is always safe for these two calls. Other write calls do not take an
  id, because their state already refuses a repeat. (Since #423 `return_purchase_order_item` takes
  one too, for the same reason as the first two.)
- A client must use a new id for each new movement or delivery. Reusing one for a different
  request is refused instead of silently ignored.
