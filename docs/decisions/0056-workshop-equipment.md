# ADR 0056 — Workshop Equipment

**Status:** Accepted
**Date:** 2027-01-01

Built by #893 (records, API and MCP), #894 (the page), #895 (equipment lines on purchase orders) and #896 (records from older orders). The owner's decisions of
2027-01-01 are recorded in those issues.

## Context

A workshop also has tools: oscilloscopes, meters, soldering irons, and their probes and tips. The owner wants to know
what there is, where it lies, who has it, until when the warranty runs and what it cost. Until now OSO knew parts only,
and a tool could appear at most as an "Other item" on a purchase order, which leaves nothing behind once received.

## Decision

**Equipment is its own record, not a kind of part.** A part is a catalog number of which any number of equal pieces is
stocked, valued at an average cost and used up in builds. A tool is one thing with a serial number, a state and a
history, it is not used up, and its value is no stock value. As a part it would need an exception in every rule on
stock, costs, BOM matching, low stock and the integrity report. So nothing of equipment enters any of those, and none of
them reads it. The price: a tool is not found in the parts list, and a category of equipment is free text, not a part category.

**One record for each device; small alike accessories are one record with a quantity** (the owner). The quantity is a
whole number of at least 1. All pieces share the one state and place: to lend two probes out of five, they need a record
of their own. A lost piece is a lower quantity with a note of why.

**State.** `WORKING`, `BROKEN`, `IN_REPAIR`, `LENT` (to whom, and optionally until when), `SOLD`, `RETIRED`, `RETURNED`
(to the supplier). The last three are *gone*: the record stays for its history, holds no location, and is left out of the list
unless asked for. A mistaken sale or retirement can be taken back. `RETURNED` is never set by hand: it comes from a return
on a purchase order (#895), and only undoing that return takes it back. Lent equipment keeps its location, the place it comes back to.

**History.** Each change of state, location or quantity writes an entry with its time, its author, a note where one was
given and, for a state, the day it happened. Changes of other fields write none. Entries are never edited, and go only
with the record. Whom something was lent to stays there after it is back.

**The purchase** is typed by hand or comes from a purchase order (below): supplier, day, price for one piece with its
currency, order number. Since it says what was bought where and for how much, it is given only to those who may read
purchase orders; to anyone else it is null.

**The price is net and gross** (#895, as on orders: ADR 0015). One of the two is typed, which one is offered first follows
the supplier's price entry mode, else the workspace's; the other is worked out with the tax rate, which is the supplier's
default, else the workspace's, unless another is given. `purchasePrice` stays the amount that was typed, and
`purchaseNetPrice` and `purchaseGrossPrice` stand beside it. **A price typed before #895 says neither.** It is kept and shown as
"net or gross not recorded" until somebody types it again: filling in a guess would put a number into the record that nobody
entered. It is recognised by having no net and gross beside it, or none that equals it, which is what the release before
leaves when it changes a price while both run.

**Warranty** is its last day, null when unknown. Months can be sent instead and are counted from the day of purchase or
delivery; only the day they give is kept, so a later change of the purchase date does not move it.

**The warranty reminder** (#894) is a count in the menu and a filter of the list, both from one condition
(`warrantySoonClause`): the warranty ends from today to the sixtieth day, both included, and the equipment is not gone.
Today is the day where the person is, which only the browser knows, so the browser asks for the count and no page waits for it.

**Organizations and locations.** Manufacturer and supplier are organizations of the workspace. One that equipment names
cannot be deleted (`referenced-by-equipment`). Equipment is kept only in a location that could hold stock; a location
with equipment cannot be archived, made organizational or deleted (`location-has-equipment`), and one that only its history
names cannot be deleted (`location-in-use`), as with stock movements.

The foreign keys to both are `SET NULL`, although the app refuses such a delete. With `RESTRICT`, the release before this
one, which still runs while the new one starts and is the way back, could no longer delete or reset a workspace with equipment, because it
does not know the table. The refusals therefore lock the organization's or the location's row before they count, and
whatever names one in equipment holds that row until it commits.

**Permissions** are `equipment:read` and `equipment:write`, given to the built-in roles by what they already may do: reading to *reader*
and *editor*, writing to *editor*. The migration adds them to the roles that exist.

## Equipment on purchase orders (#895)

**A third kind of order line.** An equipment line has no part; its name is in `description` and `isEquipment` is true, and
`equipmentId` may name the record that more is bought of. Its quantity is whole. To everything that counts parts, and to the
release before, it is an Other item: prices, totals, additional costs and the order's status treat it as one, and no stock,
average cost or shopping list knows it.

**Receiving makes the records.** For each line of a delivery: a record for each piece (the default, at most 50 at once), one
record with the quantity, or more of a record there is. The first two take serial numbers and a
warranty, counted from the day the delivery arrived, and a location. That one may stay empty, as on a record typed by hand, and be set
later (the owner, 2027-01-02, #908; until then it was required). A record that is added to keeps its place, number and warranty, and
has to be `WORKING`. Pieces that are gone by now (#789) make none.

**`PurchaseOrderEquipment` joins received pieces to their record**: how many, the delivery's line, the rate of its day, and
in `equipmentBefore` what the record was before (null: it was made for them). It is the one place from which the order's view,
the record's purchase, returns and undoing are worked out, so they cannot disagree.

**The price follows the order** and is never copied: the line's price with its share of the additional costs, also of a
cost that is added later, net and gross, in the order's currency and, at the delivery's rate, in the primary one. So such a record's
purchase cannot be typed over (`purchase-from-order`). Supplier and order number are fixed on an order once anything was
received; they and the day are copied to the record, for filters and sorting, and a changed day of receipt is carried over. A record typed
by hand keeps its own purchase when an order adds to it, and lists the order beside it.

**Undoing a receipt** deletes the records it made and takes off what it added. It is refused (`receipt-equipment-changed`,
naming the record) once the state or the quantity of one was changed since, also when it was changed back: somebody said
something about it that would be lost or wrong. `Equipment.changeCount` counts such changes. Moving, renaming, a serial number or a
warranty is no reason: a mistaken delivery is put away before the mistake is seen.

**A return** names the record when the line has several. A device, or all pieces of an accessory, becomes `RETURNED`; of some
pieces the quantity goes down. A broken or lent device can go back; one that is sold or retired cannot. **A
replacement** for a device is a new record with its own number and warranty, and the two are linked; accessories come back into their
record, which is `WORKING` again when all of it had gone. Undoing the return puts the record back as it was, and is refused
once it changed since (`return-equipment-changed`).

**A record with pieces of an order is not deleted** (`equipment-from-order`): the order would say that it has received something
that is nowhere. It is retired, or the receipt is undone.

**Permissions.** Receiving, returning and undoing need `purchase-orders:write` alone, although they write records: whoever books a delivery in says what
came. An order names its records to everyone who reads orders.

## Records for what was received without one (#896)

**An Other item becomes an equipment line** after it was received, so that what was bought before #895 is not typed again. Its
received pieces become what a delivery of an equipment line makes, each with the day, the price and the rate of the
delivery it came with. The order's figures do not change: only the line's kind does, and `becameEquipmentAt` says since when. The same
gives records to an equipment line that the release before received.

**Which pieces.** All that were received, less those that were gone, went back or have a record. Where some went back, nobody
wrote down which: a return takes the oldest that were there when it was booked (`unrecordedPieces.ts`). Once no piece is left without a
record there is nothing to do (`no-pieces-without-record`), and the order's lock makes that hold for two requests at once.

**One record for several deliveries** takes its day and its warranty from the first; its later pieces are kept as added to it,
so each delivery can still be undone. Pieces that no delivery names (before ADR 0052) are of the day the order was received.

**The rate** is the one that the delivery was booked at, if a part came with it, since it may have been typed; else that day's.

**Taking it back** deletes the records or puts them back as they were, and the line is an Other item again. It is refused
as undoing a receipt is (`added-equipment-changed`), and while the line has records that a later delivery made
(`equipment-received-since`).

## Not included

- No files or pictures: a link to the manual only (the owner; #897).
- No reminder outside the app when a warranty ends (the owner).
- No count of use (telemetry): the issue adds none.
