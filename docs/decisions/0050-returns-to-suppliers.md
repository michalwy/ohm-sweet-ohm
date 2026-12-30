# ADR 0050 — Returning Received Items to a Supplier

**Status:** Accepted
**Date:** 2026-12-25

Built by #423. The owner's decisions of 2026-12-25 are recorded there. A statement marked
**(reading)** is this ADR's own and the owner can change it.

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
- **A return is final**, as a receipt is. One recorded by mistake is put right with an adjustment.
- **A free-text item can be returned** too; it is not in stock, so nothing moves.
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
