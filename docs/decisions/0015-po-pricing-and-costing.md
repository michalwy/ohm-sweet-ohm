# 0015 PO Pricing and Multi-Currency Costing

- Status: Accepted
- Date: 2026-06-08
- Amended: 2026-12-16 (#382), see *Amendments* at the end
- Amended by: [ADR 0049](0049-condition-of-stock.md) (2026-12-25, #627): each condition of a part's
  stock has its own average cost
- Amended by: [ADR 0050](0050-returns-to-suppliers.md) (2026-12-25, #423): pieces returned to the
  supplier leave at what they came in at, which moves the average
- Amended by: [ADR 0052](0052-undoing-a-receipt.md) (2026-12-25, #713): undoing a receipt puts the
  average back to what it would be without it

## Context

ADR-0014 introduced purchase orders with optional `unitPrice` and `currency` per item, but left workspace-level pricing policy undefined. As POs accumulated real pricing data, several gaps became apparent:

1. No way to compare costs across orders denominated in different currencies.
2. No gross/net distinction — tax rates vary significantly across suppliers and regions.
3. No audit trail for what a part actually cost when it was received.
4. No parts-list column showing average historical cost.

## Decision

### Workspace Primary Currency

Every workspace has a required `primaryCurrency` (ISO 4217 code). It is set at workspace creation and **cannot be changed afterwards**, because changing it would silently invalidate all stored primary-currency amounts.

Existing workspaces at migration time are defaulted to `EUR`.

### Net/Gross Model

Prices are stored as **net** (before tax). Gross is always computed: `gross = net × (1 + taxRate / 100)`.

Tax rate (`taxRate`) can be set at the PO level and overridden per item. The effective tax rate for an item follows this cascade:

```
item.taxRate → order.taxRate → supplier.defaultTaxRate → workspace.defaultTaxRate → 0
```

### Price Entry Mode

Each PO has a `priceEntryMode` field (`"net"` or `"gross"`, default `"net"`), set at creation and **immutable** afterwards (like currency).

- **Net mode**: user enters net price; gross is computed.
- **Gross mode**: user enters gross price; net is back-calculated as `net = gross / (1 + effectiveTaxRate / 100)` and stored.

The DB always stores net. Gross is always derived at query/display time.

### Price Entry Mode and Tax Rate Defaults

Default `priceEntryMode` and `defaultTaxRate` can be configured at two levels:

1. **Supplier (Organization)**: per-supplier defaults applied when creating a new PO for that supplier.
2. **Workspace ordering defaults**: fallback when the supplier has no defaults. Managed via Settings → Ordering.

When a supplier is selected in the create-PO dialog, `priceEntryMode` and `taxRate` are auto-filled from the supplier's defaults, falling back to workspace defaults. A supplier can also have a default platform (#782), which has no workspace fallback.

### PO Currency

Each purchase order carries an optional `currency` field. If set, all items on that order are assumed to be in that currency unless a per-item currency override is present.

### Two-Currency Display

Whenever a PO's currency differs from the workspace primary currency, amounts are displayed in both:

- In the PO details panel, tab *Details*: net and gross totals in PO currency plus primary-currency equivalents; the gross total in PO currency also stands in the panel's header (#802).
- In the PO list: optional `Net value` and `Gross value` columns (in PO currency) plus `Net value (EUR)` and `Gross value (EUR)` columns (in primary currency). All four are hidden by default.

### Exchange Rates

Exchange rates are fetched from the **Frankfurter API** (https://api.frankfurter.app), which publishes ECB reference rates. Rates are cached in the `ExchangeRate` DB table, keyed by `(baseCurrency, quoteCurrency, date)`.

The rate date used for a PO is `orderedAt`. Draft orders (no `orderedAt`) use today's rate for preview purposes; that rate is not frozen until the order is marked as ordered.

Frankfurter returns the nearest preceding business-day rate for weekends and holidays. That rate is stored under the requested date key, so weekend dates map to the most recent available rate.

### Inventory Cost Tracking

When a PO item is received:

- `InventoryEntry.unitCost` — net unit price from the PO item.
- `InventoryEntry.costCurrency` — effective currency (item override → PO currency).
- `InventoryEntry.unitCostPrimary` — `unitCost` converted to the workspace primary currency at the `orderedAt` exchange rate. Stored once and never recalculated, so it represents the historical cost at receive time.

If the exchange rate is unavailable at receive time, `unitCostPrimary` is left `null`.

### Additional Costs Allocation

A purchase order may carry one or more `PurchaseOrderAdditionalCost` rows (label + net amount, in the order's currency) representing order-level costs not tied to a specific line — shipping being the most common, alongside customs, handling, etc.

Each additional cost line is priced exactly like a PO item: an entered amount (net or gross depending on the order's `priceEntryMode`, mirroring the item price entry UI) plus an optional per-row `taxRate` override, with the same effective tax rate cascade as items (`row.taxRate → order.taxRate → 0`). `grossAmount`, `amountPrimary`, and `grossAmountPrimary` are computed and frozen the same way as `PurchaseOrderItem.lineGrossValue` / `lineNetValuePrimary` / `lineGrossValuePrimary`, and recomputed whenever the order's exchange rate is re-resolved (mark-ordered, revert-to-draft, `orderedAt` change). Order totals (`totalNetValue`, `totalGrossValue`, and their primary-currency equivalents) fold additional cost lines in as regular priced lines alongside items.

At receive time, each additional cost is distributed across the order's line items proportionally to line net value, using the full ordered quantity (not the quantity received so far). When every priced line has a net value of zero (free samples), the costs are spread over those lines by ordered quantity instead, so they still reach the cost of stock; lines without a price take no share, and the receive dialog warns when an order has additional costs and no priced line (#493, 2026-12-17, owner delegated: recommended option). Net and gross totals are allocated separately — using the same lineNetValue weights — so that each cost row's own effective tax rate carries through to the gross unit cost:

```
eligibleLineNetSum = Σ lineNetValue over items whose currency matches the order currency
allocatedNetShare(item) = Σ(cost.amount) × (item.lineNetValue / eligibleLineNetSum)
allocatedGrossShare(item) = Σ(cost.grossAmount) × (item.lineNetValue / eligibleLineNetSum)
perUnitAllocatedNet(item) = allocatedNetShare(item) / item.quantity
perUnitAllocatedGross(item) = allocatedGrossShare(item) / item.quantity
```

`perUnitAllocatedNet` is added to the item's `unitPrice` before deriving `InventoryEntry.unitCost` / `unitCostPrimary`. `perUnitAllocatedGross` (converted to the primary currency) is added to the item's per-unit gross primary cost before deriving `InventoryEntry.unitGrossCostPrimary`. Because the formula only depends on static order/line state, the per-unit figures are naturally stable across multiple partial receive sessions — no separate "locked at first receive" snapshot is needed.

Once any item on the order has `receivedQuantity > 0`, the additional costs there are become immutable (update/delete are rejected) — consistent with `unitCostPrimary` being frozen at receive time (see below). Since #714 a cost can still be added then; see *Amendments*, 2026-12-25.

**An order closed short books its additional costs only for what was received** (#466, 2026-12-17, owner delegated: recommended option). The per-unit share is worked out over the ordered quantity, so the share of units never delivered is booked into no part's cost: 10 × 1.00 plus 20.00 shipping, 4 received (3.00 each) and the order closed books 12.00 of the 24.00 paid. The rule stays: re-valuing stock when an order is closed was considered and left out, since it would change the average cost of stock that may already have been used, for an amount that is small and rare.

### Average Part Cost

A new **Avg. cost** column is available in the parts list (hidden by default; Parts read access is enough since #210, see *Amendments*, 2027-01-01). It shows the weighted-average net unit cost in the workspace primary currency:

```
avgCost = Σ(quantity × unitCostPrimary) / Σ(quantity)
```

Only `RECEIPT` inventory entries with a non-null `unitCostPrimary` are included. The column is always expressed in the primary currency.

## Consequences

- `Workspace.primaryCurrency` is immutable after creation. There is no migration path to change it; a new workspace must be created if the primary currency was set incorrectly.
- `PurchaseOrder.priceEntryMode` is immutable after creation. It determines how prices were entered but does not affect storage — net is always stored.
- `ExchangeRate` is a global table (not workspace-scoped) because exchange rates are the same for all workspaces. The Frankfurter API is called at most once per `(from, to, date)` triple; subsequent requests are served from the DB cache.
- Gross amounts are never stored — they are always computed from stored net prices. This means historical gross values reflect the tax rate configuration *at query time*, not at order time. This also means back-calculating net from gross at item save time uses the tax rate at the moment of saving, not at order time — so editing the tax rate of an item after creation will change the stored net.
- Parts received before this migration have `unitCostPrimary = null` and are excluded from the average cost calculation.
- See ADR-0014 for the foundational purchases workflow this builds on.

## Amendments

### 2026-12-16 (#382): what the code does now

The decisions above stand, but these statements no longer describe the code. The user guide
(`docs/user-guide/purchasing.md`) is the current description.

- **Gross amounts are stored.** Every line and additional cost keeps its gross amount (and the
  primary-currency twins) beside the net one. A change of the order's tax rate recomputes them for
  the lines and costs that take their rate from the order (#374). The paragraph above, "Gross amounts
  are never stored", and the "always computed" wording, no longer hold.
- **The average cost is a moving average**, kept on the part and updated at every receipt that carries a
  cost: `new = (old × stockBefore + unitCostPrimary × qty) / (stockBefore + qty)`, with a negative
  stock before counted as zero. It is not the `Σ(quantity × unitCostPrimary) / Σ(quantity)` formula
  above. A receipt without a cost leaves the average unchanged, so its stock is valued at the old
  average. Issues, transfers and adjustments never change it. The gross average is kept the same way.
- **Currency per item is not offered.** The `currency` column of an item exists and the cost logic
  reads it, but neither the UI nor the REST/MCP operations set it: an item is priced in its order's
  currency. An order without a currency is priced in the primary currency, and a receipt records its
  cost in it (#373).
- **Additional costs** are locked once an item has been received, and since #407 (the owner,
  2026-12-16) so are the items, their prices and the order's other fields: only the notes, the
  supplier's order number and (since #435) the platform change after the first receipt, and the order can no longer be reverted to draft or deleted. The
  allocation is still not a snapshot, but nothing it is computed from can change once a receipt has
  used it, so every receipt of an order carries the same share.

### 2026-12-17 (#411): exchange rates follow the receipt (the owner, 2026-12-16, Q10)

These replace the "Exchange Rates" section and the `orderedAt` rule for `unitCostPrimary` above.

- **The receipt's day governs the cost.** A receipt converts its unit cost into the primary currency
  at the rate of the day it is received (the receiver's calendar day, from the time zone the UI or an
  API caller sends; UTC otherwise), not at the order's rate. The order's own primary-currency totals
  are still priced at its order day's rate; they are an estimate of what the receipts will cost.
- **The receipt keeps the rate it used**: `InventoryEntry.exchangeRate`, `exchangeRateSource`
  (`PROVIDER` or `MANUAL`) and `exchangeRateDate` (the day the figure is for). The movement history
  shows it.
- **A receipt can carry a rate typed for it** (`exchangeRate` on receive). It applies to the order's
  currency, is stored on the receipt as `MANUAL`, and is not saved as the workspace's rate. It is
  refused (`exchange-rate-not-needed`) on an order in the primary currency.
- **Manual rates belong to a workspace**: `WorkspaceExchangeRate`, keyed by workspace, pair and day,
  with who set it. A workspace's manual rate wins over the provider's for that workspace only.
  `ExchangeRate` stays the provider's cache, shared by every workspace; rows saved by hand before
  this change stay there as cached figures (the migration only adds).
- **Order of lookup:** the workspace's manual rate for the day, then the provider's cached rate, then
  the provider (ECB reference rates through Frankfurter v2,
  `api.frankfurter.dev/v2/rate/{from}/{to}?date=…&providers=ecb`) with a time limit
  (`OSO_EXCHANGE_RATE_TIMEOUT_MS`, 5 s). Fetching happens before the receipt's transaction, never
  inside it. A receipt whose part needs a rate nobody can give fails as a whole with
  `exchange-rate-unavailable` (with the pair and day), and nothing is received.
- **Unpublished days are not frozen.** The provider answers a day it has not published (a weekend, a
  holiday, today before the release) with an earlier figure. That figure is cached under its own day
  (`providerDate`), and under the requested day only once that day is over, so today never keeps
  yesterday's rate after today's is published.
- **An order shows its estimated rate**: the latest stored rate on or before its order day (today for a
  draft), manual or provider, without fetching.
- **An ordered order has one rate day** (#501): `PurchaseOrder.rateDay`, the calendar day it was
  marked as ordered on in the time zone of whoever marked it. Every later edit that needs the order's
  rate (an item or additional cost added or repriced, a tax change) uses it; reverting to draft clears
  it. Orders ordered before the column existed keep their UTC order day. A draft is priced at today's
  UTC rate; marking it as ordered prices it again. Since #787 the day can be an earlier one, and a
  draft does without a rate (see below).
- **The rate day follows the order date only to another day** (#520): an update that moves
  `orderedAt` to another calendar day makes that day the rate day and converts the order again; the
  two dates are compared in the caller's time zone when it is known (the order dialog sends it) and
  in UTC otherwise. `orderedAt` sent back unchanged, or moved within its day, keeps the rate day and
  converts nothing, so a client that reads an order and saves it with new notes changes no figure.
  The order dialog sends the date only when it was edited. An update that needs a rate and finds
  the order's rate day or currency changed after the rate was looked up answers
  `concurrent-change-try-again`.
- **Gross follows a tax change without a rate** (#501): when the order's tax rate changes and no rate
  is available for its day, a row's primary-currency gross is its primary-currency net plus the tax.
- `get_exchange_rate` may fetch and cache, so it needs `purchase-orders:write`; it returns the figure's
  `source` and `rateDate`.

### 2026-12-17 (#414): prices below one cent (the owner, 2026-12-16, Q17)

- **Unit amounts keep 4 decimal places**: `PurchaseOrderItem.unitPrice`, `InventoryEntry.unitCost`,
  `unitCostPrimary`, `unitGrossCostPrimary` and `Part.avgNetCostPrimary` / `avgGrossCostPrimary`
  are `DECIMAL(65,4)`. A unit price is rounded to 4 when parsed, a receipt's unit costs when the
  entry is written, and the moving average when it is computed.
- **Totals keep 2**: line values, order totals and additional costs (and their primary-currency
  twins) are `DECIMAL(65,2)`, as the code already rounded them.
- **Display**: unit amounts are shown, and returned by REST and MCP, with 2 to 4 decimals, as many as
  they need (`src/lib/unitAmount.ts`): 0.50, 0.125, 0.0042.
- **The gross unit cost of a receipt** is `unitPrice × (1 + effective tax rate / 100)` plus the
  allocated gross share of additional costs, not the line's gross value (rounded to cents) divided by
  its quantity. A part's purchase history derives its gross unit price the same way; its
  primary-currency unit prices are still the line's converted values divided by its quantity.
- A line total typed for an item stays the line's value; the unit price worked out from it is
  rounded to 4.
- The migration rounds existing values to the new precision; the owner confirmed there is no
  production data (2026-12-16).

### 2026-12-16 (#412): receipts without a cost, and a build's output

The owner, 2026-12-16 (audit question Q6): the moving average stays the costing method.

- **A receipt or positive adjustment without a cost is valued at the part's average.** It brings
  neither `unitCost` nor `unitCostPrimary`, so it records the part's current net and gross averages
  in `unitCostPrimary` and `unitGrossCostPrimary`. Under the moving average that changes nothing, as
  before; what changes is that the movement now says what it was valued at. A part without an
  average records no cost.
- **Such a cost is recognised without a column of its own**: `unitCostPrimary` set and `unitCost`
  null. A purchase-order receipt with a cost and a build's output always record `unitCost` too.
  REST and MCP return it as `costFromAverage`; the movement history marks it.
- **A completed build's output carries the cost of what it consumed**: every designator row's
  quantity × its part's average, summed and divided by the target quantity, recorded as `unitCost`
  and `unitCostPrimary` in the primary currency, so it enters the output part's average. The
  averages are read when the output is received; issuing never changes an average, so that is what
  the rows left stock at unless a costed receipt of the same part came in between. A part without an
  average adds nothing; if none has one, the output is a receipt without a cost (above).

### 2026-12-17 (#457): the first known cost prices stock without a cost

Decided under the owner's delegation of 2026-12-17 (recommended option of the re-audit).

- **When a part has no average cost yet, a receipt that carries a cost sets the average to that
  cost**, net and gross, whatever the stock on hand: stock without a known cost (entered by hand) is
  valued at the first known cost instead of at zero. 100 on hand plus 10 received at 5.00 averages
  5.00, not 0.4545. This applies to a purchase order receipt (with its share of the additional
  costs) and to a build's output, which both go through the same movement code.
- **A part that already has an average** keeps the moving average above unchanged.
- Rejected: counting unpriced stock at zero (the earlier behaviour, which diluted the average for
  good and hid the part from the stock value report's "stock but no cost" list), and keeping priced
  and unpriced stock as two separate averages.
- Earlier movements are not rewritten, and averages already diluted are not corrected.

### 2026-12-17 (#525): a build's output is valued when its parts are assembled

The owner, 2026-12-17 (second stock and pricing re-audit, observation O1; "Tak" to the
recommendation): a build's output is valued at its consumed parts' cost at the moment of
**assembly**, not of receipt. This replaces "the averages are read when the output is received" in
the 2026-12-16 section above; the rest of that section stands.

- **When a designator row is assembled, the average its part left stock at is recorded on the
  row**: net and gross, in the primary currency, per unit of the part
  (`BuildDesignatorAssignment.assembledUnitCostPrimary`, `assembledUnitGrossCostPrimary`,
  `assembledCostRecorded`), in the same transaction and under the same part lock as the issue.
- **A unit's output cost is the sum of its rows' quantity × the recorded cost**, whenever it is
  received (receiving units, closing the build, the last unit completing it). A part without an
  average at assembly adds nothing; a unit none of whose parts had one is a receipt without a cost,
  as before.
- **The value of stock is conserved across a build**: the parts leave at an average and the unit
  enters at the same figure, even when a costed receipt of a part comes in between. A part at 2.00
  assembled and then raised to 4.22 by a receipt no longer makes the unit 11.78 instead of 7.33.
- **Rows assembled before this change** keep `assembledCostRecorded` false (the migration adds the
  columns and fills nothing) and are valued at their part's average when the unit is received, the
  earlier rule. Movements already booked are not rewritten.
- Rejected: recording the cost on each `ISSUE` movement and summing those per unit (issues name the
  build but not the unit, so they would have to be matched by note).

## 2026-12-23: the order screen's arithmetic (#590, #591, #595, #597)

- **The rate of a line or an additional cost is `row.taxRate → order.taxRate → 0`, everywhere**: on the
  screen as on the server. The supplier's and the workspace's default in the cascade under "Net/Gross
  Model" only fill in a new order's rate. A rate of 0 is a rate, never a missing one.
- **What the screen shows and sends for an amount is worked out in one place**,
  `src/lib/purchaseOrderAmounts.ts`, which the dialogs, the inline cells and the tests share. A typed
  amount is read whole (a single decimal comma counts as a point) or refused; an untouched price sends
  what is stored, or nothing.
- **The server works a line's gross and primary-currency figures out under the order's lock**, from the
  order's tax rate as it is then. The exchange rate is still looked up before the transaction; when the
  order's rate day moved in between, the answer is `concurrent-change-try-again`.

## 2026-12-23: a gross amount is stored as it was typed (#607)

The owner, 2026-12-23: in gross entry mode the typed gross amount is stored exactly. This replaces "the
DB always stores net" and "gross is always derived" under *Price Entry Mode* for prices typed gross:
with only the net kept, to the cent, 15.00 at 23 % read back as 15.01.

- **The typed figure is the source, the other one is worked out from it**, once, when it is saved
  (`src/server/purchase-orders/itemPricing.ts`). Gross: `net = gross / (1 + rate)`, to the cent for a
  line or an additional cost, to 4 decimals for a unit price. Net: as before.
- **Where**: `PurchaseOrderItem.unitGrossPrice` (new, null for a price typed net) for the unit price;
  the existing `lineGrossValue` and `grossAmount` for a line total and an additional cost. Items priced
  before the column keep null and the gross figures they had.
- **Net stays the basis** of the average cost and of the additional costs' allocation. The gross unit
  cost of a receipt and the part's purchase history use the typed gross unit price.
- **An edit that sends the item's own net price back keeps the gross one** (a note, a quantity changed
  through the API). A new net price replaces it.
- **A change of the order's tax rate still keeps the net amounts** (#374) and works the gross ones out,
  so a typed gross unit price is cleared. *Replaced for gross orders on 2026-12-30 (#746), below.*
- **The column is trusted only while it fits the net unit price** (within a ten-thousandth): a
  release that does not know it, running next to this one or after a roll-back, changes the net price alone.
- The screen sends what was typed; REST and MCP keep taking net amounts and their shape does not change.
  *They take gross ones too since #794, below.*

## 2026-12-25: a shopping list's estimate becomes the order's price, to be checked (#712)

The owner, 2026-12-25: converting a shopping list carries the estimated price over to the order as a
proposal, marked as to be checked, so only the prices that differ are typed.

- **Which price**: the order's supplier's own (`PartSupplierPrice`, at the break the quantity reaches)
  when the part has one, else the one the list shows as its estimate. `readOrderPriceProposals` reads
  prices and rates before the transaction; the line is priced inside it, from the quantity it has under
  its lock.
- **Currency**: another currency is converted through the primary one at the latest known rates (since #751 not
  more than 7 days old when a newer one can be had, see below). No rate,
  no price: a conversion never fails over a price. The primary-currency figures of a draft are filled
  only when today's rate can be had; marking the order as ordered works them out again.
- **Net**: supplier prices are net and stored as net (`unitGrossPrice` null), on a gross order too.
- **The mark** is `PurchaseOrderItem.priceEstimated`. It is about the unit price: it stays while that is
  the same and goes when it is changed or cleared, or for the whole order with `pricesChecked` on the
  order's update. It is no price of a second class: totals, receipts and costs treat it as any other,
  and no transition asks about it.
- A release that does not know the column leaves the mark standing when it changes a price; the worst
  outcome is a price asked about once more.

## 2026-12-25: additional costs after a receipt, and in another currency (#714)

The owner, 2026-12-25: a cost can be added after the first receipt, also in another currency than the
order's. It raises the average cost of the pieces still in stock; the share of the used ones stays only
on the order. This replaces "costs cannot be added after a receipt" (#407); those entered before one stay
locked. A statement marked **(reading)** is this ADR's own and the owner can change it.

- **The same spreading**: by line value over the ordered quantity (`costAllocation.ts`), so pieces
  received later carry their share with their receipt and need nothing special.
- **What is still in stock (reading)**: pieces of a part are not told apart, so as many of an item's
  received and not returned pieces as the part has on hand, at most. They are looked for in the
  conditions the item was received in, then in those its pieces were changed to since; never in another
  one, so a purchase's customs do not land on salvaged pieces. Pieces whose cost is not known take none.
- **No movement is booked.** Nothing moved, and a movement of no pieces would need a new kind that the
  previous release cannot read. `PurchaseOrderCostShare` says how much went onto how many pieces of
  which item and condition; `PurchaseOrderCostPart` keeps the part's state before it, as a receipt does
  (ADR 0052).
- **A return** of such pieces takes their share out again: `getReceivedCost` counts it. How the two meet
  is in the amendment of 2026-12-30 (#736).
- **It can be removed, not edited (reading)**, while nothing of a part it raised was taken out of stock
  and nothing more of the order was received. The averages are worked out again from the state before it
  (`averageReplay.ts`), which receipts and later costs of other orders go through too. Undoing a receipt
  asks for the later costs of its order to be removed first; a later cost of another order is put on the
  pieces that would have been there without the receipt.
- **Currency**: `amount` stays in the order's currency, so every reader and the totals work as before;
  `enteredCurrency` and its amounts keep what was typed. The rate is that of the day it is entered on and
  is kept on the cost (`exchangeRate`), as is the one of a cost in the order's currency added after a
  receipt. Such a cost is fixed in the primary currency: neither the order's rate day nor a receipt's
  rate changes it, and a receipt adds its share after converting the rest.
- Rejected: re-valuing builds that used the pieces (the owner keeps their share on the order), and
  spreading the whole cost over the pieces left, which would make the last ones carry the used ones'.
- **While both releases run**, the previous one refuses a cost after a receipt as before, and receives
  an order with a cost in another currency at the receipt's rate instead of the cost's own.

## 2026-12-30: a cost after a receipt, returns and replacements (#736)

Two of the owner's decisions of 2026-12-25 meet here: a returned piece leaves at what it came in at
(#423), and a later cost is on the pieces that were in stock when it was added (#714).

- **A returned piece takes its whole share of the cost along.** The share used to be divided over every
  piece received, used ones included, so too much of it stayed on the rest. `getReceivedCost`
  (`returnedCosts.ts`) now goes through the item's receipts, returns and later costs in order, and keeps
  what each cost put on some of the pieces apart from the average they came in at. Pieces are not told
  apart, so those that carry a cost go back first, and together they never take more than was put there.
- **A replacement awaited when the cost was added carries its share when it comes**, as an ordered piece
  received later does. Until then the order shows the share as awaiting receipt, and once the
  replacement is given up, as only on the order. The average is then the same whether the cost, the
  return or the replacement was entered first. This replaces the reading of 2026-12-25 that it came in
  without a share.
- **What was booked before stays as it was.** A replacement received without its share is recognised by
  its movement's cost, the order goes on showing that share as only on the order, and a later return
  takes out what is really on the pieces.

## 2026-12-30: a gross order keeps its typed gross prices when the tax rate changes (#746)

The owner, 2026-12-30: on a gross order a change of the tax rate, of the order or of one item, keeps the
typed gross price and works the net one out again. The typed price is what was paid; keeping the net one
made a rate filled in later raise the price and the cost of the stock by the tax. This replaces, for
gross orders, the rule of #374 and #607. Net orders keep the net amounts, as before.

- **Which rows keep the gross**: items whose gross unit price was typed (`unitGrossPrice` is set and fits
  the net one), with their line total, and every additional cost. An item of a gross order priced net
  (through the API, or proposed from a supplier's net price, #712) keeps the net one: that is its source.
  An additional cost does not record which of its amounts was typed, so the order's mode decides.
- **In the primary currency** the net figure is converted at the order's rate, or without one worked out
  from the stored gross figure, the mirror of #501. A cost in another currency keeps its own rate (#714).
- **An edit says that it leaves the price alone** (`keepPrice` of an item, `keepAmount` of a cost) instead
  of sending the net price back. The server then takes the price from the row under the order's lock. A net
  price read before a tax change is no longer the item's, and sending it back would bring the fault back.
- **An item's price that is sent wins**: a net price sent with a new tax rate is taken as net.
- Nothing received is worked out again: neither rate can change once anything is received.

## 2026-12-30: REST and MCP take gross prices on a gross order (#794)

An invoice with gross prices could be sent only net, to the cent, so a line could read 0.01 off and the
order's total by the sum of those, and a corrected tax rate moved prices that were paid gross.

- **On a gross order** an item takes `unitGrossPrice`, `lineGrossTotal` or both, and an additional cost
  `grossAmount`. They go where a price typed in the app goes (#607), so the figures are the same.
- **On a net order they are refused** (`invalid-gross-amount-on-net-order`): the app offers no such field
  either, and a gross price stays through a tax change on gross orders only (#746).
- **Net and gross amounts for one item or cost are refused** (`invalid-net-and-gross-amounts`), as a pair
  that disagrees is (#492). Null is no amount: a client may send every field it knows. On an item,
  `unitGrossPrice: null` clears the price, as `unitPrice: null` does.
- **An answer's `unitGrossPrice` is the one given**, null for a price given net. The app shows the gross of
  a net price in the same place, so its own reading of the order says which it is (`isPricedGross`).

## 2026-12-30: a priced line of a bulk add is an item of its own (#795)

The owner, 2026-12-30: an invoice line that comes with a price becomes a new item, also when its part is
already on the order or stands twice in the same call. Adding it to the item there would lose money (the
item keeps its price) or show a price that is on no invoice (an average).

- **Any other detail does the same**: a supplier SKU, a tax rate, a note or a description, so that nothing
  sent is dropped. Only a line with just a part and a quantity is added to the part's first item (#310),
  also when that is an earlier line of the same call.
- **All lines or none** (#489). The refusal has the code of the first bad line, as before, and its
  `issues` name every bad line by its place in the call.
- **The lines of one call share their time**, and an order's items are read by time and then by id, so the
  ids are given in ascending order.
- A repeated call adds its lines again: request ids are for calls that book stock (ADR 0039).

## 2026-12-30: estimates do not use an old exchange rate silently (#751)

The owner, 2026-12-30: when the stored rate is more than 7 days old, a shopping list's estimate asks the
rate provider for a new one; without an answer it uses the old one and shows its date. This narrows "the
latest known rate" of #712, for the list and for the prices it takes to an order alike
(`resolveExchangeRateForEstimate`). Receipts are not affected: each keeps the rate of its own day.

- **A rate's age is counted from the day its figure is for**, not from when it was fetched; a manual rate
  counts by its day like the provider's. Weekends and holidays, when the provider publishes nothing, are
  shorter than 7 days, so they do not make a rate old.
- **The later day wins.** An old manual rate gives way to a newer figure of the provider, and stays when the
  provider's last figure is older still (a currency it no longer quotes).
- **At most one request a day per currency pair** (#500) holds, whatever the answer.
- **The list names the old rates it had to use** (`oldExchangeRates`). The order made from it does not: its
  prices are marked as estimates to be checked, and storing a rate's day on the line was not worth a column.

## 2026-12-30: an order entered afterwards (#787)

Orders of past years are entered with the day they were placed, which had two obstacles: marking an order
as ordered always took today, and a foreign-currency draft could not be priced without today's rate.

- **Marking an order as ordered takes an optional order date**, now when left out. It follows the rules of
  an edited one (#494): any earlier day, not in the future. Its calendar day in the caller's time zone is
  the order's rate day, and the only day whose rate is looked up.
- **A draft is priced without a rate when none can be had.** Its items and its additional costs in the
  order's currency keep their figures in the primary currency empty, as an order made from a shopping list
  (#712) or reverted to draft already did. Marking works all of them out, so an ordered order never lacks
  one: figures worked out without a rate are refused with `concurrent-change-try-again` when the order was
  marked meanwhile.
- **A cost in another currency than the order's still needs both rates on a draft.** `amount` is in the
  order's currency and always set, and without the order's rate it is not known. Such a cost can be added
  once the order is marked, when the order's day has its rate.
- **The use counted stays the act of marking** (`order_placed`), whatever the date.

## 2026-12-30: a delivery entered afterwards (#788)

A past purchase is received with the day it arrived. The owner, 2026-12-30 (Q1): **the average cost
changes from the moment of entry**. What was used before keeps its cost, and nothing booked since is
worked out again, as for the cost that comes after a delivery (#714).

Rejected: working out everything since that day again, which would change costs already given to finished
boards and to whatever those went into, and would make such a delivery impossible to undo; and refusing a
past day once the part moved since, which would shut out nearly every part in use. The price of the choice:
with uses in between, the result depends on the order in which invoices are entered, so the guide says to
enter the oldest first.

- **The day is a field of its own**, `InventoryEntry.occurredAt` and `PurchaseOrderReceipt.receivedAt`,
  null for "when it was entered". The time of entry stays in `createdAt`, and everything that asks what
  came after goes on asking by it.
- **It sets the exchange rate** of the delivery, as the day of receiving did (#411), in the caller's time
  zone. A rate typed for the delivery is kept with it, as manual, for that day.
- **Not in the future and not before the order's day**; both are judged by the calendar day. A later hour
  of today is now.
- **The order's received date is its latest delivery's**, in whatever order they are entered. An order
  closed short takes the day of its last delivery when that was given by hand, else the day of closing.
- **An additional cost with a rate of its own takes a day too** (`rateDate`). On a cost that is converted
  at the order's rate or not at all it is refused (`exchange-rate-not-needed`) rather than ignored. An
  edited cost keeps its rate unless a day is sent.
- **The movement history goes by the day a movement happened**, then by entry. Its cursor carries both,
  and one of the previous release still works.

## 2026-12-31: the day of a booked delivery, changed (#850)

A delivery saved with the wrong day can be undone and received again only while nothing was done with its
pieces. The owner decided that its date can be changed whatever happened to them, because only dates change:
`changeReceiptDate` (`src/server/purchase-orders/purchaseOrderReceiptDate.ts`).

- **It writes `receivedAt` of the receipt, `occurredAt` of its movements, and the order's received date.**
  Quantities, costs, averages and the exchange rate stay as booked: the averages follow the order of entry,
  which does not change, and a rate of another day needs the delivery undone and received again.
- **Not before the order's day and not after the day it was entered**, both by the calendar day in the
  caller's time zone. A later hour of the day of entry is the moment of entry, as a later hour of today is
  now when receiving (reading).
- **The order's received date** follows its latest standing delivery. An order closed short keeps the day it
  was closed while its latest delivery has no day given by hand. The day of closing is not stored on its
  own, so once a delivery's day has replaced it, the order goes on following its deliveries (reading).
- **Returns entered since keep a copy of the order as it was before them** (`orderBefore`), which undoing
  them brings back. The received date in that copy is corrected too, from the deliveries that stood then.
- **An undone delivery is refused** (`receipt-already-undone`): it no longer says when anything arrived.

## 2026-12-30: pieces of an old delivery that are gone (#789)

Most pieces of an invoice from years ago are no longer there. Receiving them all and taking the surplus out
by hand leaves their old price in the average of the pieces that are. The owner, 2026-12-30 (Q2): **a
receipt says how many of its pieces are no longer in stock**. The purchase goes into the history; those
pieces change neither the stock nor the average cost.

- **It is a number, not a choice of pieces** (ADR 0050), from none to all of a line, on a receipt of any
  day through REST and MCP. The app asks for it once the received date is in the past.
- **They are received**: the order's status, what is outstanding and on order, an over-delivery's spread and
  the share of additional costs count them like the others. A piece that does come in therefore costs
  exactly what it would if only such pieces had arrived.
- **What they cost stays on the order only**, also their share of a cost added later (#714).
- **They cannot be sent back** to the supplier.
- **A line that brings nothing in** books no movement and needs neither a location nor an exchange rate.
- When a line covers ordered pieces and replacements, the gone ones are taken from the ordered pieces first,
  then from the replacements, oldest first.
- Pieces counted in by hand without a cost need no rule: the first known cost prices them (#457).

## 2026-12-30: a movement recorded by hand afterwards (#790)

The owner, 2026-12-30 (Q3): a movement recorded by hand can carry a past date, **for the history only**. It
follows from his answer in #788: costs go by the order of entry. The stock is checked and valued as it is
now, so an issue dated before a purchase does not take its pieces out of that purchase's average. A
stock-take is a count of now and takes no date.

## 2026-12-30: an order saved as a whole (#804)

The app's order dialog (#805) saves an order's own fields, its items and its additional costs in one
operation, `savePurchaseOrder` (`src/server/purchase-orders/purchaseOrderSave.ts`), or saves nothing. It also
creates an order with its items and costs. REST and MCP keep the single calls.

- **It has no arithmetic and no rules of its own.** It gives what the single calls give one after the other:
  the order's fields, then items removed, changed and added, then costs removed, changed and added. Both use
  the same functions of `purchaseOrderMutations.ts`; a rule changed for one is changed for the other.
- **It names every refused place**, not only the first: the order, or a list that was sent and the position in
  it, with the fields. Exchange rates are looked up only when nothing else is refused, so a missing rate is named
  on its own.
- **It writes only what the person changed.** Each change carries what they saw (`seen`) beside what they typed
  (`set`). Where the order holds something else by now in a field they touched, the save is refused as
  `changed-meanwhile`; other fields, and items and costs the save does not name, stay as somebody else left
  them. A price counts together with its quantity, and a cost's amount with its currency. What is removed must
  be as it was seen in every field.
- **It is worked out twice**: by a read without locks, which says which rates are needed (#411), and again under
  the locks of the order, the shopping list items and the parts, in the order the single calls lock them.
- **The number of statements does not grow with the items.** Each additional cost has a statement of its own.
- **What the dialog counts, sends and totals is worked out in one place**, `src/lib/purchaseOrderForm.ts` (#805),
  without React, so tests cover it. An item whose quantity and prices nobody typed in sends no price, and so
  keeps the one it has (#590, #746). The totals while typing repeat the server's rounding, to the cent; only a
  cost in another currency waits for the save, because the server knows its rate.

## 2027-01-01: who sees the average costs of a part (#210, #898)

Since #210 (2026-07-06) every quantity and cost column of the parts list needs `parts:read` only: they are facts about a
part, not actions in the other areas. The text above still asked for Purchase Orders read access. Asked again on
2027-01-01, the owner kept the rule of #210. The same holds for REST, MCP, sorting and the part picker.
