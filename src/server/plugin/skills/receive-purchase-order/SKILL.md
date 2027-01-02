---
name: receive-purchase-order
description: Receive a purchase order into storage in OhmSweetOhm (OSO). Use when parts ordered from a supplier have arrived, a delivery or parcel came in, or the user asks to receive, book in or put away an order.
---

# Receive a purchase order into storage

Parts that arrive from a supplier are booked into OSO by receiving their purchase order. Each
received item becomes a **Receipt** stock movement at a storage location, carrying its unit cost
(including its share of the order's additional costs), so the part's average cost stays right.

1. Call `whoami` to see the workspaces you can act in and your permissions in each. When there are
   several, agree with the user which one, and pass its slug as `workspace` in every call. Receiving
   needs write access to purchase orders.
2. Find the order. Search with `list_purchase_orders` by the order number or supplier the user
   gives; without one, list the orders in status `ORDERED`. Read the order with
   `get_purchase_order`: its items, how many of each were ordered and how many are already received.
3. Only an ordered order can be received. If the order is still a draft, tell the user: it is marked
   as ordered (`mark_purchase_order_ordered`) when it was submitted to the supplier, which records
   the order date (send `orderedAt` for an earlier one). Do that only when the user confirms.
4. Ask what arrived, unless the user already said: everything, or which items and how many.
   Partial deliveries are fine; the rest can be received later.
   When the delivery came on an earlier day, take that day too: send it as `receivedAt`, with the
   user's `timeZone`. It cannot be in the future or before the order date. It sets the exchange rate
   and the date in the history; the average cost changes from now on, and what was already used keeps
   its cost, so enter the oldest delivery first. Of an old delivery, ask how many pieces are no longer
   there (`partCurrentStock` on the item says how many the workspace has now) and send them as
   `goneQuantity`: they count as received, but change neither the stock nor the average cost.
5. Choose a destination location for each part item: the part's default location
   (`partDefaultLocationId` on the item), else the workspace's default location (`get_workspace`),
   else ask the user. `list_locations` gives every location with its full path. The location must
   not be archived.
   Equipment items (`isEquipment`: tools, instruments, accessories) become equipment records instead
   of stock. For each, agree whether every piece gets its own record (devices: ask for the serial
   numbers and the warranty) or all go into one record with the quantity (small alike accessories),
   and where they are kept; when the user does not know yet, leave the location out and say that it can
   be set later (`update_equipment`). An item with an `equipmentId` adds to that record, which stays where it is.
6. Show the user the plan (item, quantity, location) and, once confirmed, call
   `receive_purchase_order_items` with every item of this delivery at once. The call is all or
   nothing: when it fails, nothing was received, so fix what it names and send it again. When it
   fails with `receive-exceeds-ordered-quantity` or `order-already-received` after a call that may
   have gone through, read the order again before sending anything: the first call counted.
7. Report what was received where, and whether the order is now `RECEIVED` (every item received
   in full).

Do not book a delivery with `create_inventory_entry` instead: a receipt recorded that way carries
no cost and leaves the order open. Once any item of an order is received, its additional costs
can no longer be changed.
