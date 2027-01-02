# ADR 0052 — Undoing a Purchase Order Receipt

**Status:** Accepted
**Date:** 2026-12-25

Built by #713. The owner's decision of 2026-12-25 is recorded there. A statement marked **(reading)**
is this ADR's own and the owner can change it.

## Context

A delivery booked by mistake, on the wrong order or in the wrong quantity, could not be taken back.
The order stayed received, an adjustment put only the number of pieces right, and the part's average
cost kept a price nobody paid.

## Decision

The owner: **a receipt can be undone while its pieces are in stock**, and the stock, the average cost
and the order go back; **once any of them is used it is refused, with a reason**.

How it is stored:

- **`PurchaseOrderReceipt`** is one delivery, what was saved with one *Receive items*, with who undid
  it and when. Its **`PurchaseOrderReceiptLine`** rows name the item, the quantity, the return a
  replacement came for (ADR 0050) and the movement each booked. `receiveItems` writes them.
- **`PurchaseOrderReceiptPart.stockBefore`** is what each part held and cost just before the delivery:
  pieces and average per condition, and the part's own average.
- **Undoing books an `ISSUE`** for each movement of the delivery, naming it in
  `InventoryEntry.undoesEntryId`, at the same cost. Both stay in the history. The previous release
  shows the undoing as an ordinary issue, for the reason ADR 0050 gives.
- **The averages are worked out again, not subtracted.** From `stockBefore` the part's later movements
  are applied without the delivery's (`stockState.ts`), with the rules they were booked by. Taking the
  delivery's value out of a rounded average would leave it off by the rounding, and a part that had no
  cost before could not get back to having none. The `stockBefore` of later deliveries is written again
  on the way, so that those can be undone next.

What the owner's decision left open **(reading)**:

- **The whole delivery is undone**, not single lines of it.
- **"Used" means that anything of the part left stock since**: an issue, a build, a return or an
  adjustment down. Pieces of a part are not told apart (ADR 0050), so whose pieces they were cannot be
  said. Another delivery or a return (#748, ADR 0050) that was undone since does not count.
- **The pieces have to be where the delivery put them**, in the same condition, and free of what
  started builds reserve. Moved ones can be moved back.
- **The same item's later delivery is undone first.** Its share of the line's cost depends on what had
  come before it.
- **An additional cost added to the order after the delivery is removed first** (#714, ADR 0015): its
  share is on these pieces.
- **The order waits for the pieces again.** One received in full or closed since is `ORDERED` and
  waits for everything it has not received. A replacement is awaited again, and so is what the last
  closing gave up (`givenUpQuantity`, ADR 0050); what an earlier closing gave up, before a return
  opened the order again, stays given up (#737). An order closed before #737 has no record of it: one
  that had not been closed short before waits for every replacement that never came, as it did until
  then; any other waits for the undone delivery alone.
- **Deliveries booked before #713 cannot be undone**: nothing says what belonged together or what the
  average was. They are not listed on the order.
- **Equipment records that the delivery made go with it**, unless one has files (#911), and what it added to one is taken off, unless the record changed
  since (#895, ADR 0056).
- **The permission is that of receiving**, `purchase-orders:write`.

**2026-12-30 (#788): "later" is "entered later".** A delivery can carry the past day on which it arrived.
Undoing does not look at that day: the rules above, `stockBefore` and the averages worked out again all go
by the order in which movements were entered. An undone delivery no longer counts for the order's received
date, which goes back to the latest delivery that stands.

**2026-12-31 (#850): a changed date.** The day of a booked delivery can be changed (ADR 0015). Undoing is
the same before and after, because it never looked at that day.

**2026-12-30 (#789): pieces that were gone.** A line whose pieces were all gone when it was entered booked no
movement, so what was used or sent back since does not matter for it. The other rules hold for it too: a
later delivery of the same item, and a cost added to the order since, are undone first.

The migration only adds: three tables with their row-level security policies, and one column.

## Alternatives considered

- **Deleting the receipt's movements.** The history would no longer say what happened, and nothing else
  in the app removes a movement.
- **Adjusting with a cost**, by hand. The user would have to work out the average that was there.
- **Telling pieces apart** (lots). It would allow undoing after some use of older pieces, at the price
  of asking which lot every movement takes from.
- **Allowing it with a warning after use.** The used pieces have already given their cost to a build's
  output; the owner chose to refuse.

## Consequences

- A new path that writes `InventoryEntry` rows needs nothing: what it books is read when a delivery is
  undone. A new way to **change an average without a movement** has to be known to
  `averageReplay.ts`, as additional costs added after a receipt are, or undoing an older delivery
  would lose it.
- What was received of an order item is the sum of its movements less those that undo them.
- While both releases run, a delivery booked by the previous one has no receipt and cannot be undone,
  and it stops an earlier delivery of the same item from being undone.
