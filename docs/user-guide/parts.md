---
title: Parts, Categories, Attributes, and Units
---

## Work With Parts

The **Parts** screen is the main operational view.

Here you can create, update, archive, and remove parts. Each part is identified by manufacturer and catalog number, and you can also maintain description, unit, and category assignment.

You can also:

- search by text
- filter by category, manufacturer, or default location (tree pickers and autocomplete)
- configure which filters are visible and in what order
- configure visible columns in the list
- scroll through large datasets with endless loading

The **Created** column shows when each part was added. Click its header to sort by it: once for the oldest first, twice for the newest first. It is shown by default; in a browser where you had already arranged the columns it stands last, and you can move or hide it.

Several optional columns can be enabled via **Configure list**:

- **Planned** — total quantity of this part currently on shopping lists (items not yet linked to a purchase order), on draft purchase orders (with each order line's own quantity, also when the line came from a shopping list and was changed afterwards), and — for a Design's output part — the target quantity of any builds in the Allocating state (planned to be produced but not yet started). Requires Shopping Lists read access. Hidden by default.
- **On order** — total quantity in purchase orders that have been submitted to a supplier and are not received yet (each line's ordered quantity minus what was received). Requires Purchase Orders read access. Hidden by default.
- **In production** — for a Design's output part, the total quantity currently being assembled across active builds (builds in Started or In Progress state). Requires Builds read access. Hidden by default.
- **Balance** — a single at-a-glance figure combining everything already in motion, net of what's already earmarked: `Available + On order + In production − Allocated`. Requires Inventory, Purchase Orders, and Builds read access (all three); the column is omitted entirely if any is missing, since a partial figure would be misleading. Hidden by default. Also shown on the part details panel when those same permissions are held.

A column whose read access you do not have is not in the list, in the part picker or in **Configure list**, and the list is not sorted by it.

All of these columns support sorting with cursor-based pagination so they work efficiently across large datasets.

The **Value** column and every column for a **Quantity** attribute (e.g. `10 kΩ`, `100 nF`) are centered, header and cells, so measured values are easy to scan down the column. The same holds in the part picker and in the **Value** column of the attribute table on the part details panel.

### Changing the unit

A part's unit can be changed in the part dialog. The part's numbers are not converted: with 100 pieces
in stock, changing pieces to metres leaves 100 metres, and 100 pieces on order arrive as 100 metres.
Saving another unit therefore asks you to confirm first when the part has stock, or when its numbers
stand somewhere else that is still used:

- a draft purchase order, or an ordered one that still waits for the part,
- a shopping list,
- a BOM line pinned to the part, in any revision of a design,
- a build that is not finished and still takes the part, or makes it,
- its minimum stock (unless you change that at the same time),
- a supplier price.

The question shows the stock before and after and lists these places, up to five names of each kind; a
kind of record you may not read is mentioned without names. **Cancel** saves nothing and leaves the
dialog open. A part without stock that is used in none of these places changes its unit without a
question. Received, closed and cancelled orders and finished builds do not count.

### Divisible parts

A part is **divisible** when it takes fractional quantities: 0.5 m of wire, 12.5 g of solder paste.
Only a divisible part can be received, issued, moved or adjusted in fractions, used in a BOM line
with a fractional quantity per designator, allocated and reserved in fractions by a build, or put on
a shopping list or a purchase order in fractions; a part that is not divisible refuses a fraction
everywhere, with a message saying so.

The **Divisible** checkbox in the part dialog sets it. A new part takes its unit's default (on for
metres, grams and litres, off for pieces) until you change the checkbox; after that the setting is
the part's own, and changing the part's unit later does not change it. A part cannot stop being
divisible while a fraction of it is still anywhere: in stock (also in one condition at a location),
allocated to a build or reserved by one, on a shopping list, or on a draft or ordered purchase order,
whether ordered, received, still to come or awaited as a replacement. A received or closed order
counts too while one of its [deliveries](purchasing.md#undoing-a-receipt) or
[returns](purchasing.md#undoing-a-return) can still be undone and undoing it would bring a fraction
back. Bring it to whole numbers first. A
build counts by what each designator takes, whatever the total: two wires of 0.5 m allocated as 1 m
keep the part divisible until the build is completed or cancelled, or takes another part. Nor
can it while a BOM line pinned to it takes a fraction of it per designator: change that line to a
whole amount first (the line is never rounded or unpinned for you). An order
or list line that already held a fraction before this rule keeps it, and its other fields can still
be edited.

### Minimum stock and Low Stock

A part can have a **minimum stock**: the quantity below which it needs buying. Set it in the part
dialog's **Minimum stock** field; leave it empty for no minimum. It is 0 or more, and a whole number
unless the part is divisible (a part with a fractional minimum cannot stop being divisible). The part
details panel shows it.

A part is **low** when what is in stock plus what is on order (on purchase orders marked ordered)
is below its minimum. **Low Stock** (under **Inventory** in the navigation) lists every low part,
archived parts left out, with its minimum, what is in stock, on order and already on shopping lists,
and the **gap**: minimum − in stock − on order. **Add to shopping list** on a row, or on the parts
you select, adds each part's gap to a shopping list you choose or create; the gap is worked out again
when you add it, so a part that is no longer low is skipped. What is already on shopping lists is
shown but not subtracted from the gap: check it before adding so a part is not bought twice.

The parts list's **Below minimum stock** filter (one of the optional filters) shows only the low
parts, or with **No** only the parts that are not.

### Lifecycle status

A part can carry a **lifecycle** status, which says whether its manufacturer still makes it:

| Status | Meaning |
|---|---|
| **Active** | in regular production |
| **Not recommended for new designs** | still made, but the manufacturer advises against designing it in |
| **Last time buy** | the manufacturer takes the last orders for it |
| **Obsolete** | no longer made |

Set it in the part dialog's **Lifecycle** field; **Unknown**, the default, means that nobody has said.

When DigiKey is set up in [Integrations](integrations.md), OSO fills in an **Unknown** status from what
DigiKey answers:

- when you choose a DigiKey suggestion while adding a part, the **Lifecycle** field takes DigiKey's
  status, unless you have already chosen one; you can change it before saving;
- when a DigiKey search (adding a part, looking up a supplier SKU on an order) names a part you already
  have, and when opening a part or **Refresh prices** asks DigiKey for its prices
  ([Supplier Prices](#supplier-prices)).

A status that is set is never changed, whoever set it: if DigiKey later marks the part obsolete, OSO does
not tell you, and only you change the status. If you set a part back to **Unknown**, a later answer from
DigiKey can fill it in again. An existing part takes the status only from a product with its catalog
number made by its manufacturer: the same name, or a DigiKey manufacturer you matched to it when adding
parts. *Discontinued at Digi-Key* says only that DigiKey stopped selling the part, so it stays **Unknown**,
as does any status OSO does not know. TME's status is not used, because it says only whether TME sells the
part. Nothing extra is sent to DigiKey for this, and only members who may edit parts fill anything in.

A part that is not recommended for new designs (**NRND** for short), in its last time buy or obsolete
carries a mark beside its catalog number in the parts list and on the part details panel, which also
shows the status in full. The same mark stands beside the part on a
[BOM line pinned to it](designs.md#parts-going-out-of-production) and on the items of shopping lists and
purchase orders; it always shows the status the part has now. The mark is information only: such a part
can still be used in BOMs, builds, shopping lists and purchase orders.

The parts list's **Lifecycle** filter (one of the optional filters) shows the parts with one status or
several, also those whose status is **Unknown**. Through the API and MCP it is the part's `lifecycleStatus`:
`ACTIVE`, `NRND`, `LAST_TIME_BUY`, `OBSOLETE`, or `null` for unknown.

### Replacement part

When a part is no longer made, or you no longer want to use it, you can record which part replaces it:
choose that part in the part dialog's **Replaced by** field, or press **Clear** to remove it. A part
has at most one replacement, and one part can replace several others. The replacement must be a part of
the same workspace; if it is not there yet, add it first, with no stock.

The details panel shows both sides as links: **Replaced by** on the old part, **Replaces** on the new
one. A part cannot replace itself, directly or through other parts (if B replaces A, A cannot replace B).

It is information only. BOMs, shortage analysis, builds, shopping lists and purchase orders never
switch to the replacement on their own.

Archiving either part keeps the link. Deleting either one removes the link and leaves the other part as
it is. Through the API and MCP, `replacedById` sets it, and a part is returned with `replacedBy` and
`replaces`.

Yes/no (boolean) attribute values are shown as icons rather than text: a green check mark for yes and a grey cross for no, in the parts list, the part picker and the part details panel. Hover an icon to see its value as text.

### Filtering The Parts List

The filter bar above the parts list lets you narrow down which parts are shown.

- The **search** input is always visible and matches across catalog number, manufacturer name, category, and value. Upper and lower case do not matter, in any language: `łódź` finds `Łódź`.
- **Category**, **Manufacturer** and **Archived parts** are toggleable filters shown by default.
- **Default location**, **Current stock**, **Below minimum stock**, **Lifecycle** and **Created date** (from a day, until a day, or between two; those days included) are optional filters — enable them via the **Configure filters** button.
- The order of visible filters can be changed by dragging items in the **Configure filters** panel.
- Filter configuration (which filters are shown and in what order) is saved per browser, so it persists across page reloads.
- Active filter values are reflected in the URL, making filtered views deep-linkable and navigable with the browser back/forward buttons. They are [remembered](index.md#working-with-lists) for the next time you open the list, except the search.
- Click **Clear filters** to reset all active filter values at once.

#### Tree Filters (Category and Default Location)

**Category** and **Default location** use tree-picker controls that reflect your workspace's hierarchy.

- Selecting a node matches parts assigned to that node **or any of its descendants**. For example, selecting "Passives" returns all parts in Passives, Capacitors, Resistors, etc.
- The first option in the dropdown is **All [categories / locations]** — select it to remove the filter.
- The second option is **No category** / **No default location** — select it to show only parts where that field is unset.
- Archived locations appear in the picker but cannot be selected as a filter.

**Manufacturer** uses a type-ahead autocomplete: start typing a name and choose from the matching suggestions.

#### Numeric Filters

Numeric filters (such as **Current stock**) let you choose a comparison operator before entering a value:

| Operator | Meaning |
|---|---|
| `≥` | greater than or equal (default) |
| `≤` | less than or equal |
| `>` | strictly greater than |
| `<` | strictly less than |
| `=` | exactly equal |
| `≠` | not equal |
| `∈` | within a range (inclusive) |
| `∉` | outside a range |

For **∈** and **∉**, two value inputs appear — a minimum and a maximum.

#### Unit-Aware Input For Quantity Attributes

When a numeric filter applies to a quantity attribute (one that carries a physical unit such as resistance, capacitance, or voltage), the input accepts standard SI-prefixed forms:

| Input | Interpreted as |
|---|---|
| `100` | 100 Ω (base unit, no prefix) |
| `1k`, `1kΩ`, `1 kΩ` | 1 000 Ω |
| `10M`, `10MΩ` | 10 000 000 Ω |
| `100µF`, `100uF` | 0.0001 F |
| `470nF` | 0.00000047 F |
| `1mV`, `1 mV` | 0.001 V |
| `1kohm`, `1kohms` | 1 000 Ω (unit aliases) |

The other accepted forms are the same as when you enter a part's value: see [How quantity values are written](#how-quantity-values-are-written).

If the input cannot be parsed, an error message appears below the input and the filter is not applied until the value is corrected.

#### Attribute Filters

Every workspace attribute can be filtered independently. All attribute filters are hidden by default — enable them via **Configure filters**.

- **Text attributes** — substring match (case-insensitive).
- **Numeric attributes** (NUMBER type) — same numeric operator controls as Current stock.
- **Quantity attributes** (QUANTITY type with a physical unit) — same numeric operators with full SI-prefix support (e.g. enter `≥ 1kΩ` to filter a resistance column).
- **Boolean attributes** — three-way select: **Any** (no filter), **Yes**, **No**.
- **Choice attributes** — select a specific option from the attribute's defined values, or **No value** to show only parts where that attribute has not been set. For an attribute that [allows several options](#several-options-of-a-choice-attribute), an option finds every part that has it, alone or among others.

Attribute filter values are reflected in the URL and remembered like the others.

### Adding A Part

1. Open the add-part dialog.
2. Fill in manufacturer and catalog number.
3. Select unit and primary category.
4. Optionally select a secondary category and fill attribute values.
5. Optionally choose a **Default location** — a storage location that will be pre-selected whenever you receive or move this part.
6. Save.

#### Adding A Part From A Supplier Search

When a supplier integration is active for the workspace (DigiKey or TME, see
[Integrations](integrations.md)), the add-part dialog searches it as you type the catalog number:

1. Type at least 3 characters of the catalog number (2 for TME). After a short pause, a
   **Supplier suggestions** list opens below the field; scroll it to load more results.
2. Choose a suggestion. The catalog number, manufacturer and description are filled in from the
   supplier, and from DigiKey also the [lifecycle status](#lifecycle-status). The catalog number is the **manufacturer's part number** when the supplier gives it
   (TME lists its own symbol, such as `1N4007-DIO`, beside the manufacturer's `1N4007`; the
   suggestion shows both), otherwise the supplier's number. When TME lists several manufacturer's
   part numbers for one product, it is the one you typed, or the first when yours is not among them.
   You can change it before saving.
3. The **Supplier matching** dialog opens. Map the supplier's manufacturer, category and attributes
   to your own manufacturer, categories and attributes, and adjust the values. Your mapping is
   remembered and proposed the next time a part from that supplier uses the same names. Choose
   **Skip matching** to keep only the filled-in fields; nothing is remembered then.
   - One supplier category can cover several of yours: TME's **THT universal diodes** holds both rectifiers
     and switching diodes. Once parts from it were saved in two or more of your categories, the dialog
     lists them under **Target category**. The one you used last is already chosen; click another to change
     it, and its own attribute mapping is loaded. Any other category can still be picked from the field
     itself. A category that got on the list by mistake leaves it with the **Forget** button beside it.
   - To stop being asked about a supplier attribute you never use (packaging, for example), choose
     **Ignore** as its target attribute: that is remembered too, and the attribute is proposed as
     ignored next time.
   - When TME gives an AC and a DC rating in one field (**Operating voltage** `63V AC, 100V DC`), they are
     two supplier attributes, **Operating voltage (AC)** and **Operating voltage (DC)**. Map each to its
     own attribute, or ignore the one you do not need; each is remembered separately, and separately from
     a field with a single rating (`50V DC`), which stays **Operating voltage**.
   - When TME gives a range in one field (**Supply voltage** `2.3...5.5V DC`), its ends are two supplier
     attributes, **Supply voltage (min)** and **Supply voltage (max)**. It is the same for every range with
     a unit, such as **Operating temperature** `-40...85°C`. A split-supply range (`± 2.25...20V DC`) is
     **(split, min)** and **(split, max)**, with the voltage of one rail.
   - Memory sizes in one field (**Memory** `224B SRAM, 3500B FLASH`) are one supplier attribute for each
     kind, **Memory (SRAM)** and **Memory (FLASH)**; a single size has its kind in the name too.
   - If you have already mapped such a field as a whole to a text or choice attribute, it is still listed
     beside the new ones and filled in, until you choose **Forget** for it.
   - For a choice attribute, the option with the supplier's own text is chosen for you. When there is
     none (TME's `C0G (NP0)`, your `C0G`), pick the option: OSO remembers what the supplier's value means
     when the part is saved with it, and proposes that option next time, in every category. The choice
     has its own **Forget** button beside it. A value OSO does not know is left empty.
   - When the supplier gives several values in one field (**Interface** `8bit BUS, I2C, SPI`) and your
     choice attribute [allows several options](#several-options-of-a-choice-attribute), each value has its
     own choice. Those OSO knows are already picked. Pick an option for `8bit BUS` once, and OSO knows it in
     every combination from then on. A value you leave empty is not on the part. If an option is known for
     the whole text, such as an older `I2C / SPI`, it is used instead until you choose **Forget** for it.
   - A target category or attribute that comes from a remembered mapping has a **Forget** button
     beside it. It deletes that remembered mapping (for an attribute, in the chosen target category),
     so it is no longer proposed, and clears the choice. Anyone who may edit parts can do this.
   - The remembered mappings can also be listed, set up ahead of time and deleted through the API
     and MCP ([API and MCP](api-and-mcp.md)), and a part can be created there from a supplier
     catalog number with them, as this dialog would create it, or up to 50 parts at once (for
     example when importing old supplier invoices), each created on its own so that a duplicate does
     not stop the rest. It also finds discontinued TME products that TME's search, and so this dialog,
     no longer lists.
4. Check the rest of the form (unit, categories, attribute values, default location) and save.

Searching needs the **parts:write** permission; without it no suggestions are offered. If the supplier cannot be reached, the dialog says
that supplier search is unavailable, and the part can still be added by hand. Supplier search is
offered only when adding a part, not when editing one.

### Editing Or Deleting A Part

- Use row actions to open edit mode for a selected part.
- Update fields and save, or remove the part if needed.
- **Only a part without stock and without any stock movement history can be deleted.** Deleting
  would lose its history, so a part that has stock, or ever had a movement (even if its stock is back
  to zero), cannot be deleted: the app offers to **archive** it instead.
- **Neither can a part that something refers to**: a purchase order, a shopping list, a build, or a
  design, whether the design produces the part or a BOM line is
  [pinned to it](designs.md#pinning-an-exact-part). The app offers to archive it here too. To delete
  it, first remove it there, or pin the line to another part.
- If deletion fails for another reason (for example, a server error), an error notification appears and the part remains in the list.

### Archiving A Part

A part you no longer use can be archived with **Archive** in the row's **⋯** menu, whether or not it has
stock. An archived part:

- is hidden from the parts list, from search, and from every part picker (adding a part to a
  purchase order, a shopping list, a BOM line or a build);
- keeps its stock, its movement history, and everything that refers to it (orders, shopping lists,
  designs, builds) exactly as they were, and links to it still open it;
- no longer matches any BOM line: its stock does not count in shortage analysis, and builds do not
  offer it or pre-fill from it. A BOM line pinned to it matches nothing and shows a warning (see
  [Designs](designs.md#archived-parts));
- can be shown again with the **Archived parts** filter: **Hide archived** (the default), **Only
  archived** or **Show all**. An archived part carries an **Archived** badge beside its catalog
  number;
- can be restored at any time with **Unarchive** in the same menu.

Through the API and MCP, `update_part` (`PATCH /parts/{id}`) with `isArchived` archives or
unarchives a part, and `list_parts` (`GET /parts`) leaves archived parts out unless `archived` is
`archived` or `all`.

### Default Location

A part can have an optional default storage location set in its edit dialog. When set:

- The receive-order dialog pre-selects this location for that part's line item. You can still override it before saving.
- If the default location is later archived, it is treated as unset until you choose a new one.

A part without a default location of its own uses the workspace's default location instead, if one
is set in **Settings → Inventory** (see [Workspace Default Location](inventory.md#workspace-default-location)).
The part's own default location always takes precedence.

To clear the default location, click the **×** button next to the location picker in the edit dialog.

### Part Detail Panel

Click any row in the parts list to open the [details panel](index.md#the-details-panel) under the list. Its first line
names the part, its manufacturer and description, says when it is archived or at the end of its
[lifecycle](#lifecycle-status), and has the tabs and the buttons. A number beside a tab says how many entries it has.

- **Details** — the description, the **Balance**, the minimum stock, the lifecycle status and the replacements where the part has them, and beside each other:
  - **Attributes** — all attribute values recorded for the part. A value of an attribute that was created while the page was open is listed too, for a moment under the name **New attribute**.
  - **Supplier prices** — the part's price list: per supplier, its quantity breaks, currency and the date they were recorded. See [Supplier Prices](#supplier-prices).
- **Stock** — current stock quantity per storage location, and per [condition](inventory.md#condition-of-stock) when any is recorded. Only locations with a non-zero quantity are listed; if the part has no stock anywhere, an empty-state message is shown instead. Requires Inventory read access.
- **Purchase Orders** — all purchase order lines that reference this part, ordered by date descending (most recent first), up to 50 rows. Shows order reference, supplier, status (Draft / Ordered / Received / Closed / Cancelled), order date, quantity, and unit price with currency. Requires Purchase Orders read access.
- **Shopping Lists** — all shopping lists that currently contain this part, ordered alphabetically by list name. Shows list name (click to open that list), quantity requested, and notes. Requires Shopping Lists read access.
- **Builds** — two tables, each shown when it has entries. Requires Builds read access.
  - **Allocated or reserved** — all builds that currently have this part allocated (build in Allocating state) or reserved (build in Started / In Progress state, from unassembled designator assignments), ordered by creation date descending. Shows build reference (design name, revision, target quantity; click to open that build), state, and quantity allocated and/or reserved.
  - **In Production** — all Started or In Progress builds whose output is this part, ordered by creation date descending. Shows build reference (design name, revision, target quantity; click to open that build), state, and quantity being produced. Only shown when this part is a design output and at least one such build is active.

The buttons are **Add movement** (Inventory write access), **Add to PO** (Purchase Orders write access) and **Edit**. The **⋯** menu has the rest:

- **Add to shopping list** — requires Shopping Lists write access.
- **View movement history** — the 50 most recent inventory entries (receipts, issues, transfers, adjustments). Each entry is shown across separate **Type**, **Qty**, **From**, **To**, **Condition**, **Reason**, **Unit cost**, **Note**, **Date**, **Author**, **Exchange rate** and **Source** columns, which you can sort, resize, reorder, and toggle via **Configure list**. **Date** is the day the movement happened and the list goes by it, newest first; one entered later, such as an [old delivery](purchasing.md#entering-past-purchases), also says when it was entered. **Condition** is that of the [pieces moved](inventory.md#condition-of-stock), and shows both where the movement changed it; **Reason** is set on adjustments only ([adjustment reasons](inventory.md#adjustment-reasons)); **Unit cost** is what a movement that brought stock in is valued at, marked **(average)** when it was taken from the average cost ([what a movement costs](inventory.md#what-a-movement-costs)); **Source** links to the purchase order whose receipt booked the movement, or to the build whose assembly or output it is, and is empty for movements recorded by hand or by a stock-take (and for those booked before movements recorded their source); the **Adjustment reason** filter above the list shows only the latest 50 adjustments made for one reason. Requires Inventory read access.
- **Archive** (or **Unarchive**) and **Delete**, the same as in the part's row.

### Supplier Prices

Each part keeps a price list: for each supplier, the unit price from a quantity on (a *price break*,
such as 0.50 from 1 piece, 0.35 from 100), in one currency, with the date it was recorded. The
shopping list uses it to estimate what a list will cost ([Estimated Cost](purchasing.md#estimated-cost)).

The list shows each break on its own row, the quantity on the left and the price on the right. The
currency is named in the column heading, or above each supplier's breaks when suppliers use
different currencies. A long list shows its first three breaks; **Show more** opens the rest.

The supplier's catalog number of a DigiKey or TME price is a link (↗) that opens the part in that supplier's
shop, in a new tab: at TME the product's page, or the search when its symbol holds unusual characters; at
DigiKey the search for that number. Other suppliers' numbers are plain text.

Prices come in two ways:

- **From DigiKey.** When DigiKey is set up in [Integrations](integrations.md), every DigiKey search
  OSO makes (adding a part, looking up a supplier SKU on an order) saves the prices it answers for
  the parts it names, under the supplier **DigiKey**. A product is your part when it has the part's
  catalog number and its manufacturer: the same name, or a DigiKey manufacturer you matched to it when
  adding parts. When only other manufacturers have a product with that number, no DigiKey price is
  saved, so a part can stay without one. Opening a part on its **Details** tab also asks DigiKey for that
  part's prices, once it has been open for a moment, but at most once a day per part: within 24 hours
  of the last ask the stored prices are shown as they are. **Refresh prices** asks at any time, as often
  as you need; only within a minute of the last ask for that part it does not ask again, and says so.
  A refresh also counts as the day's ask for opening the part. Only members who may add parts make
  DigiKey be asked. Prices are in the currency DigiKey answers in.
- **From TME.** When TME is set up, opening a part on that tab (or **Refresh prices**) also asks TME, on the
  same terms: at most once a day per part when you open it, at any time but a minute apart when you
  refresh, and only by members who may add parts. The two suppliers are counted separately. A part already
  priced by TME is asked for by the TME symbol it was priced by. Otherwise OSO searches TME for the
  part's catalog number and takes the TME product that is the part: the one whose TME symbol is that
  number, or one whose manufacturer's part number is, made by the part's manufacturer (the same name,
  or a TME manufacturer you matched to it when adding parts). When several manufacturers have a
  product with that manufacturer's part number and none is the part's, no TME price is saved. The
  prices are saved under the supplier **TME**, with TME's symbol as the supplier's catalog number.
  Prices are in the currency TME answers in for Poland, and always net. Some TME accounts are shown net
  prices and others gross ones, with VAT; TME's answer says which and at what tax rate, and OSO takes
  the tax off a gross price before saving it. When an answer does not say it, no price is saved and the
  earlier one stays. OSO up to version 0.38 saved a gross price as it was: such a price is too high by
  the VAT until TME is next asked for that part, when the net one replaces it.
- **By hand.** **Add price** (or the edit button on a row) picks a supplier, a currency, the
  supplier's catalog number and the breaks. Saving replaces that supplier's entry; removing every
  break removes it.

Below the list, *DigiKey checked* and *TME checked* say when each was last asked for the part. The
line is left out when the list already shows that time: the date recorded on a price from that
supplier's last answer. So it appears when the supplier was asked later without answering a price,
when no price in the list is from its answer, or when that price was since replaced by one typed in.

Prices are kept with 4 decimals.

### Quick-Add To Purchase Order

From either the row action button (visible in each part row when you have Purchase Orders write access) or the **Add to PO** button in the detail panel, you can add the part to a draft Purchase Order without leaving the parts list.

The dialog lets you:
- Choose an existing **Draft** PO from a list (displayed as order number and supplier). If the part is already on the selected PO, the quantity is added to the last matching line rather than creating a duplicate; that line keeps its unit price, supplier SKU, tax rate and notes, and its totals follow the new quantity.
- Or switch to **Create new purchase order** mode: choose a supplier from the autocomplete and optionally set an order number. A new Draft PO is created and the part is added in one step. The order takes its currency, tax rate and price entry mode from the supplier's defaults, or the workspace's where the supplier has none. It takes the supplier's default platform too.
- Enter the **Quantity** to add.

On success a toast confirms the action and the PO history section refreshes automatically.

### Quick-Add To Shopping List

From either the row action button (visible in each part row when you have Shopping Lists write access) or **Add to shopping list** in the detail panel's **⋯** menu, you can add the part to a shopping list without leaving the parts list.

The dialog lets you:
- Choose an existing shopping list from a list (displayed as name and item count; [open lists](purchasing.md#open-and-ordered-lists) only). If the part is already on the selected list on a line not yet put on an order, the quantity is added to that line rather than creating a duplicate. A line already on a purchase order is left as it is: the part gets a new line, which counts as **Planned** and can be put on an order.
- A note typed for a part that already has such a line is added after the line's own note.
- Or switch to **Create new shopping list** mode: enter a list name. The list is created and the part is added in one step.
- Enter the **Quantity** to add and optionally a **Notes** field (shown when adding to an existing list). The quantity is a number above zero with a decimal point (`1.5`, not `1,5`), whole unless the part is divisible.

On success a toast confirms the action and the **Shopping Lists** tab in the detail panel refreshes automatically.

## Organize Your Category Structure

Use **Part Categories** to build and maintain your category tree.

You can create categories one by one or use quick path creation for faster setup. Categories support parent-child hierarchy and can be marked as assignable or organizational.

Inside category configuration, you can manage which attributes are active for that category, including defaults, order, and value-column behavior.

## Define Attributes Once, Reuse Everywhere

Use **Attributes** as your workspace dictionary of reusable part properties.

Supported attribute types are:

- text
- number
- quantity
- boolean
- choice

For quantity attributes, you define a base unit symbol, and optionally a [display unit](#display-unit).  
For choice attributes, you can manage option lists and option order. When you rename an option, the new name
is shown at once everywhere the option is used: parts, defaults, BOM lines, shortage analysis and builds.

### Several Options Of A Choice Attribute

Some choices are not exclusive: a display can speak both I2C and SPI. Tick **A part can have several options**
in the attribute's dialog, and the part form shows a checkbox for each option: pick any number of them, or none.

- **What you see** is one text, such as `I2C, SPI`, in the attribute's option order: in the parts list, the
  **Value** column and the part's details. The search finds it and the list sorts by it.
- **A filter or a BOM line still names one option**, and finds every part that has it, alone or among others.
  In a BOM line, `≠` takes the parts that do not have it, those without a value included. Asking for two
  options at once is not possible.
- **A default** is one option or none.
- **Turning it on changes no part.** An older option that names a combination, such as `I2C, SPI`, stays one
  option; nothing divides it for you.
- **Turning it off** is refused while any part has several options, and the dialog says how many parts do.
- **An option that any part has**, alone or among others, cannot be deleted.

In the starter dictionaries, **Interface Protocol** allows several options. Loading them into a workspace that
already has the attribute leaves yours as it is.

### How Quantity Values Are Written

The same forms are accepted everywhere a quantity is entered: a part's values, supplier import, attribute defaults, BOM requirements, numeric filters, the API and Claude.

- **A number alone**, or a number followed by the attribute's base unit, counts base units: `50`, `50ppm/°C` and `50 ppm/°C` are the same value for an attribute in `ppm/°C`, and so are `500` and `500 nm` for one in `nm`. The space is optional.
- **An SI prefix** scales it, with or without the unit: `10k`, `10kΩ`, `5 mm`. The prefixes are `p` (pico), `n` (nano), `µ`/`u` (micro; the Greek letter `μ` works too), `m` (milli), `k`/`K` (kilo), `M` (mega) and `G` (giga).
- **The unit itself comes before a prefix that looks like it.** For an attribute in metres, `5m` is 5 metres; write `5mm` for millimetres. For one in kelvins, `300K` is 300 kelvins and `300k` is 300 000.
- **For a unit per second**, such as `V/s`, a value per `ms`, `µs` or `ns` is converted: `13 V/µs` is 13 000 000 V/s, shown as `13 MV/s` unless the attribute has a display unit.
- A decimal comma works like a decimal point (`4,7k`).
- **For a voltage or a current** (an attribute in `V` or `A`), `DC` or `AC` may follow the unit, with or without spaces and in any letter case, as suppliers write it: `50V DC`, `50 VDC`, `1kV DC`, `250V AC`, `20mA DC`. The mark is not stored: `50V DC` is shown as `50 V`. It is refused without the unit (`50 DC`) and after any other unit, and so are several values in one text (`63V AC, 100V DC`) and ranges (`4.5...16V DC`).

A different unit is refused: `5 µm` cannot be entered for an attribute in `nm`.

### Display Unit

OSO shows a quantity with the prefix that fits its size: `10 kΩ`, `47 nF`. For some attributes that is not how datasheets write it: a slew rate of 13 V/µs becomes `13 MV/s`, and 1500 ppm/°C becomes `1.5 kppm/°C`.

Set **Display unit** in the attribute's dialog, and its values are always shown in that unit, whatever their size:

| Base unit | Display unit | Without it | With it |
|---|---|---|---|
| `V/s` | `V/µs` | `13 MV/s` | `13 V/µs` |
| `ppm/°C` | `ppm/°C` | `1.5 kppm/°C` | `1500 ppm/°C` |
| `m` | `mm` | `1.2 m` | `1200 mm` |

- It can be any unit the attribute's values can be entered in; another one is refused.
- Leave it empty to keep the automatic prefix.
- You can set, change or clear it at any time, also when parts already have values. Values, attribute defaults and BOM requirements saved before are then shown in the new unit. Only the text changes: the values themselves, sorting and filters stay the same.
- It does not change how you enter values: every form above still works, and a number alone still counts **base** units.

The starter dictionaries use `V/µs` for Slew Rate and `ppm/°C` for Temperature Coefficient. Loading them into a workspace that already has these attributes does not set a display unit there.

After attributes exist, categories can attach and configure them for actual part entry workflows.

The attributes list supports the same shared list controls as other workspace lists: sort by any column (name, type, base unit, description), resize, reorder, and toggle visible columns via **Configure list**, with cursor-based loading for large dictionaries.

## Manage Units

Use **Units** to define measurement or counting units used by parts.

For each unit, you can set:

- name
- symbol
- whether it is fractional by default (shown in the units list as a check mark or a cross): new parts in a fractional unit start out **divisible** (see *Divisible parts* above). Each part keeps its own setting, so changing a unit does not change its existing parts.

This helps keep part data consistent when recording quantities and stock operations.

The units list supports the same shared list controls as other workspace lists: sort by any column (name, symbol, fractional flag), resize, reorder, and toggle visible columns via **Configure list**, with cursor-based loading for large unit sets.
