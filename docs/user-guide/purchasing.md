---
title: Purchasing
---

## Manage Shopping Lists

Use **Shopping Lists** to keep an informal running list of parts you want to buy.

A shopping list has no supplier, and nothing has to be approved or closed — it is a flexible scratchpad. OSO only
tells you whether it still has something to buy; see [Open And Ordered Lists](#open-and-ordered-lists).

Shopping list items can also be added directly from a Design's **Shortage analysis** — see
[Designs](designs.md#shortage-analysis).

### Creating And Managing Lists

1. Open **Shopping Lists** from the sidebar.
2. Click **New list**. A large window opens with nothing in it: give the list a name and, if you like, a
   description, add its parts, and click **Save list**. The list and its items are created together, and the
   new list opens in the [details panel](index.md#the-details-panel). A list can also be saved with no items.
3. Click a list row to open its details panel. It has two tabs: **Items**, what is on the list with its
   [estimated cost](#estimated-cost), and **Details**, the whole description, and when and by whom the list was made. The list itself shows a description in
   one line; point at it to read all of it.
4. **Edit**, in the row or in the panel, opens the same large window with the list in it. **Delete** in the
   **⋯** menu of either removes the list.

### Open And Ordered Lists

A list is **Ordered** when every item on it is on a purchase order, and **Open** otherwise. An empty list is open.
You do not set this yourself: OSO works it out from the items, and an item counts from the moment it shows the
**On order** badge, on a draft order too.

The page shows the open lists until you choose otherwise, and then [remembers your choice](index.md#working-with-lists). To see the others, tick **Ordered** or **All** in the **Status** filter; the
number above the buttons, such as *3 of 10 lists*, says how many there are in all. **Clear filters** brings the
open ones back. When you put the last item on an order, the list leaves the open ones, but its details panel stays
until you close it. A link to an ordered list opens it as before.

An ordered list opens again by itself when:

- you add a part to it: tick **Ordered** in the **Status** filter, open the list and **Edit** it;
- an item comes off its order, because the order was cancelled or deleted or the line was removed from it.

Where you choose a list to add parts to from elsewhere (the parts list, **Low Stock**, a shortage), only open lists
are offered.

### Editing A List

The window holds the whole list: its name and description at the top, its items as a table with a field in
every cell, and the estimated total at the bottom. It works like the window of an order; see
[Editing An Order](#editing-an-order) for moving with the keyboard, removing with **Keep**, saving everything or
nothing, and what happens when somebody else changed the list meanwhile.

- **Add a part** by typing its catalog number or description in the field above the items and choosing it. It
  becomes a new row; enter its quantity and optionally a description. A part that is not
  [divisible](parts.md) takes a whole quantity.
- **Estimates** are worked out when the list is saved. Until then a changed or new row says **once saved**, and
  the total says that it will follow.
- **An item on an order** has the badge **On order** with the order's number (e.g. **On order: #PO-2026-001**), or
  the supplier's name where the order has no number. Changing or removing such an item changes the list only, never
  the order.
- **When an item was put on an order while the window was open**, nothing is saved at first: the window says on
  which order the item is now and keeps what you typed. Saving again saves it, on the list only.

**One value at a time**, in the details panel: an item's quantity and description on **Items**, and the list's
description on **Details**, can be typed over where they stand, as [on an order](#editing-a-single-value). The estimate
follows at once. Adding and removing items is done in the window. Ticking items and
[Convert to order](#converting-items-to-a-purchase-order) stay in the panel.

An item whose part is not recommended for new designs, in its last time buy or obsolete shows the part's
[lifecycle status](parts.md#lifecycle-status) beside it, as it is now. The mark blocks nothing: the part
can still be listed, and converted to an order. Through the API and MCP each item carries it as
`partLifecycleStatus`.

### Adding Multiple Items At Once

While you edit a list, click **Add multiple items** above its items to open the part picker wizard. This is a two-step flow:

**Step 1 — Select parts.** A full-featured parts list opens in a dialog. You can search, filter by category or manufacturer, sort and resize columns, and configure which columns are visible — the same way as the main parts list. Column layout is saved independently per context (so the shopping list picker and the purchase order picker each remember their own column configuration). Parts already on the list are shown with an **Already on list** badge; you may still select them (the quantity will be merged). Select parts using the checkbox column, then click **Set quantities**.

**Step 2 — Set quantities.** Each selected part appears in a table with a quantity input (default: 1). Parts already on the list are flagged. Click **Add item(s)** to put them into the list's table. They are saved with the list.

- **Back** returns to step 1 with your selection and any quantities you already entered preserved.
- If a selected part is already on the list, its existing quantity is incremented rather than creating a duplicate line. A line already put on an order is left as it is: the part gets a new line, which counts as **Planned**.
- Through the API and MCP the add is all or nothing: if one part cannot be added, none is. A part named twice ends as one line holding the sum, and two adds sent at the same moment each add their quantity. **Low Stock**'s and a shortage's **Add to shopping list** work the same way.

### Restocking Parts Below Their Minimum

**Low Stock** lists the parts below their minimum stock and adds what is missing to a shopping list
in one step; see *Minimum stock and Low Stock* in [Parts](parts.md).

### Estimated Cost

The list shows what each line will cost, from the parts' [supplier prices](parts.md#supplier-prices),
and the list's estimated total, in the workspace's primary currency:

- A line is priced at the break its quantity reaches: 150 pieces use the price from 100. A quantity
  below the first break uses the first break.
- The supplier is the one the part was last ordered from, when it has a price for the part;
  otherwise the cheapest. Hover the estimate to see the supplier's unit price, currency and when it
  was recorded.
- When another supplier would cost less for the line, the line says **Cheaper at** that supplier,
  with its cost.
- Prices in another currency are converted at the latest known exchange rate, the provider's or one
  saved by hand. When that rate is more than 7 days old, or there is none, reading the list asks the
  rate provider for a new one.
  If the provider has nothing newer or does not answer, the old rate is used and a line under the total
  shows it with its day: **Old exchange rate, no newer one available**. A manual rate saved for a
  later day replaces it.
  The provider is asked at most once a day for a currency; later reads that day do not wait for it.
- A line with no price, or with no rate at all into the primary currency, is left out of the total, and
  the total says how many lines that is.
- Lines already on a purchase order are not estimated; their price is on the order.
- An estimate goes along to the purchase order as a price to check ([Estimated prices](#estimated-prices-on-the-order)).

### Converting Items To A Purchase Order

1. Select one or more items using the checkboxes on the **Items** tab. They stay selected while you look at the other tab. Items already on a purchase order have a disabled checkbox and cannot be re-converted.
2. Click **Convert to order (N)**.
3. A dialog lists all your draft purchase orders. Select one and click **Add to order** to append the items to that order.
4. To create a new purchase order instead, click **New order**. Fill in the supplier (required), optional order number, and optional notes, then click **Create order**. The selected items are added to the new order automatically.

In both cases the original shopping list items remain on the list and show an **On order** badge. With the last of them the list becomes [**Ordered**](#open-and-ordered-lists).

#### Estimated Prices On The Order

Each item takes its likely price along, so you correct only the prices that differ:

- If the order's supplier has a price for the part in the part's
  [price list](parts.md#supplier-prices), the item gets that price, at the price break its quantity reaches.
  Otherwise it gets the price the shopping list showed as its estimate, also when that is another
  supplier's.
- A price in another currency is converted into the order's currency at the exchange rates the
  [list's estimate](#estimated-cost) uses, so at an old one only when no newer one can be had. An item without a price, or without a rate to convert it, starts without a price. Nothing is
  refused because of it.
- The prices are net. On an order in **Gross** mode the gross price is worked out from them.

Such a price counts in the order's totals like any other. It is marked **Estimate** in the order's **Items** tab,
which says how many prices are to be checked. The mark goes away when you change or clear the
item's unit price; changing something else, such as the quantity or a note, keeps it. Click **Prices
checked** when the rest are right: it clears every mark on the order. The mark blocks nothing: the
order can be marked as ordered and received with it, and the stock is then costed at the estimated
price. Once anything is received, prices can no longer change, but the marks can still be cleared until
the order is received in full.

Converting creates or extends a purchase order, so it needs permission to change both shopping lists
and purchase orders; without the latter, **Convert to order** is disabled.

A conversion is all or nothing, and it holds when two of them overlap — the same conversion sent twice from two tabs, or by an assistant or API client that retries: one goes through and the other is refused with "already on an order" (`items-already-on-order`), exactly as when the second is sent after the first. A conversion into an existing order that is being marked as ordered, reverted, cancelled or deleted at the same moment sees the order as it is once that change is done: the items are added only if it is still a draft, and refused with "order not in draft" (`order-not-in-draft`) otherwise. An item added to an order from a shopping list item stops the list item counting as planned once, however many orders are made from it at the same time.

## Manage Purchase Orders

Use **Purchase Orders** to track formal orders sent to a supplier.

Click a column header to sort the list: by supplier, order number, status, number of items, any of the totals, or the **Created**, **Ordered** and **Received** dates. Every order appears exactly once however far you scroll (or page through the API). Sorted by order number, orders without a number are listed together: after the numbered ones ascending, before them descending. Orders without an ordered or received date come last in both directions when sorted by that date. Orders that tie on the sorted column keep a fixed order among themselves.

### What An Order Shows

Click an order row to open the [details panel](index.md#the-details-panel) under the list. Its first line
names the supplier, the order number and the status, and shows the order's **gross value** in the order's
currency once an item or a cost has a price. Everything else is in six tabs, the same for every order; a tab with nothing in it says so.

- **Items**: each item's part, manufacturer, description, supplier SKU, quantity ordered, unit price, tax
  rate, line total and received quantity. An item that is not a part shows **Other item**, or **Equipment** with links to its records, and its
  description. Some values can be [typed over here](#editing-a-single-value), and prices
  [taken from a shopping list](#estimated-prices-on-the-order) are checked here.
- **Details**: every field of the order, among them the supplier's order number, the platform, the order
  date, the tax rate and the notes, with the net and gross value and the exchange rate they are estimated at.
- **Costs**: the [additional costs](#additional-costs-shipping-customs-handling). One that
  [comes after the delivery](#a-cost-that-comes-after-the-delivery) is added here.
- **Parcels**: the [tracking numbers](#tracking-parcels) of what is on its way, each a link to its carrier's page.
- **Receipts**: what was received and when, each delivery with [**Change date**](#changing-a-received-date) and
  [**Undo**](#undoing-a-receipt).
- **Returns**: what [went back to the supplier](#returning-items-to-the-supplier), each return with
  [**Undo**](#undoing-a-return).

### Editing A Single Value

For one wrong number you do not need the large window. These values can be typed over in the details panel:

- in the **Items** tab the supplier SKU, the quantity, the unit price and the line total, until anything is received;
- in the **Details** tab the supplier order number, the platform and the notes, unless the order is cancelled.

A value that can be edited gets a frame when you point at it. Click it, or go to it with **Tab** and press
**Enter**. Press **Enter** or leave the field to save at once; **Escape** brings the old value back. In the notes,
**Shift+Enter** starts a new line. A value left as it was saves nothing, and neither does an emptied price: to
remove a price, [edit the order](#editing-an-order). A new quantity keeps the unit price and changes the line
total.

A value that cannot be saved stays in the field with the reason under it: correct it, or press **Escape**.
Everything else is changed when you [edit the order](#editing-an-order).

### Editing An Order

Click the pencil in the order's row, or **Edit order** in the details panel. The whole order opens in one
large window: its own fields at the top, its items as a table with a field in every cell, the additional
costs under them, and the totals at the bottom. Only the tables scroll.

- **Moving around.** **Tab** goes to the next field and **Enter** to the same field one row down; from the
  last row it goes to the field that adds a part. Enter never saves.
- **Prices.** The unit price and the line total follow each other, and the totals follow what you type. A
  [tax rate](#pricing-and-currencies) left empty takes the order's, which the empty field shows. A cost in
  another currency joins the totals once it is saved and converted.
- **Removing.** An item or a cost you remove stays in the table, struck through, until you save; **Keep** takes
  it back. One you added just now disappears.
- **Saving.** The window says how many changes are not saved: each field of the order is one, and each item or
  cost that was added, changed or removed is one. **Save order** saves all of them at once or, when something
  cannot be saved, none: then everything you typed stays, and every reason is shown at its field or under its
  row. **Cancel**, the **×** and Escape ask first while something is not saved.
- **When somebody else changed the order meanwhile**, nothing is saved and nothing of theirs is overwritten. The
  window takes over what they changed, keeps what you typed, and marks the fields you both changed, with the
  value each has now. Saving again puts yours in its place.

The currency and the [price entry mode](#pricing-and-currencies) are chosen when the order is created; after that they are shown and cannot be changed. What else can
no longer change depends on the order's state, see
[Once anything is received](#once-anything-is-received).

### Pricing And Currencies

OSO stores both net and gross amounts for every line and additional cost, and keeps the two in step when the order's tax rate changes (see below). The amounts of a line are fixed with the line: changing the tax rate in the supplier or workspace defaults later does not touch orders that already exist.

**Workspace primary currency** is set when you create a workspace and cannot be changed. It is used for all cost summaries and the average cost column in the parts list.

**Order currency** — set an optional currency on each purchase order. When the order currency differs from your workspace primary currency, OSO fetches the exchange rate from the ECB (via the Frankfurter API) and shows amounts in both currencies wherever applicable. Currency is locked after creation, and every item is priced in the order's currency: another currency on an existing order (*invalid currency change*) or on an item (*invalid item currency*) is refused, and a currency code is three capital letters (`EUR`; *invalid currency* otherwise). This holds in the app, the REST API and MCP alike. An order without a currency is treated as an order in the primary currency: its totals, and the cost a receipt records for the average cost, are in the primary currency.

**Exchange rates** — when the order currency differs from your primary currency:

- The order's primary-currency totals use the rate of the day it is ordered (today's while it is a draft). They are an estimate: the order's **Details** tab shows the **Estimated rate** it is based on, with where it came from (ECB or manual) and its day.
- The day it is ordered is the calendar day of the order date you give in **Mark as ordered** (now, unless you change it), in your time zone. The order keeps that day: items and additional costs added or repriced later use the same day's rate, even when your day and the UTC day differ. Moving the order date to another day makes that day the order's rate day and converts the order's figures again at its rate. Saving the order without touching the date, or changing only the time within the same day, keeps the rate day and converts nothing. The day is judged in your time zone in the order dialog, and in UTC through the API and MCP.
- When the order's tax rate changes on a day for which no exchange rate can be found, the primary-currency gross figures are the primary-currency net figures plus the new tax. Where the gross price is the one that stays (see *Changing the tax rate* below), the net figures are the gross ones less the new tax.
- Every receipt names the order item it received: the part's movement history shows the order in its **Source** column as a link, and the [stock integrity report](inventory.md#stock-integrity) compares each item's received quantity with its receipts.
- What a receipt costs in the primary currency, and so the **Avg. cost**, uses the rate of the day you **receive** it: the [received date](#receiving-items) of the delivery. The receipt keeps that rate, its day and its source; the part's movement history shows them in the **Exchange rate** column.
- In the receive dialog you can type the rate for that receipt (for example the one on your card statement). It is used for that receipt only and shown as *manual*.
- Rates come from the European Central Bank's reference rates. On a weekend or holiday the last published rate is used. A rate you save yourself (when OSO asks for one) is your workspace's own and wins over the ECB rate for that day; other workspaces do not see it.
- If no rate can be had (the rate service does not answer), OSO asks you for one instead of receiving without a cost; nothing is received until you give it.
- A draft does without a rate: when none can be had for today, its prices and additional costs are saved in the order's currency only. **Mark as ordered** works out the primary-currency amounts at the order day's rate, and asks you for that day's rate when there is none.

**Prices below one cent** — unit prices, the unit costs a receipt records and average costs are kept with 4 decimal places and shown with as many as they need between 2 and 4 (0.50, 0.125, 0.0042). A price with more decimals is rounded to 4 when saved. Line values, order totals, additional costs and stock values are kept and shown with 2. The gross unit cost of a receipt is the gross unit price you typed or, for a net price, worked out from the unit price and the tax rate, so 0.0012 net at 23 % is 0.0015 gross, even though the line's gross value is rounded to cents.

**How numbers are written** — quantities, unit prices, line totals, additional costs, tax rates and exchange rates are plain decimal numbers (`12`, `0.125`): no `NaN` or `Infinity`, no exponent notation such as `1e3`, no `0x` prefix, at most 15 digits before the point and 200 characters altogether. Anything else is refused with the field's own error (*invalid quantity*, *invalid unit price* and so on) and nothing is saved ([what a number may look like](inventory.md#record-stock-movements)). On the order screen, an amount — a unit price, a line total or an additional cost, in the dialogs and in the inline cells — may also be written with a decimal comma: `1,50` is 1.50. A thousands separator is not read: `1 000,50` and `1.234,50` are refused, never shortened.

**Tax rate cascade** — tax rate defaults follow this hierarchy: per-item override → PO default → supplier default → workspace ordering default → 0. Set workspace-level defaults under **Settings → Ordering**. The supplier and workspace defaults fill in the rate of a new order; an existing order without a rate counts as 0 %. A rate of 0 is a rate of its own: a 0 % order, or a 0 % line on a 23 % order, has equal net and gross amounts.

**Changing the tax rate** — the price you typed stays, and the other one is worked out again:

- On an order in **Net** mode the net amounts stay and the gross ones follow.
- On an order in **Gross** mode the gross amounts stay, because they are what you paid, and the net ones follow. Example: 10 pieces at 12.30 gross on an order without a tax rate are 123.00 net and gross. Set the rate to 23 %: the gross total stays 123.00, the net one becomes 100.00, and the pieces are received at 10.00 each.
- A line of a Gross order that got a **net** price keeps the net one: a price sent net through the REST API or MCP, or carried over from a [shopping list](#estimated-prices-on-the-order) and not typed over since. So does a line that shows a gross price worked out before OSO kept typed ones. Additional costs of a Gross order always keep the gross amount.

This holds for the order's tax rate, which changes every line and additional cost that takes its rate from the order, and for the rate of a single line or cost, in the app, the REST API and MCP. Lines and costs with a rate of their own are not touched by a change of the order's rate. The order totals follow, in the order currency and in the primary currency. Once anything on the order is received, neither rate can change, so what was received keeps its cost.

**Price entry mode** — each PO has a price entry mode: **Net** (you enter net prices, gross is computed) or **Gross** (you enter gross prices, which are stored as typed, and net is worked out from them). Set at PO creation; cannot be changed afterwards.

- In **Net** mode: enter net price per item; gross is worked out from it.
- In **Gross** mode: enter the gross price per item; OSO stores it as you typed it and works out `net = gross / (1 + taxRate / 100)`. A gross unit price, line total or additional cost of 15.00 reads 15.00 afterwards, and the order's gross total is the sum of those amounts. The net amounts are rounded as everywhere (12.20 at 23 %) and are what costs are based on.
- The typed gross amount stays when you change something else on the line or the cost, such as a note, and when the tax rate changes. It is replaced when a net price is sent through the REST API or MCP. Lines priced before this was introduced keep the gross amounts they had.
- The REST API and MCP take gross prices, line totals and additional costs on such an order too, and store them as sent, so an invoice with gross amounts entered by an assistant reads exactly as the invoice does. See [API and MCP](api-and-mcp.md).

**Supplier defaults** — set a default price entry mode, tax rate, currency and platform per supplier organization (under **Organizations**). When you select a supplier in the create-PO dialog, these fields are pre-filled automatically.

**Workspace ordering defaults** — what a new order takes where its supplier has no default of its own: the price entry mode and tax rate from **Settings → Ordering**, and the workspace's primary currency. The supplier's form shows them in place of an empty field, for example *Workspace default (PLN)*, so only a supplier that differs needs a value. A later change of a default does not touch existing orders.

**Dual-entry pricing** — when you [edit an order](#editing-an-order), enter either the unit price (or gross unit price) or the line total; the other field updates automatically. When both are sent, through the REST API or MCP too, they must agree within rounding: the line total is the quantity times the unit price to the cent, or the unit price is the line total over the quantity to four decimals. A pair that does not (quantity 10, unit price 1.00, line total 100.00) is refused as *invalid unit price line total* and nothing is saved; neither value silently wins.

**A price in the details panel** — the unit price and the line total can also be [typed over where they stand](#editing-a-single-value). Changing one recalculates the other (`unitPrice = lineTotal / quantity` or `lineTotal = unitPrice * quantity`), respecting the order's price entry mode.

**Order totals** — the **Details** tab shows the net and gross value whenever at least one item or additional cost has a price, and the gross value also stands in the panel's first line. If the order currency differs from your primary currency and the order has been marked as ordered, primary-currency equivalents are shown alongside.

**Average cost columns** — the parts list has an **Avg. net cost** and an **Avg. gross cost** column (hidden by default). They show a **moving average** of the net or gross receipt cost in your workspace primary currency. Each [condition](inventory.md#condition-of-stock) of the pieces keeps its own average; the columns show them together, over all pieces whose cost is known. Every receipt that carries a cost (a received purchase order item with a price, or additional costs allocated to it) blends its unit cost into the average, weighted by the stock already on hand and the quantity received. A completed build's output blends in at the cost of the parts it consumed. A receipt or positive adjustment without a cost, such as one recorded by hand, is valued at the current average and records it, marked as such in the movement history, so the average stays unchanged ([what a movement costs](inventory.md#what-a-movement-costs)). A part that holds stock but has no average yet (stock entered by hand) takes the first receipt's cost as the average of its whole stock, rather than averaging it with the unpriced stock as if that were free ([the first known cost](inventory.md#what-a-movement-costs)). Issues, transfers and negative adjustments never change the average.

### Additional Costs (Shipping, Customs, Handling)

A purchase order can carry one or more named additional costs — shipping, customs, handling, or anything else billed at the order level rather than per line item.

- The order's **Costs** tab lists any costs already added. Add, change and remove them under the items when you [edit the order](#editing-an-order).
- Each cost line is priced the same way as a regular order item: enter a net or gross amount (depending on the order's price entry mode) and optionally override the tax rate for that line — otherwise it falls back to the order's tax rate.
- Additional costs are folded into the order's net and gross value as regular priced lines (their own tax rate contributes to the gross total, same as an item).
- At receive time, each additional cost is spread across the order's line items **proportionally to each line's net value**, using the full ordered quantity. The allocated net share is added to that item's unit cost, and the allocated gross share (reflecting that cost line's own tax rate) is added to its gross unit cost, before being recorded on the **Receipt** inventory movement — so it flows into the part's **Avg. cost** column just like the line price itself.
- **When every priced line is free** (all priced at zero, for example samples), there is no value to spread over: the costs are spread over those lines **by ordered quantity** instead. Example: two lines at 0.00, of 10 and 30 pieces, plus 40.00 of shipping: each piece is received at 1.00. As soon as one line has a value above zero, the costs follow the values as described above.
- **A line without a price takes no share** of the additional costs; its receipt takes the part's current average cost, as any receipt without a cost does. When an order has additional costs and no priced line at all, the receive dialog says before you post that those costs will not reach the cost of the received stock.
- The allocation is computed from the order's current items and costs, not from what has been received so far, so the per-unit figure stays the same across multiple partial receive sessions.
- A unit cost is kept to four decimals, so a received order can book a few cents more or less than its total when its costs do not divide evenly over its pieces.
- **In another currency.** Choose the currency next to the amount when an invoice is not in the order's. OSO converts it at the rate of the day you enter it, or of the day you put in **Exchange rate of**, and keeps that rate; the list shows the amount as you entered it, the rate and its day, and the totals count it in the order's currency. When no rate is known, OSO asks you for one, also while the order is a draft.
- Once any item on the order has been received, the costs entered until then are locked and can no longer be edited or removed (`additional-costs-locked-after-receive`), and so are the order's items and prices (see [Once anything is received](#once-anything-is-received)). Nothing they are spread over can change any more, so every receipt of the order carries the same share: an order received in full books the costs it shows (lines without a price aside, and to within the rounding of unit costs, above). A cost change made at the same moment as a receive runs before or after it, never alongside. A cost that comes later is [added separately](#a-cost-that-comes-after-the-delivery).
- **An order closed short books its additional costs only for what was received.** Each unit received carries its line's share worked out over the *ordered* quantity, so the share of units never delivered is not booked into any part's cost. Example: 10 × 1.00 plus 20.00 shipping; 4 are received, at 3.00 each (1.00 + 2.00 of shipping), and the order is closed: 12.00 is booked into stock, 24.00 was paid. Stock is not re-valued when the order is closed, because some of it may already have been used.

#### A Cost That Comes After The Delivery

A customs or courier invoice often comes when the parts are already on the shelf. Add it with **Add cost** in the order's **Costs** tab, also on an order that is received in full or closed, and in the invoice's currency. When it has to be converted, you can give the day whose rate applies; left empty it is today.

- It is spread over the lines in the same way, by their value and over the ordered quantity.
- **The share of the pieces still in stock raises their average cost.** The share of the pieces already used, returned for money or never delivered stays only on the order: what they were used in is not re-valued.
- Pieces of the order that you receive later carry their share with the receipt, and so does a [replacement](#returning-items-to-the-supplier) you were waiting for when you added the cost.
- Under the cost you see where it went: how much is **on stock**, how much comes **with what is still to come**, and how much is **only on the order**.

Example: 10 pieces came at 4.00 and 6 were used. A customs invoice of 5.00 is 0.50 for each piece: the 4 left go up to 4.50, which puts 2.00 on stock, and 3.00 stays on the order. If those 4 then go back to the supplier, they leave at 4.50.

OSO does not tell pieces of a part apart. As long as the part has as many pieces as the order brought, all of them count as still in stock, also when some that were used came from the same shelf. The cost goes to pieces in the [condition](inventory.md#condition-of-stock) they were received in, or were changed to since.

Such a cost is not edited; remove it and add it again. It can be removed, and the average cost goes back, as long as nothing of a part it raised has left stock since and nothing more of the order was received.

### Creating An Order

1. Open **Purchase Orders** from the sidebar.
2. Click **New order**. The [window that edits an order](#editing-an-order) opens empty.
3. Choose a supplier. Its currency, tax rate, price entry mode and platform are filled in, and the workspace's ordering defaults where the supplier has none.
4. Type the items and the additional costs, or leave them for later.
5. Click **Create order**. The order, its items and its costs are created together; when something cannot be saved, no order is created and everything you typed stays.

The order starts in **Draft** status and opens in the details panel.

You can type the items first and choose the supplier after them: its defaults are filled in then, and what
you typed stays, a field of the order as well as a price. A price you typed is net or gross as the **Price
entry mode** says when you save, so look at that field after you choose the supplier.

**Order numbers.** The order number is pre-filled with the next free `PO-<year>-<nnn>`: one above
the highest number of that form used this year, so deleting an order never makes a new one repeat a
number that is still in use. An order number is unique within the workspace: creating or renaming
an order to a number another order already has is refused with *This order number is already used
by another order.* When you leave the pre-filled number and somebody takes it before you save, the order gets
the next one. An order may also have no number at all.

**Platform.** When a purchase goes through a marketplace such as Allegro, AliExpress or eBay, the
supplier is the seller you bought from and **Platform** names the marketplace; leave it empty for a
purchase made directly. The field suggests the platforms your earlier orders used, so one platform
keeps one name. In the order list, the **Platform** column (hidden by default, turn it on in the
column settings) and the **Platform** filter show the orders, and so the sellers, of one platform;
the search box finds it too. The platform can be changed at any time, also after a receipt. A supplier you always buy from through one
marketplace can have a **Default platform** in its form under **Organizations**: choosing the supplier
fills it in, unless you have typed a platform yourself. Existing orders do not change with it.

**A supplier you do not have yet.** Type its name in the **Supplier** field: when no supplier has
that name, the last entry of the list is **Create supplier "…"**. It adds the name to
[Organizations](organizations.md) with the **Supplier** role and chooses it for the order; the other
fields keep what you typed. Type a **Platform** too, and a checkbox under it keeps it as the new supplier's
default. If an organization with that name exists but is not a supplier (a manufacturer,
for example), the entry is **Use "…" as a supplier** and gives it the role. Letter case and extra
spaces do not make a new name. The same works when you edit an order, add a part to a new order from the
parts list, and add a part's price by hand. It needs the right to change organizations
(**organizations:write**); without it the list shows only the suppliers there are.

### Adding Items

1. [Edit the order](#editing-an-order).
2. In the field above the items, type a part's catalog number or description and choose it. It becomes a new row: enter a quantity, and optionally a supplier SKU, a price (net or gross depending on the PO's price entry mode), a tax rate of its own and a note. For a tool or an instrument, click [**Equipment**](#ordering-equipment). For something that is neither, click **Other item** and describe it. A part that is not [divisible](parts.md) takes a whole quantity, here and on shopping lists (including the restock and shortage adds); a fraction is refused. A free-text line takes any quantity and always has a description: an edit that clears it is refused. The **Supplier SKU** is the supplier's own number for the item; you can correct or clear it later in its cell.
3. Save the order.

An item whose part is not recommended for new designs, in its last time buy or obsolete shows the part's
[lifecycle status](parts.md#lifecycle-status) beside it, as it is now. The mark blocks nothing: the part
can still be ordered. Through the API and MCP each item carries it as
`partLifecycleStatus`.

### Ordering Equipment

Tools, instruments and their accessories are [equipment](equipment.md), not parts. Order them as such, and receiving them makes their records:

1. [Edit the order](#editing-an-order) and click **Equipment** above its items.
2. Leave **New equipment** and type a name, or choose the record you buy more of, for example further probes of a kind you have.
3. Enter a whole quantity and the price, and save. Whether a line is equipment, and of which record it buys more, cannot be changed
   afterwards: remove the line and add it again.

When it arrives, [receive it](#receiving-items) like everything else. Under each line of equipment, choose what the pieces become:

- **A record for each piece**: for devices. Enter the serial number of each. At most 50 at once.
- **One record with the quantity**: for small accessories that are all alike.
- **Add to a record there is**: its quantity goes up; it keeps its place, its serial number and its warranty. It has to be **Working**.

New records can get a location and a warranty. Choose **No location** when you do not know the place yet, and
[set it on the record](equipment.md#add-and-edit-equipment) later.
For the warranty enter its length in months, counted from the received date, or its last day.
Supplier, order, day and price come from the order, the price with its share of the [additional costs](#additional-costs-shipping-customs-handling).

Equipment never counts as stock and changes no part's average cost. Shopping lists hold only parts.

### Equipment You Bought Earlier

Orders from before OSO knew equipment hold your instruments as **Other item**. Make their records from there instead of typing
the purchase again:

1. Open the order in the details panel. It can be **Received**, **Closed**, or **Ordered** with a part of it received.
2. In **Items**, click **Add to equipment** at the item.
3. Choose what its pieces become, as for [new equipment](#ordering-equipment), and where they are, if you know it: **No location** is
   fine, and can be changed on the record later. Confirm with **Add to equipment**.

The records get the supplier, the price and the day of the delivery they came with. A warranty in months counts from that day. The order
keeps its quantities, prices, costs and status; the item is **Equipment** from then on, so a [return](#returning-equipment) and
what is still to come work as for any other equipment.

- All received pieces get a record, except those you returned and those that were [no longer there](#entering-past-purchases).
- If you typed a record for the same instrument before, delete that one first. Adding to it would count the piece twice.
- An item of a fraction, such as 2.5 m of cable, cannot be equipment.

**Undo adding**, in the same place, deletes these records, takes off what was added to one, and makes the item an **Other item** again. It is
refused once the state or the quantity of one of the records was changed or more of the item was received since, and while a record it would
delete has [files](api-and-mcp.md#files-of-a-record).

An item that is **Equipment** already has **Add to equipment** too when some of its pieces came without a record, which can happen
while OSO is being updated.

### Adding Multiple Items At Once

While you [edit an order](#editing-an-order), click **Add multiple items** above its items to open the part picker wizard. This is a two-step flow:

**Step 1 — Select parts.** A full-featured parts list opens in a dialog. You can search, filter by category or manufacturer, sort and resize columns, and configure which columns are visible — the same way as the main parts list. Column layout is saved independently per context. Parts already on the order are shown with an **Already on order** badge; you may still select them. Select parts using the checkbox column, then click **Set quantities**.

**Step 2 — Set quantities.** Each selected part appears in a table with a quantity input (default: 1). Parts already on the order are flagged. Click **Add item(s)** to put them into the order's table, where you add their prices. They are saved with the order.

- **Back** returns to step 1 with your selection and quantities preserved.
- If a selected part is already on the order, its existing quantity is incremented rather than creating a duplicate line; the line keeps its unit price, supplier SKU, tax rate and notes.
- An assistant or API client can add a whole invoice this way, each line with its own price, supplier SKU, tax rate and note. Such a line is always a line of its own, so the order reads like the invoice. See [API and MCP](api-and-mcp.md).
- Through the API and MCP the add is all or nothing, as on a shopping list: a part named twice ends as one line holding the sum, and two adds sent at the same moment each add their quantity.

### Marking An Order As Ordered

When you have submitted the order to the supplier, click **Mark as ordered** in the detail panel. The window asks for the order date, filled in with now; change it when the order was placed earlier (see [Entering Past Purchases](#entering-past-purchases)). The status advances to **Ordered**.

An ordered order always has an order date, and it cannot be in the future. The order dialog shows it in your local time. You can move it to an earlier day (orders are often recorded after they were placed); clearing it is refused (*order date required*), and so is a later day (*invalid order date in future*), allowing for time zones ahead of UTC.

Until anything on it is received, you can still add, edit, or remove items on an ordered order, and change its prices. Each change moves the **On order** column in the parts list by exactly that much: adding an item raises it, a lower quantity lowers it, and removing an item takes its quantity out. An item that came from a shopping list goes back to counting as **Planned** when you remove it, since the shopping list item still exists.

### Entering Past Purchases

To enter the invoices of past months or years, give each order the day it was really placed and each delivery the day it arrived. **Enter the oldest purchase first**: the average cost counts deliveries in the order you enter them.

1. Create the order and add its items and additional costs as usual. In a foreign currency this works also when there is no exchange rate for today.
2. Click **Mark as ordered** and set the order date to the day on the invoice.
3. Click **Receive items** and set the **Received date** to the day the delivery arrived.
4. Under **No longer in stock** enter, for each line, how many of the pieces are not there any more. When all of them are gone, the line needs no location.
5. Save, and go on with the next purchase.

The order then stands on that day in the order list and in the part's purchase history, and its amounts in your primary currency are worked out at that day's exchange rate. When there is no rate for that day, OSO asks you for it, naming the day. The delivery stands on its own day on the order and in the part's movement history, where OSO also says when you entered it, and its cost is converted at the rate of that day.

**What a past delivery does to the average cost.** The average changes from the moment you enter it, and what was already used keeps its cost. Example: 10 pieces came in March at 4.00 and 6 of them went into a build in June. In December you enter an invoice of two years ago, 10 pieces at 1.00. The 14 pieces in stock are now worth 26.00, an average of 1.8571, and the build still costs 24.00: together the 50.00 you paid. Had you entered the old invoice first, the build would have taken pieces at 2.50.

**Pieces that are no longer there.** They count as received: the order is complete and the purchase is in the part's history. But they change neither the stock nor the average cost, and what they cost stays only on the order. Example: 4 pieces are in stock at 4.00, and you enter an old invoice of 10 pieces at 1.00. With all 10 gone, there are still 4 at 4.00. With 7 gone, 3 come in, and there are 7 at 2.7143. Taking the gone pieces out afterwards with an adjustment would leave their old price in the average.

- An additional cost is spread over all pieces ordered, as always; the share of the gone ones stays on the order, also of a cost that comes later.
- Gone pieces cannot be returned to the supplier.
- The order's list of receipts shows both numbers, and such a receipt can be [undone](#undoing-a-receipt) as any other. A line that brought nothing into stock can be undone whatever was used since.

**Pieces you have already counted in by hand.** Do not add them a second time. When they were entered without a cost, receive the whole invoice and then correct the count: 40 pieces counted in by hand, 100 received at 3.00 and the count set back to 40 give 40 pieces at 3.00, because [the first known cost](inventory.md#what-a-movement-costs) prices the whole stock. When they already have a cost, enter the pieces of this invoice that you counted in before as **No longer in stock**, so that only the others come in.

- The date can be any earlier day, but not a later one than today.
- A generated order number carries the year in which you enter the order. Type another number when you create the order if you want the year of the purchase.
- An additional cost in **another currency than the order's** still needs a rate for today while the order is a draft, because its amount is shown in the order's currency. Add such a cost after marking the order as ordered.
- The received date can be neither in the future nor before the day the order was placed. The order's own **Received** date is the day of its latest delivery, also when you enter the deliveries in another order.
- A received date can be [changed afterwards](#changing-a-received-date).
- Returns, builds and stock-takes always take today's date. A [movement recorded by hand](inventory.md#record-stock-movements) can have a past one.
- Through the REST API and MCP, send the dates as `orderedAt` (`2024-03-05T12:00:00Z`) when marking the order as ordered and `receivedAt` when receiving, and the pieces that are gone as an item's `goneQuantity`, with your `timeZone` if the day should be judged there and not in UTC.

### Once Anything Is Received

As soon as the first item of an order is received (in full or in part), the order is fixed, so that **On order**, **Planned** and the costs booked into stock always agree with it:

- item quantities and prices can no longer change, and items can no longer be added or removed;
- the additional costs entered so far, the supplier, the order number, the tax rate and the order date can no longer change;
- the order can no longer be reverted to draft, cancelled or deleted; it can still be [closed](#closing-an-order-short).

Only the order's **notes**, the **supplier order number**, the **platform** and its [**parcels**](#tracking-parcels) can still be edited, also once the order is **Received** or **Closed** (an invoice number often arrives after the delivery), and [a cost that comes later](#a-cost-that-comes-after-the-delivery) can still be added. The details panel hides the buttons for what is no longer allowed and its **Items** and **Costs** tabs say why, **Edit order** shows the whole order with only those as editable, and the order's **Delete** button is disabled. The same rules apply through the API and MCP, which answer `order-locked-after-receipt`, or `order-already-received` and `order-closed` once the order is received or closed. A cancelled order cannot be edited at all.

### Tracking Parcels

Once an order is placed you can write down the parcels it comes in, and open each one's tracking page with a click. In the order's **Parcels** tab:

1. Click **Add parcel**.
2. Choose the carrier: InPost, DPD, DHL, GLS, UPS, FedEx, Poczta Polska / Pocztex, Orlen Paczka, Allegro or Raben.
3. Enter the tracking number and press **Enter** or **Save**. Spaces in it are dropped.

The number is then a link to that carrier's public tracking page. For a carrier that is not on the list choose **Other** and paste the link from the seller's email; it starts with `https://` or `http://`, and the number is optional.

- An order can have any number of parcels. **Edit** changes one where it stands, and the button beside it removes it.
- The same table is in **Edit order**, saved with everything else.
- The orders list shows the number in its **Parcels** column, or how many there are when there are several. The search box finds an order by a tracking number.
- Parcels can be added and changed until the order is cancelled, also once it is **Received** or **Closed**. A draft takes none. An order [reverted to draft](#reverting-an-order-to-draft) keeps those it has, and they can be changed again when it is placed again.
- A parcel changes nothing else: not the order's status, not what was received and not the stock.

OSO sends nothing to the carrier and does not ask it for the parcel's status; only your browser opens the page when you click the link.

### Reverting An Order To Draft

If you need to make changes after marking an order as ordered, click **Revert to draft** in the **⋯** menu of the detail panel. This moves the order back to **Draft** status, clears the recorded order date, and returns the on-order quantities to planned. An order with anything received cannot be reverted, and the button is not shown.

### Closing An Order Short

When a supplier will not deliver the rest of an order (a line was cancelled, or out of stock for good), click **Close order** in the **⋯** menu of the detail panel of an ordered order that has anything received. The order ends with what was delivered: whatever was not delivered leaves the **On order** column in the parts list, nothing more can be received, and the order shows as **Closed**, with its received quantities. A closed order is final, like a received one: it cannot be reverted or deleted, and only its [notes, supplier order number and platform](#once-anything-is-received) can still be edited; only a [return for a replacement](#returning-items-to-the-supplier) opens it again. Its additional costs stay booked only for what was received ([Additional costs](#additional-costs-shipping-customs-handling)).

### Cancelling An Order

An ordered order with nothing received yet can be cancelled with **Cancel order** in the **⋯** menu of the detail panel. Its whole quantity leaves **On order** and the order shows as **Cancelled**; it cannot be received or edited afterwards, but it can still be deleted. Once anything is received, the order can only be closed. To change an order rather than abandon it, [revert it to draft](#reverting-an-order-to-draft) instead.

**Shopping list items on cancel and on close.** Cancelling an order hands its shopping list items back, exactly as deleting it does: they count as **Planned** again with their own quantity, lose their **On order** badge, and can be converted to an order again; a list that was [**Ordered**](#open-and-ordered-lists) is open again. The cancelled order keeps its lines for the record. Closing an order short does not: its shopping list items stay on the closed order, and what was not delivered is not put back on any list. If you still need it, add it to a list again.

The order list can be filtered by status, one or several at once: Draft, Ordered, Received, Closed and Cancelled. It can also be filtered by **Net value**; **≠** and **∉** (not between) show the orders without a total too. A value that is not a number is refused.

### Deleting An Order

Draft orders, ordered orders with nothing received yet, and cancelled orders can be deleted with **Delete** in the **⋯** menu of the order's row or of its detail panel. An order with anything received cannot be deleted.

Deleting a draft order takes its items out of the **Planned** column in the parts list; deleting an ordered order takes them out of **On order** (a cancelled one has already left it). Shopping list items that the order's items came from count as **Planned** again, with the shopping list item's quantity, since those shopping list items still exist.

### Receiving Items

When parts arrive:

1. Click **Receive items** in the detail panel.
2. For each item, enter the quantity received and choose a destination storage location using the tree picker. If the part has a default location set, the picker is pre-filled with that location; a part without one gets the [workspace default location](inventory.md#workspace-default-location), if set. The picker shows your full location hierarchy — click the arrow to expand a node, or type in the search box to filter by name. A part needs a location; [equipment](#ordering-equipment) can have **No location**.
3. The pieces are booked as **New**; choose another [condition](inventory.md#condition-of-stock) for a line that brings used, NOS or salvaged ones.
4. The **Received date** is filled in with now. Change it when the delivery arrived on an earlier day ([Entering Past Purchases](#entering-past-purchases)); in a foreign currency the rate of that day applies.
5. When the received date is in the past, each line also has **No longer in stock**: how many of the pieces are not there any more. Beside it you see how many of the part are in stock now.
6. Save.

With Claude connected to OSO, an order can also be received in the conversation, in a form like this dialog ([Receiving a purchase order in the conversation](api-and-mcp.md#receiving-a-purchase-order-in-the-conversation)).

Each received item creates a **Receipt** inventory movement automatically. Items with a checkmark (✓) are fully received.

When all items reach their full ordered quantity the order status advances to **Received** automatically.

Partial receives are supported — you can receive in multiple sessions until the order is complete. If the rest will never come, [close the order](#closing-an-order-short).

**More than ordered.** Suppliers sometimes send more than ordered — a full reel or tape length, or free extras. You can receive more than is outstanding: the dialog warns under the quantity before you save, and the API and MCP list the item under `overDeliveries` in their answer. Everything received goes into stock, only what was outstanding leaves **On order**, and the line's cost is spread over every unit received, so the unit cost goes down: 12 received of 10 ordered at a line cost of 10.00 come in at 0.8333 each. Extra units that arrive after the line was already received in full come at no cost, so the line's cost is booked exactly once.

A receive is all or nothing: if any item is refused (for example an archived location, or a fraction of a part counted in whole units), nothing from that save is booked, so you can correct it and save again. If the same receive is sent twice — from two tabs, or by an assistant or API client that retries — the second one sees the first: once the order is received in full it is refused with "already received", but a repeated partial receive is booked again, as more of the item, and is flagged as an over-delivery once it goes past the ordered quantity. An assistant or API client avoids that by sending a `requestId` of its own with the receive: a repeat with the same id receives nothing and answers what the first one did ([request ids](api-and-mcp.md)). The same holds for **Mark as ordered**, **Revert to draft** and deleting an order: a repeated request is refused and changes no quantity.

### Changing A Received Date

A delivery saved with the wrong day, for example an old purchase entered as received today, can be given the right one. Click **Change date** at the entry in the order's **Receipts** tab, set the **Received date** and click **Save date**. It works whatever happened to the pieces since, also when they were moved, used or returned, and on an order that is received or closed.

- Only the date changes: on the entry, in the parts' movement history, and the order's own **Received** date where it follows from it. The stock, the average cost and the exchange rate stay as they were booked, also in a foreign currency.
- The date can be neither before the day the order was placed nor after the day you entered the delivery. The entry goes on saying when it was entered.
- The order's **Received** date is the day of its latest delivery. An order [closed short](#closing-an-order-short) keeps the day it was closed until its latest delivery has a date set by hand.
- A receipt that was undone cannot be changed, and neither can one saved before receipts were listed on the order.

To have the exchange rate of another day, [undo the receipt](#undoing-a-receipt) and receive again.

### Undoing A Receipt

A delivery saved by mistake, on the wrong order or in the wrong quantity, can be taken back while its pieces are in stock. The order's **Receipts** tab lists what was received and when, one entry for each **Receive items** you saved. Click **Undo** at the entry and confirm.

- The pieces leave stock, from where the receipt put them.
- The [average cost](inventory.md) becomes what it would be without the receipt, also when other deliveries came since.
- The order waits for the pieces again. One that was already received in full or closed is **Ordered** again, and waits for everything it has not received, including replacements that closing it gave up. If the order was closed more than once, what an earlier closing gave up stays given up.
- Nothing is erased: the entry stays, marked **Undone**, and the part's movement history shows the receipt and an **ISSUE** whose **Source** says *Receipt undone*.
- [Equipment](#ordering-equipment) records that the receipt made are deleted, and what it added to a record is taken off. The question before you confirm names them.

A whole receipt is undone, not a part of it. To correct a quantity, undo it and receive again.

Sometimes a receipt can no longer be undone. OSO then changes nothing and says why:

- **Some of the part left stock since**: it was issued, used in a build, returned to the supplier or adjusted down. OSO does not tell pieces of a part apart, so this counts also when the pieces came from another location. A return recorded by mistake can be [undone](#undoing-a-return) first. Otherwise correct the quantity with an [adjustment](inventory.md#adjustment-reasons) instead.
- **The pieces are not where the receipt put them**, or are in another [condition](inventory.md#condition-of-stock). Move them back and try again.
- **A started build has reserved them.**
- **The same item was received again later.** Undo the later receipt first. "Later" always means entered later, whatever date the receipts carry.
- **An additional cost was added after it.** [Remove that cost](#a-cost-that-comes-after-the-delivery) first.
- **The state or the quantity of its equipment was changed since**, for example it was lent, broke or was sold, also when that was changed back. Moving it to another location is no obstacle.
- **A record it would delete has [files](api-and-mcp.md#files-of-a-record).** Delete them first, if you mean to lose them.

Receipts saved before this function came to OSO are not listed and cannot be undone. When an order has only such receipts, the tab says so.

### Returning Items To The Supplier

A damaged or wrong part that was already received can go back to its supplier:

1. Open the order and click **Return** at the item in the **Items** tab. The button is there as long as some of what was received has not been returned.
2. Enter the quantity, and choose where the pieces are taken from and in which [condition](inventory.md#condition-of-stock) they are. A single location or condition is filled in for you. Only pieces that no started build has reserved can go back.
3. Choose what you get **in return**:
   - **Money back** (the default): the order stays as it is.
   - **A replacement**: the pieces are **On order** again and the order is open until you receive them, also when it was already received or closed. Receive them with **Receive items**, as any delivery; they come in at the price of the pieces they replace, plus their share of a cost [added in the meantime](#a-cost-that-comes-after-the-delivery).
4. Add a reason if you like, and save.

The **Received** quantity does not change; what was returned, and what is still to come, is shown under it. The returns are listed in the **Returns** tab with their date, location, condition, reason and what became of them, and each is in the part's movement history as an **ISSUE** whose **Source** says *Returned* with a link to the order.

**Cost.** The pieces leave stock at the price they came in at, with their share of the order's [additional costs](#additional-costs-shipping-customs-handling), not at the average. Example: 10 pieces at 4.00 and 10 at 8.00 have an average cost of 6.00; when the ten at 8.00 go back, the average is 4.00 again. If the item came in several receipts at different costs, their average is used. A cost [added after the delivery](#a-cost-that-comes-after-the-delivery) goes back with the pieces that carry it, each with its whole share. The average never goes below zero.

The order's totals stay what was ordered. OSO does not track the parcel or the refund. If the replacement never comes, [close the order](#closing-an-order-short). A return recorded by mistake can be [undone](#undoing-a-return).

### Returning Equipment

Equipment goes back with the same **Return**. When the item became several records, choose which one goes back.

- A device, or the last pieces of an accessory, becomes **Returned** and leaves its location. Of an accessory with a quantity, the quantity goes down.
- It can go back also when it is broken, in repair or lent; not when it was sold or retired.
- **A replacement** for a device gets a record of its own when you receive it, with its own serial number and warranty, and the two
  records link to each other. Replacements of accessories go back into the record they were returned from.

[Undoing the return](#undoing-a-return) puts the record back as it was, unless its state or quantity was changed since.

### Undoing A Return

A return recorded by mistake can be taken back as long as nothing followed it. Click **Undo** at the return, in the **Returns** tab, and confirm.

- The pieces are back in stock, where they were taken from and in the same condition. If you already put them back with an adjustment, take that adjustment back first: undoing adds them again.
- The [average cost](inventory.md) becomes what it would be without the return, also when other deliveries came since. Example: 10 pieces at 4.00 and 10 at 8.00 have an average cost of 6.00; returning the ten at 8.00 makes it 4.00, and undoing that makes it 6.00 again.
- The order no longer waits for the replacement. One that the return had opened again is **Received** or **Closed** as before, unless it waits for something else.
- Nothing is erased: the return stays in the list, marked **Undone**, and the part's movement history shows the **ISSUE** and a **RECEIPT** whose **Source** says *Return undone*.

A whole return is undone, not a part of it. To correct a quantity, undo it and return again.

Sometimes a return can no longer be undone. OSO then changes nothing and says why:

- **Some of the part left stock since**: it was issued, used in a build, returned to the supplier again or adjusted down. OSO does not tell pieces of a part apart, so this counts whichever pieces they were. Correct the quantity with an [adjustment](inventory.md#adjustment-reasons) instead.
- **The item was received again later**, for example the replacement came. Undo that receipt first.
- **More of the item was returned later.** Undo the later return first.
- **An additional cost was added after it.** [Remove that cost](#a-cost-that-comes-after-the-delivery) first.
- **The location is archived** or no longer takes stock. Unarchive it, or let it take stock again.

Returns recorded before this function came to OSO stay in the list without **Undo**.
