---
title: Inventory
---

## Build Storage Locations

Use **Locations** to represent physical storage structure in your workshop.

Locations can be hierarchical (for example, area > drawer > bin).  
You can mark a location as:

- assignable (can hold stock directly)
- organizational (structural node)
- archived (no longer active for regular use)

Archived location behavior:

- archived locations cannot be used as source or destination in new stock movements
- if an archived location still has stock, it remains visible in part stock breakdown with an archived marker
- archiving is blocked while a location has non-zero stock; move or adjust stock to zero first
- it is blocked too while [equipment](equipment.md) is kept there; move the equipment first
- archiving, or making the location organizational, is also blocked while a build that is not
  completed or cancelled takes parts from the location or puts its output there; complete or cancel
  the build, or change its locations, first

An organizational location never holds stock itself, so a location that still has stock cannot be
made organizational; move or adjust its stock to zero first.

A location cannot be moved under itself or under one of its own sublocations; OSO refuses the
change instead of cutting that branch off the tree.

Deleting a location is meant for one created by mistake. It is refused with "location in use"
(`location-in-use`) while anything still refers to it: a part or the workspace naming it as default
location, a stock movement into or out of it, or a build in any state — including completed and
cancelled ones — naming it as its output location or as the source of an allocation or a
designator, or the history of a piece of [equipment](equipment.md) that was once kept there. A location with sublocations is refused too, and so
is one where equipment is kept. Archive a location you no longer use
instead; its history stays.

## Workspace Default Location

**Settings → Inventory** sets one storage location as the workspace's default location. It is the
fallback for every part that has no [default location](parts.md#default-location) of its own:

- the receive-order dialog pre-selects it for such a part's line item;
- creating a build pre-selects it as the output location when the output part has none.

A part's own default location always takes precedence. You can still choose another location
before saving. Only workspace administrators can change the setting; clear it with the **×** button
next to the picker and save. The default location cannot be deleted while it is set — clear it or
choose another first. If it is archived, it is treated as unset.

## Generate a Location Structure

Storage is often a regular grid — a cabinet with rows, each row with the same bins. Instead of adding
each location by hand, click **Generate locations** on the **Locations** screen and describe the
structure level by level.

- **Create inside** — the parent the structure goes under, or no parent for the top level. Any
  location can be the parent, organizational ones included.
- **Levels** — add as many as you need; every location of a level gets the whole next level inside
  it. For each level set:
  - **Prefix** and **Suffix** — text around the counter, for example `Row ` or `Bin-`.
  - **Counter** — **Numbers** (`1, 2, 3`) or **Letters** (`A, B, C`, continuing `AA, AB` after `Z`).
    Levels can mix them, such as lettered rows with numbered bins.
  - **Start** and **Count** — the first value (a number, or one to three letters) and how many
    locations the level has.
  - **Zero padding** (numbers only) — **Auto** pads every number to the width of the largest one
    (`01` … `12`), so the list sorts in counting order; or choose none or a fixed number of digits.
  - **Type** — organizational or assignable. By default the deepest level is assignable and the ones
    above it organizational.
- To build a name from several levels, put `{1}`, `{2}`, … in a prefix or suffix to insert that
  level's counter: prefix `R{1}C` on level 2 gives `R1C1`, `R1C2`, `R2C1`, …

The **Preview** lists every location the structure describes and how many are new. Up to 1,000 new
locations can be generated at once.

**Extending a structure.** A location whose name already exists in the same place (ignoring case and
extra spaces) is kept as it is — not renamed and not retyped — and the next level is generated inside
it. The preview marks these **Already exists**. So to add bins 11–15 to every existing row, generate
the same rows again with a bin level starting at 11; to add rows 6–10, start the row level at 6.

Generated locations are ordinary locations: rename, move, archive or delete them one by one as usual.
Generating needs permission to manage locations.

## See What a Location Holds

Click a location in the **Locations** tree to open its [details panel](index.md#the-details-panel)
under the list. It has two tabs, each with a number that says how many entries it has.

**Stored parts** lists every
part with non-zero stock held directly in that location, showing the part's catalog number (with a
link to the part), manufacturer and description, and its **Stock** and **Available** quantities
there — the same per-location figures as the part's **Stock** tab. **Equipment** lists the
[equipment](equipment.md) kept there, each with a link to its record. Equipment that is lent is listed too, because this is
where it comes back to.

Turn on **Include sublocations** to also list what is held anywhere below the location, in both tabs. Each part then
gets one row per location that holds it, with a **Location** column giving the path below the opened
location (for example `Drawer 1 / Bin 3`); stock held directly in the opened location is listed
first. This is how you see the contents of an organizational location, which never holds stock
itself.

**Add child**, **Edit** and, in the **⋯** menu, **Delete** do the same as in the location's row.

**Stored parts** needs permission to read inventory and **Equipment** permission to read equipment. A tab you may not
read is not there, and with neither permission the panel does not open. The selected location is kept in the page URL, so the
view can be bookmarked or shared.

## Stock-take of a Location

To count a whole drawer or bin at once, open the location in the **Locations** tree and choose
**Stock-take** in the first line of its details panel. It is offered for a location that holds stock and is not
archived, to members who may record stock movements.

The dialog lists every part recorded directly in the location with its **Recorded** quantity and a
**Counted** field pre-filled with it. Change the counts that differ; a part you leave unchanged keeps
its recorded stock. Use **Add a part found here** for a part that is there but not on record.

A part held in several [conditions](#condition-of-stock) has a row, and a count, for each. An added
part starts as **Not stated**; choose another condition in its row. Add the part again to count a
second condition.

**Review differences** shows, per part, the recorded and counted quantity and the difference, and
anything that blocks posting:

- a count below what started builds have reserved there (see [Reserved and Available
  Stock](#reserved-and-available-stock)) — the reservation must be released or moved first;
- a fraction of a part that takes whole numbers only;
- a count that is not a number of 0 or more.

**Post** records one adjustment per part with a difference, with the reason **Stock-take** and your
optional note, all in one step: if any of them cannot be recorded, none is. Stock never goes below
zero, because a count is never negative. Changing a count after the review asks for a new review.

Only the counts you changed, and the parts you added, are sent; each carries the recorded quantity
the dialog showed. If stock of one of those parts moved while you counted (a delivery received, a
build assembled), nothing is recorded: the dialog names the parts, loads the quantities recorded now
and keeps your counts, so you can check them and review again. A part you did not change is never
adjusted, whatever was booked for it during the count.

Through the API and MCP, `POST /locations/{id}/stock-take` and the `post_stock_take` tool take the
counted parts (`counts`, each a `partId` and `countedQuantity`, the `condition` where the location
holds the part in several, and optionally the `recordedQuantity` it was counted against); `previewOnly` returns the differences without recording
anything. `get_location_stock` gives what is recorded. A count with a blocking line is refused with
`stock-take-blocked`, a part counted twice with `duplicate-stock-take-part`, and a count whose
`recordedQuantity` no longer matches what is recorded with `stock-changed-during-count` (409; its
`details` name the parts). A count sent without `recordedQuantity` is taken against what is recorded
at the moment it is posted.

## Record Stock Movements

From the **Parts** screen, open stock actions for a selected part.

OSO currently supports four movement types:

- receipt
- issue
- transfer
- adjustment

For each movement, you enter quantity and optional note, and select source/destination locations when relevant.  
The system then updates current stock based on recorded movement history.

**Date** is optional. Fill it in when you write down something that happened earlier; it cannot be in the
future. The movement then stands on that day in the part's [movement history](parts.md), which also says when
it was entered. The date is for the history only: the movement takes from the stock that is there now, and
changes the stock and the average cost as if it were entered without a date. So dating an issue before a
purchase does not take its pieces out of that purchase's average; to enter pieces of an old purchase that
are gone, use [No longer in stock](purchasing.md#entering-past-purchases). A stock-take is always a count of
now. Through the REST API and MCP the date is `occurredAt`; one in the future is refused with
`invalid-occurred-date-in-future`.

When multiple stock updates for the same part happen at nearly the same time, OSO applies them in a transaction-safe order so overlapping movements cannot take a location below zero by race conditions.

A quantity can be fractional only for a **divisible** part (see Parts); any other part takes whole
numbers only.

A quantity is written as a **plain decimal number**: digits, optionally a decimal point and more
digits (`10`, `2.5`, `0.125`), with a minus in front only where a negative value is allowed (an
adjustment). Spaces around it are ignored. Anything else is refused with *invalid quantity* rather
than guessed at: `NaN`, `Infinity`, exponent notation such as `1e3`, other bases such as `0x10`, a
decimal comma, more than 15 digits before the point, or more than 200 characters altogether. A
quantity so small that it would be stored as zero (more than 30 decimal places) is refused as zero
is. The same rule holds for every number OSO takes — counts in a stock-take, minimum stock, BOM
quantities, prices, amounts, tax and exchange rates — in the app, the API and MCP alike.

A receipt, an issue and a transfer always move a quantity greater than zero. Only an adjustment may be
negative: a positive adjustment raises the stock at its location, a negative one lowers it, and it can
never take that location below zero. A zero quantity is never a movement.

### Condition of stock

Pieces in stock have a **condition**: **New**, **NOS** (new old stock), **Used**, **Salvaged** or **Not
stated**. It belongs to the pieces, not to the part, so one drawer can hold the same part in several
conditions. Stock recorded before conditions existed is *Not stated*.

- **Receiving a purchase order** books **New** pieces; choose another condition per line in the
  receive dialog. What a **build** produces is New.
- **A receipt by hand** is *Not stated* unless you choose a condition. For salvaged pieces you can
  enter what one piece cost; left empty, they cost nothing.
- **An issue, a transfer or an adjustment** asks for the condition only where the location holds the
  part in several. Transferred pieces keep their condition.
- **Change condition** in the stock dialog turns pieces into another condition where they lie, for
  example to say that older stock is New. It is kept in the movement history.
- **Builds, shortages and low stock count every piece.** Assembling takes New pieces first, then NOS,
  Not stated, Used and Salvaged.

The part's **Locations and stock** shows how each location's stock divides, can be narrowed to one
condition, and lists the quantity and average cost of each condition below.

Through the API and MCP a movement takes `condition` (`NEW`, `NOS`, `NOT_STATED`, `USED` or
`SALVAGED`). Left out, a receipt is `NOT_STATED` and any other movement is about the only condition
held at its location; where there are several it is refused with `stock-condition-required`, whose
`details` name them. A `TRANSFER` with `fromLocationId` and `toCondition` changes the condition.
`unitCost` is taken on a receipt of `SALVAGED` pieces only (`unit-cost-not-allowed` otherwise).

### Adjustment reasons

Every adjustment records **why** the stock changed. In the stock dialog, choosing **Adjustment** shows
a **Reason** field, and the movement is saved only once a reason is chosen:

- **Lost** — the parts are gone.
- **Damaged** — the parts are no longer usable.
- **Found** — parts turned up that were not on record.
- **Stock-take** — a correction after counting what is really there.
- **Other** — anything else.

**Lost** and **Damaged** only lower the stock, so they take a negative quantity; **Found** only raises
it, so it takes a positive one. **Stock-take** and **Other** go either way. An adjustment whose
quantity goes the wrong way for its reason is refused. The note stays optional for any reason. The reason is shown in the **Reason** column of the part's
[movement history](parts.md), which can be filtered by **Adjustment reason** to list only the
adjustments made for one reason. Receipts, issues and transfers carry no reason. Adjustments recorded
before reasons existed show **Other**.

### What a movement costs

A movement that brings stock in records its cost per unit, net, in the workspace's primary currency:

- A purchase order receipt records the price it was bought at (see [Purchasing](purchasing.md)).
- A build's output records the cost of the parts the build consumed (see [Builds](builds.md#assembling-and-completing)).
- A receipt or a positive adjustment that brings no cost of its own — one recorded by hand, or an
  order item without a price — is valued at the current **average cost** of its condition. It records
  that cost, and the movement history shows it marked **(average)**. The average itself does not move.
  Where there is no average cost yet, it records no cost.
- Salvaged pieces received by hand cost what you enter, or nothing.

A movement that takes stock out leaves the average as it is, with two exceptions: pieces
[returned to the supplier](purchasing.md#returning-items-to-the-supplier) leave at the price they
came in at, and undoing [a receipt](purchasing.md#undoing-a-receipt) puts the average back to what it
would be without it, as undoing [a return](purchasing.md#undoing-a-return) does. An
[additional cost that comes after the delivery](purchasing.md#a-cost-that-comes-after-the-delivery)
raises it without any movement.

**Each [condition](#condition-of-stock) has its own average cost**, so salvaged pieces at no cost do
not lower the price of new ones. A build costs the pieces it really took. When you change the
condition of pieces, their cost goes with them and the value of your stock stays the same. The
**Avg. cost** of the parts list is the average over all pieces whose cost is known.

**The first known cost prices the whole stock**, new and not stated. (NOS, used and salvaged pieces
keep to their own cost.) Stock entered by hand has no cost, so a part you
counted in before buying it has no average yet. The first movement that brings a cost — a purchase
order receipt or a build's output — sets the average to that cost for all the stock on hand, not
just the units it brings: 100 on hand without a cost, then 10 bought at 5.00, gives an average of
5.00 (and a stock value of 550.00), not 0.45. From then on the moving average works as usual.

Issues, transfers and negative adjustments record no cost. Costs go by
the order in which movements are entered: a delivery received with a [past
date](purchasing.md#entering-past-purchases) changes the average from now on, and what was used before
keeps its cost. The cost is shown in the **Unit cost**
column of the part's [movement history](parts.md), with 2 to 4 decimals as it needs.

Through the API and MCP, an adjustment takes `adjustmentReason` (`LOST`, `DAMAGED`, `FOUND`,
`STOCK_TAKE` or `OTHER`); when it is left out the adjustment records `OTHER`. A reason on any other
movement is refused with `invalid-adjustment-reason`, a quantity that goes the wrong way for its
reason with `invalid-adjustment-reason-sign`. Every movement they return carries `unitCost`
(the cost above, or null) and `costFromAverage` (true when it was taken from the average).

## Reserved and Available Stock

In addition to on-hand stock, OSO tracks two build-related quantities per part:

- **Reserved** — a hard reservation held by started [builds](builds.md). Reserved stock reduces what is available to commit elsewhere.
- **Available** — on-hand stock minus reserved stock. Builds, the build allocation editor and manual movements honor it: an **issue** or a negative **adjustment** may take only stock that no started build has reserved at that location. Asking for more is refused with a message saying how much is free there and which build (or builds) hold the rest; to use that stock anyway, cancel the build or change its designators to another source first. A **transfer** may move reserved stock, because the reservation moves with it (below).

Stock is never negative, at any location or in total: no movement may take more than the location holds.

The parts list has optional **Reserved**, **Allocated**, and **Available** columns (enable them from *Configure list*); **Allocated** is a soft, informational reservation that does not reduce Available. All three columns support sorting with cursor-based pagination so they work efficiently across large datasets. When a build is **started**, its parts are reserved; assembling a designator consumes the reserved parts via an issue movement; cancelling a started build releases the remaining reservation. See [Builds](builds.md) for the full flow.

The **Stock** tab of the part's details panel shows both figures per location: **Stock** (raw on-hand quantity at that location) and **Available** (that location's stock minus any hard reservation a started build is currently holding against it there). Use **Available** when deciding where to draw stock from — a location can show non-zero **Stock** but zero **Available** if another build has already reserved it. The build allocation editor (see [Builds](builds.md)) narrows its source-location picker to this same per-location **Available** figure.

If a **transfer** moves stock that a started build has reserved at the source location, OSO moves just enough of that reservation to the destination location along with it, so the source location's **Available** never goes negative and the reservation still points at real stock.

A reservation moves a whole designator at a time, oldest first: a designator that takes 4 screws moves its 4 screws' reservation together. So a transfer is refused when it would leave either location holding less than builds have reserved there — with 10 screws at A, 8 of them reserved by two designators of 4 and 2 free, moving 3 to an empty B would leave B holding 3 for a designator that needs 4. The refusal says how much is free at the source and which build holds the rest; move only the free quantity, or enough to cover a whole designator (6 here: one designator's 4 follow, and both locations hold what they need).

## Stock Value

**Stock Value** (under **Inventory** in the navigation) shows what the stock on hand is worth:

- **Total value** — every part's on-hand quantity × its average net cost, added up over its
  [conditions](#condition-of-stock).
- **By category** — the value per part category. A part counts in its primary category only, and
  each category shows the stock filed directly in it (a parent category does not include its
  subcategories). Parts without a primary category are grouped under **No category**.
- **By location** — the value per storage location, from the stock held directly in that location.

Open a category or location to see the parts that make up its value, each with its condition, its
quantity there, its average net cost and its value; a part held in several conditions has a line for
each. Groups are sorted by value, highest first.

Values are **net** (without tax), in the workspace's **primary currency**, and use the part's
moving average cost as purchases and builds keep it. Unit costs are shown with 2 to 4 decimal places, as
many as they need, and values with 2. A part that has stock but no average cost — for example one received without a price
— is not counted as zero: it is listed under **Parts with stock but no cost**, and left out of every
value until it has a cost.

The report is read-only and needs permission to read inventory.

## Stock Integrity

OSO stores a part's stock and its other quantities (on order, planned, allocated, reserved, in
production, and the stock at each location) and updates them with every change. **Settings → Stock
integrity** recomputes each of them from what it comes from and lists only where the stored value
differs — a sign that something went wrong and the figures in the app can mislead. It covers this
workspace only. It only reads; it changes nothing, and there is no repair from here. Each section
shows at most its first 500 rows and says how many there are.

- **Part quantities** — per part, the stored and the recomputed value of:
  - **Stock**: the sum of the part's movements (receipts and adjustments add, issues subtract,
    transfers do not change it);
  - **On order**: what ordered purchase orders still await (ordered quantity minus received, per
    item, and replacements for returned pieces);
  - **Planned**: shopping list items not yet put on an order, items of draft orders, and the target
    quantity of allocating builds that produce the part;
  - **Allocated**: allocations of builds that are still allocating;
  - **Reserved**: designator units not yet assembled in started builds;
  - **In production**: the target quantity of started builds that produce the part.
- **Stock per location** — the stored balance at each location against the movements into and out
  of it.
- **Stock per condition** — the stored quantity of each condition at a location against the movements
  in it, and a location where *Not stated* is below zero. Put it right with **Change condition**.
- **Negative balances** — stored balances below zero at a location.
- **Orders received but not closed** — purchase orders with nothing left to receive while the order
  is not marked received.
- **Values that are not a number** — stored quantities, prices, amounts, rates and average costs
  holding "not a number" (NaN), by table, row and column. Such a value equals itself, so it passes
  the comparisons above (a part whose stock and movements are both NaN shows no difference) and
  switches off the stock checks for that part. The database refuses new ones; any listed here were
  stored before it did.
- **Locations holding less than is reserved** — per part and location, what started builds reserve
  there (designators not assembled yet) against the stored balance, where the balance is smaller:
  those builds cannot be assembled from that location.
- **Reservations without a location** — per started build and part, what designators reserve
  without naming a location to take it from; they can never be assembled.
- **Order items and their receipts** — purchase order items whose received quantity differs from
  the sum of the receipts that name them and of the pieces entered as
  [no longer in stock](purchasing.md#entering-past-purchases). Receipts recorded their order item only from the
  movement-source change onward, so an item none of whose receipts names it is left out; one
  received partly before that change shows the earlier part as a difference.

The report says *No differences found* when every section is empty. Only the workspace's admins
see it, as with its other settings; other members are told so. It is also available as
`GET /inventory/stock-integrity` and the `get_stock_integrity_report` MCP tool, with the same rule.

## From An Assistant Or Script

Locations — reading the tree, creating, changing, archiving, deleting and generating them — and
stock movements, a part's stock per location and its movement history, what a location holds and
the stock value and stock integrity reports are also available through the API and the MCP server, with the same rules as these screens. See
[API & MCP](api-and-mcp.md#what-is-available).
