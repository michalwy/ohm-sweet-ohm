# ADR 0050 — Returning Received Items to a Supplier

**Status:** Accepted
**Date:** 2026-12-25

Built by #423. The owner's decisions of 2026-12-25 are recorded there. A statement marked
**(reading)** is this ADR's own and the owner can change it. Undoing a return came with #748; see
*Amendments*.

## Context

A damaged or wrong part goes back to its supplier, but the app knew only receipts. The pieces could
be taken out by an issue, which leaves the average cost where it was and says nothing about the
order, and there was no way to say that a replacement is on its way.

## Decision

The owner's five decisions:

1. **A return is made from the purchase order**, on an item already received: a quantity, where the
   pieces are, their condition and an optional reason. Never more than was received.
2. **The received quantity stays.** What was returned is shown beside it.
3. **Money back or a replacement**, chosen at the return, money back by default. With a replacement
   the pieces are on order again and are received like any delivery, at the same price.
4. **The pieces leave stock at what they came in at**, not at the average: 10 at 4.00 and 10 at 8.00
   average 6.00, and returning the second ten leaves 4.00.
5. **No separate document.** A return is an entry in the order and in the part's history; its
   shipment and the refund are not tracked.

How it is stored:

- **`PurchaseOrderReturn`** is one row per return, under its order item: the quantity, whether a
  replacement was agreed, how many replacements are awaited and how many came. It has no number and
  no status of its own.
- **The movement is an `ISSUE`** with `InventoryEntry.purchaseOrderReturnId`. A new movement type
  would have broken the history of the previous release, whose Prisma refuses an enum value it does
  not know (as in ADR 0049); that release shows a return as an ordinary issue.
- **`PurchaseOrderItem.undeliveredQuantity`** is what an order closed short had dropped, written when
  a return opens the order again, so that only the replacement is on order and not the old rest.
- **`PurchaseOrderReturn.givenUpQuantity`** is what the order's last closing gave up of the awaited
  replacements (#737), so that undoing a receipt on the closed order (ADR 0052) brings back exactly
  that. A return that opens the order again sets it to 0: given up for good. Null means that nothing
  is recorded, on an open order and on one closed before #737.

What the owner's decisions left open **(reading)**:

- **What the pieces came in at** is the average over the item's receipts, less what was already
  returned of it. Nobody records which receipt a piece in stock is from. It includes the share of the
  order's additional costs and of an over-delivery, and in another currency the rate of the
  receipt's day. Where no receipt names the item (booked before #468), the average is used.
  An additional cost added after a receipt is kept apart from that average, because pieces used before
  it carry none of it: the pieces that carry it go back first, each with its whole share, and never
  with more than was put on them (#736; ADR 0015, *Amendments*, 2026-12-30).
- **Any pieces of the part can go back**, wherever they are now and also when some of the delivery
  was used since: pieces of a part are not told apart. The limits are those of any issue: what the
  location holds in that condition, less what started builds reserve there.
- **A condition changed since the receipt**: the pieces leave the condition they are in now, at what
  they came in at.
- **The average never goes below zero.** When pieces were used since, the ones sent back can be worth
  more than everything left; the rest then costs zero. When nothing is left the last average stays,
  as with any issue.
- **A replacement comes in at what the pieces it replaces left at**, in the order's and in the
  primary currency, so no exchange rate is asked for. A cost added while it was awaited comes on top. A receipt fills the ordered quantity first,
  then the replacements, oldest return first, with one movement for each.
- **Replacements received count as received**, so an item can read *ordered 10, received 13,
  returned 3*, and a faulty replacement can go back too.
- **A replacement opens a received or closed order again** (`ORDERED`). When it came, the order is
  `RECEIVED`, or `CLOSED` again if it had been closed short. Closing the order gives up the
  replacements that never came.
- **Money back changes nothing on the order**: its totals stay what was ordered.
- **A return is final**, as a receipt was then. *Replaced by the owner's decision of 2026-12-30, below.*
- **A free-text item can be returned** too; it is not in stock, so nothing moves. Of an equipment item (#895) the record
  goes back: ADR 0056.
- **The permission is that of receiving**, `purchase-orders:write`.

The migrations only add: a table with its row-level security policy, two columns, and later one more
(#737).

## Alternatives considered

- **Lowering the received quantity.** The owner turned it down: the order would no longer say what
  arrived, and the receipts would not add up to it.
- **Returning at the average.** Simple, but the pieces that stay would keep a part of the price of
  the ones that went back.
- **A return document** with a number, a state and a refund. More than a home workshop needs.
- **A status "partly returned".** The order's state says what is still to come; the returns are
  listed beside it.

## Consequences

- What an item still waits for is `getItemOutstanding` (`orderProgress.ts`), never
  `quantity − receivedQuantity`; readers outside the server take `outstandingQuantity` from the
  order. The stock integrity report's definition of On order follows it.
- While both releases run, the previous one can receive, but does not know about awaited
  replacements: it counts one as an over-delivery. A return for money is safe in both.

## Amendments

### 2026-12-30: a return recorded by mistake can be undone (#748)

The owner: **a return can be undone as long as nothing followed it.** The stock, its value, the average
cost and the order go back. An adjustment, the way out until then, put only the number of pieces right:
after returning ten at 8.00 by mistake and adding them by hand, twenty pieces cost 4.00 each, not 6.00.

It follows undoing a receipt (ADR 0052):

- **`PurchaseOrderReturn.stockBefore`** is what the part held and cost just before the return, as
  `PurchaseOrderReceiptPart.stockBefore` is for a delivery. **`orderBefore`** is what the return changed
  on the order: its status and date and, when it opened a closed order, what that had given up.
- **Undoing books a `RECEIPT`** at the return's own cost, location and condition, naming its `ISSUE` in
  `undoesEntryId`. It names neither the order item nor the return, so nothing counts it as received. Both
  movements stay in the history.
- **The averages are worked out again** from `stockBefore` through the later movements
  (`averageReplay.ts`), so they are exactly what they would be without the return.
- **The row stays**, with who undid it and when. Everything that counts returns leaves it out: what can
  be returned, what the next one leaves at, what is on order.

What the owner's decision left open **(reading)**:

- **"Nothing followed" is what it is for a receipt**: nothing of the part left stock since; the same item
  was neither received nor returned again; no additional cost was added to the order. The last three are
  taken back first, latest first. A replacement that came is such a receipt. Deliveries of other orders,
  moves and changes of condition do not stand in the way.
- **The whole return is undone**, not a part of it.
- **The order is what it would be without the return.** It stops waiting for the replacement. When it
  waits for nothing else, it is as before the return if that had opened it, and otherwise finished with its
  last standing delivery. One closed since stays closed if closing gave up anything else. Of two returns
  for replacements that are undone in either order, the last one leads back to the order as it was.
- **An additional cost of another order**, added while the pieces were away, stays on the pieces it was
  put on; the ones that come back carry none of it.
- **Pieces put back by an adjustment are not noticed**: undoing adds them a second time. The guide says so.
- **Returns recorded before #748 cannot be undone**: nothing says what the average or the order was.
- **A receipt behind an undone return can be undone again.**
- **The permission is that of returning**, `purchase-orders:write`.

The migration only adds four nullable columns. While both releases run, the previous one still counts an
undone return as returned: it offers fewer pieces to return, and values the next return of that item
without them.
