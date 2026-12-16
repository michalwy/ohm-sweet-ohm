---
name: check-location-stock
description: Check and correct the stock of a storage location in OhmSweetOhm (OSO). Use when the user is counting a drawer, bin or shelf, asks what a location holds, or says the stock in OSO is wrong and needs correcting.
---

# Check and correct the stock of a location

OSO keeps stock per part and storage location as the sum of recorded movements: receipts, issues,
transfers and adjustments. To correct a count, record a movement; stock is never edited directly.

1. Call `whoami` to see the workspaces you can act in and your permissions in each. When there are
   several, agree with the user which one, and pass its slug as `workspace` in every call. Reading
   stock needs read access to inventory; correcting it needs write access.
2. Find the location with `list_locations`, which gives every location with its full path.
3. Call `get_location_stock` for what it holds: each part with its stock and available quantity
   there. An organizational location never holds stock itself; pass `includeSublocations` to see
   everything below it, one row per part and location.
4. Compare with what the user counted, and show them every difference before changing anything.
   For one part's stock everywhere, `get_part_stock_balances` lists it per location, and
   `list_inventory_entries` its movement history.
5. Correct each difference with `create_inventory_entry`, only once the user confirms:
   - parts that are really in another location: a `TRANSFER` from where OSO has them to where
     they are;
   - a count that is simply different: an `ADJUSTMENT` at this location by the difference
     (negative to lower the stock), with `adjustmentReason` `STOCK_TAKE`.
   Stock at a location never goes below zero, the location must be assignable and not archived,
   and a part whose unit does not allow fractions takes whole quantities only.
6. Report the corrections recorded and the location's stock afterwards.

**Available** is stock minus what started builds have reserved there; `get_part_build_allocations`
shows which builds hold a part.
