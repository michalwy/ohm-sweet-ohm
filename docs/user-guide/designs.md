---
title: Designs
---

## What Is a Design?

A **Design** represents a recipe for building a part in-house. Each Design automatically creates a corresponding output part, which appears in the **Parts** list with an "Assembled" indicator in the **Source** column.

Designs are workspace-scoped. Each workspace maintains its own list of designs.

## Work With Designs

The **Designs** screen lists all designs in the workspace.

Table columns:

- **Name** — the design name. Sort the list by clicking this column header.
- **Description** — optional free-text description, cut to one line. Point at it to read all of it, or open the design's
  **Details** tab.
- **Output part** — catalog number of the auto-created output part and its current stock.
- **Revisions** — total revision count and the number of the latest revision.
- **Created** — creation timestamp.

Use **Configure list** to choose which columns are visible; you can also reorder and resize columns. These preferences are remembered per workspace in your browser.

### Creating a Design

1. Click **New design**. A large window opens.
2. Enter a name (required).
3. Optionally enter a description.
4. The **Output part catalog number** field is pre-filled with a suggested identifier (for example, `DESIGN-0001`). You can change it before saving.
5. Optionally add [parameters](#parameters).
6. Click **Create design**.

On creation:
- The output part is created automatically under a workspace-internal manufacturer. This manufacturer is hidden from the Organizations list and the part form.
- Revision 1 is created automatically with no notes.

### Editing a Design

Click **Edit** in a design's row, or **Edit design** in its details panel, to change its name, its description and its
[parameters](#parameters) in one window. The output part catalog number is shown but cannot be changed after creation. Its
bill of materials has a [window of its own](#editing-a-bill-of-materials).

**Save design** saves everything you changed, or nothing when one thing cannot be saved; the reason then stands at the
field or under the parameter it is about. The window works like that of an order; see
[Editing An Order](purchasing.md#editing-an-order) for moving with the keyboard, removing with **Keep**, and what happens
when somebody else changed the design meanwhile.

### Parameters

A design can have **parameters**: what changes from one built unit to the next, such as the length of a cable or its colour.
They belong to the design, so every revision has the same ones. Each has:

- a **name** and a short **symbol**, such as `L`, that [formulas](#a-quantity-as-a-formula) use: a letter, then letters,
  digits or `_`, at most 20 in all. `L` and `l` are two symbols;
- an **attribute**, optional, whose values the parameter then has; see
  [Parameters That Choose The Part](#parameters-that-choose-the-part). Without one the parameter is a number;
- a **unit**, optional, which is only shown;
- a **default value**;
- optionally the values it may have: a lowest and a highest one, or a list.

Parameters are the table in the window that [edits a design](#editing-a-design). **Add parameter** adds a row. Give the
range in **Minimum** and **Maximum**, either of them alone if you like, or write the values into **Or a list of values**,
with commas or spaces between them (`0.3, 0.5, 1`). The default value has to be one of the values allowed.

A parameter that a formula of any revision uses cannot be removed, and its symbol cannot change, until no formula uses it.
One that a [matcher](#comparing-with-a-parameter) compares with cannot be removed or get another attribute either; its symbol
can change, and the matcher follows. The window names the BOM line and the revision that stand in the way.

A design without parameters shows nothing about them, except in that window.

#### Parameters That Choose The Part

A cord is made in several colours, and each takes the cable of its own colour. Link the parameter to an attribute of your
workspace, such as **Colour**, in the **Attribute** column. A choice, a number and a quantity attribute can be linked; text
and yes/no attributes cannot.

- The values of the parameter are then written and shown like those of the attribute. For a choice you pick one of its options,
  and every option is allowed. For a quantity you type `4.7 kΩ` or `4.7k`; a number without a unit is in the attribute's base unit,
  and so is the number a [formula](#a-quantity-as-a-formula) gets. A formula cannot use a choice.
- In the bill of materials a matcher can [compare with the parameter](#comparing-with-a-parameter), so that the value
  decides which parts fit.
- The part of each [variant](#variants) gets its value of the attribute, so the parts list can show it and filter by it. A
  value the part has already stays, and you can change what it got. This also happens to the variants there are when you link
  a parameter later. If two parameters are linked to the same attribute, the first of them counts.
- When you rename an option, the new name shows everywhere, except in the catalog numbers that variants have already.
- An attribute that a parameter is linked to cannot be deleted, nor can an option that is a default or that a variant has.
  Its type and its base unit cannot change either.
- Changing a number into a choice, or back, makes another parameter of it: that is refused while a line uses it or while
  variants differ in it.

### Variants

A 0.3 m cord is not a 2 m one, so **each set of values a design is built with has an output part of its own**, a
**variant**, with its own stock, average cost, minimum stock and history. Its catalog number is the design's own with the
values behind it: `CORD-0001 L=2`. The unit, category, description and default location are taken from the design's own
part when the variant is made, and are yours to change afterwards.

- **The design's own part is the variant of the default values** it had when it got its parameters, and keeps its catalog
  number. A design with stock that gets a parameter keeps that part with everything on it, and a build with the default
  values adds to it.
- A variant is made by its first [build](builds.md#values-of-a-designs-parameters), or before it is ever built with **Add
  variant** on the design's **Variants** tab. Values that are equal are one variant: `2` and `2.0` are the same.
- **To use a variant in another design**, pin a BOM line to its part. When that part is short, the shortage analysis
  works out what a variant with those values needs, and stock of the design's other variants does not cover it.
- A variant keeps its values when a default changes. A parameter added later gives every variant there is its default;
  the catalog numbers they have stay as they are. A parameter that two variants differ in cannot be removed; the window
  that edits the design names their parts.
- A variant you do not need is archived like any part.
- Deleting a design deletes the parts of its variants too. It is refused while any of them has stock or a history.

### Viewing Design Details

Click a design row to open its [details panel](index.md#the-details-panel) under the list. It has these tabs:

- **BOM** — the [bill of materials](#bill-of-materials) of the selected revision.
- **Details** — the design's whole description, the catalog number of its **output part**, and when it was created.
- **Revisions** — the design's revisions with their notes.
- **Variants** — only for a design with [parameters](#parameters): what its parameters are, and each [variant](#variants) with
  its values, its part and the part's stock. **Add variant** makes one before it is ever built, and **Create build** beside a
  variant starts a build with its values.
- **Builds** — each Started or In Progress build currently producing this design's output part or that of any of its variants: build reference (design name, the values it is built with, revision, target quantity; click to open that build), state, and the quantity in production. Requires Builds read access.
- **Shortage** — the [shortage analysis](#shortage-analysis) of the selected revision.

The **BOM** and **Shortage** tabs are of one revision, the same on both. **Revision** at the top of each names it and
changes it for both, and the notes of that revision stand under it. A design opens on its latest revision.

#### Revisions

- Each revision has a revision number (v1, v2, …) and optional notes.
- To add a new revision, click **Add revision** and optionally enter notes.
- To edit a revision's notes, click the edit icon next to it: they are edited together with its
  [bill of materials](#editing-a-bill-of-materials).
- Revision numbers are assigned automatically and cannot be changed.
- Click a revision row to select it for the **BOM** and **Shortage** tabs; the selected one is highlighted.

## Bill of Materials

Each revision has a **bill of materials (BOM)** — the list of components needed to build
the design. BOM line items are defined as **specs** (what kind of part is needed) rather
than fixed pointers to specific parts, so passive components can be substituted from
inventory while specific components can still be pinned to one exact part.

Choose a revision on the **BOM** tab of the details panel to see its line items. Each line item shows its
designators, quantity, the number of inventory parts that currently match, and its spec.

### The Parts That Match a Line

Click the number in the **Matches** column to see which parts it counts. They open under the line, and several lines can be
open at once; click the number again to close them.

- Each part is listed with its catalog number, what is **available** of it, how much is **on order** and **planned**, its
  manufacturer and its description. Click the catalog number to open the part.
- The button at the end of the heading offers the other columns of the parts list: the rest of the stock figures, the
  average costs, value, categories, source, default location, the day the part was created and every attribute. They mean
  the same as [on the parts list](parts.md#work-with-parts). What is available, in stock, reserved or allocated, and the
  balance, need permission to read inventory here. All lines of every BOM share the choice, and your browser
  remembers it.
- Parts that are available come first, the others after them, each by catalog number. Click a heading to sort by it
  instead: that puts all the matching parts in order, also those that are not listed yet.
- The first ten are listed. **Show more** adds the rest and says how many there are.
- These are the parts that the shortage analysis and a build take for the line. A line
  [pinned to a part](#pinning-an-exact-part) lists that part. A line that depends on a [parameter](#parameters) is matched at the
  default value, and says so.
- A line that nothing matches has a red **0**, and opening it says so. For a line pinned to an
  [archived part](#archived-parts) it says that this is why.

A figure that you may not read has no column: what is in stock needs the right to read the inventory, **On order** to read
purchase orders, **Planned** to read shopping lists and **In production** to read builds.

### Editing a Bill of Materials

Click **Edit BOM** in the details panel. The revision chosen on the **BOM** tab opens in one large window: its notes at
the top, its lines as a table with a field in every cell. The edit icon next to a revision on the **Revisions** tab opens
the same window for that revision. The window works like that of an order; see
[Editing An Order](purchasing.md#editing-an-order) for moving with the keyboard, removing with **Keep**, saving
everything or nothing, and what happens when somebody else changed the BOM meanwhile.

- **Add line** adds a row at the end. Enter its [designators](#designators-and-quantity) and, when one takes more or less
  than a piece, the quantity per designator. **Quantity** follows what you type.
- **Matched by** says in short what the line takes. Click it to open the line: below it you
  [pin a part](#pinning-an-exact-part), or choose a category and add [attribute matchers](#attribute-matchers), and
  beside them you see [the parts that match](#live-match-preview). Click it again to close the line; opening another line
  closes it too.
- **Matches** is the number of parts that match. For a line you changed it follows what you type.
- Choosing another category removes the line's matchers, because they compare attributes of the category. A matcher
  without an attribute is not saved; one without a value has to get one or be removed.
- **Save BOM** saves the notes and all lines at once. When one line cannot be saved, such as one that names a designator
  twice or takes half of a part that is not divisible, nothing is saved and the reason stands under that line.

What a line is matched by counts as one value: when somebody else changed any of it while you were changing it too, the
window shows what it is now, and saving again puts yours in its place.

### Designators and Quantity

Each line item carries one or more **reference designators** entered as a range string,
for example `R1, R3, R5-R10`. The system expands ranges into individual designators and
derives the **quantity** automatically (`R5-R10` → 6 designators, quantity 6). Designators
must be unique within a line item; duplicates or overlapping ranges are rejected. Tokens
in one line may use different prefixes (for example `R1, C2`). A line can have at most 5,000
designators; split a longer one into several lines.

Each line also has a **quantity per designator**, 1 unless you set it: how much of the part each
designator takes. A wire harness line `W1` with 0.5 m of wire per designator needs 0.5 m per built
unit, and the BOM shows it as `1 × 0.5`. A fractional amount needs a **divisible** part (see Parts):
a pinned part that is not divisible is refused, and only divisible parts match the line, in the
match count, the shortage analysis and the build's candidates.

#### A Quantity as a Formula

In a design with [parameters](#parameters) the quantity per designator can be a **formula**. A cord whose cable is 2 cm
longer than the cord itself takes `L + 0.02`. Type it into **Qty per designator** of the
[window that edits the BOM](#editing-a-bill-of-materials). Beside it stands at once what the line needs at the parameters'
default values, and the BOM table shows the same: `1 × (L + 0.02) = 1.02`. A formula has:

- numbers, with a decimal point;
- the design's parameters, by symbol;
- `+`, `-`, `*`, `/` and brackets;
- `ceil(…)`, which rounds up: `ceil(L / 0.5)` is one clip for every started half metre.

A result of **0 leaves the line out**. A formula that cannot be read, or that uses a parameter the design does not have, is not
saved. A result below zero, a division by zero, and a fraction of a pinned part that is not divisible depend on the
values, so they are reported when the formula is worked out, with the line they are in. When the default values lead below zero
or divide by zero, the window and the BOM table say so at once, but the formula can be saved: other values may be fine. The match
count of a line and its preview take the default values.

A [build](builds.md#values-of-a-designs-parameters) works the formulas out when it is created and keeps the quantities.

### Attribute Matchers

Instead of pointing at a part, a line item holds a set of **attribute matchers**. Each
matcher compares one workspace attribute against a value using an operator:

- Numeric attributes (number and quantity types) support `=`, `≠`, `<`, `≤`, `>`, `≥`
  (for example `power rating ≥ 0.25 W`).
- Text, choice, and yes/no attributes support `=` and `≠` only. When a choice attribute
  [allows several options](parts.md#several-options-of-a-choice-attribute), `= SPI` takes every part that has
  SPI, also among other options, and `≠ SPI` every part that does not have it, parts without a value included.

Quantity values are entered with units and SI prefixes (for example `1k`, `0.25 W`) and
are normalized just like part attribute values, so a matcher and a part value are compared
on the same basis; [How quantity values are written](parts.md#how-quantity-values-are-written) lists
the accepted forms. Optionally choose a **category** to narrow matching to parts in that
category (and its subcategories).

A part matches a line item when it satisfies **all** of the line item's matchers.

#### Comparing With a Parameter

When a [parameter](#parameters-that-choose-the-part) of the design is linked to the attribute of a matcher, the matcher
shows a second field: **A fixed value**, or the parameter. With the parameter, `Colour = C` takes the black cable for a black
cord and the white one for a white cord, and `Voltage ≥ V` any cable for that voltage or more.

The line shows the parameter with its default: `Colour = C (black)`. **The match count and the list of matching parts are
those of the default values**, and the window and the **BOM** tab say so. The shortage analysis goes by the values you enter there,
and a [build](builds.md#values-of-a-designs-parameters) by its own.

### Pinning an Exact Part

For components that must be a specific part (for example a particular IC), use the
**pinned part** field to select that part directly. When a part is pinned, the attribute
matchers are ignored, those that compare with a parameter included, and the line item resolves to exactly that part. A part that a line of any
revision is pinned to cannot be deleted, only archived.

### Archived Parts

Archived parts never match a line item: a line that matches by category and attributes leaves
them out, and a line pinned to an archived part matches nothing. Such a pinned line carries a
warning in the BOM table, in the shortage analysis and on the build's allocation line, so you can
pin a current part instead (or unarchive the part). Through the API and MCP the pinned part
carries `isArchived`, and a shortage line carries `pinnedPartArchived`.

### Parts Going Out Of Production

A line pinned to a part that is not recommended for new designs, in its last time buy or obsolete
shows the part's [lifecycle status](parts.md#lifecycle-status) beside it in the BOM table. It is the
status the part has now, and information only: the line still matches the part, and shortage analysis
and builds work as before. Through the API and MCP the pinned part carries `lifecycleStatus`.

### Live Match Preview

While a line is open in the [window that edits the BOM](#editing-a-bill-of-materials), the inventory parts that satisfy
what you have entered are listed beside it, so you can confirm that the line takes the parts you expect before
saving. A value that cannot be read, such as a unit that does not fit, is named there at once. The BOM
table shows [the parts that match each saved line](#the-parts-that-match-a-line).

> Building and allocating concrete parts to designators is handled by the build flow.
> See [Builds](builds.md) to turn a revision's bill of materials into a production run. **Create build** in a design's
> details panel or in the **⋯** menu of its row [starts one](builds.md#starting-from-a-design).

## Shortage Analysis

The **Shortage** tab of the details panel shows the shortage analysis of the
selected revision. Enter a **target quantity** (how many units you intend to build) and the
analysis reports what cannot be fulfilled from current stock.

For a design with [parameters](#parameters) there is a field for each of them beside the target quantity, filled in with its
default value. Change one and the analysis follows; a value outside the parameter's range or list is refused, and the field
says why. For a build that exists the analysis takes the values the build has. A design used inside another one is worked
out for the values of the [variant](#variants) that the line takes, and named with them, such as "via Cord L=2".

- **Available** means only what is physically on hand and not held by another build: a part's
  current stock minus what other builds hold of it — the reservations of started builds and the
  allocations of builds still being allocated. Two planned builds that need the same parts
  therefore no longer both look fully covered: the second one sees the shortage. When the analysis
  is opened from a build, that build's own allocations and reservations stay available to it.
- **Incoming** is stock on its way: on order from a supplier, or made by another build that is not
  finished yet. A build still being **allocated** counts too, with all the units it is for: its
  parts are already held for it, so without it you would be told to buy them a second time. If you
  cancel such a build, the shortage appears again. A build's own output never counts for itself.
  Incoming stock is shown separately and never counts as available, so you do not start a
  build on parts that have not arrived. Other builds' allocations against incoming stock reduce it.
- **Held by other builds** appears under a line when other builds hold stock of its matching
  parts: each build is named with its design and revision, and how many it holds (allocated or
  reserved). You need permission to read builds to see the names; without it the numbers are the
  same.
- Permission to read designs is enough for the analysis with all its quantities.
- **Line shortages** lists each BOM line with what it asks for in **Part** (the part it is pinned to, or its category and
  attribute conditions, for the parameter values of the analysis), and its **Required**, **Available**, **Incoming**,
  **Short now** and **Short after delivery** quantities. The required quantity is
  `designators × quantity per designator × target quantity`, exact also for fractions. **Short now** is what on-hand stock cannot cover;
  **Short after delivery** is what is still missing once incoming stock arrives. Stock is
  **combined across all parts that match the line's spec**: on-hand stock of every matching
  part is used before any incoming stock, so a line is short only when the matching parts
  together cannot cover it. When several lines want the same part, a line that other parts also
  fit takes one of those and leaves the part to the line that needs it; when there is not enough
  for all of them, the line higher in the bill of materials is covered first. The icon at the start of
  a row says how the line stands, and hovering over it says so in words: a green tick for a line covered by stock on hand, an
  amber clock for one that is short now and covered after delivery, a red warning sign for one that is still short then, and a
  red question mark for one that no part matches; above the table you see how many lines are short now. Lines with no matching part are flagged. Lines whose
  shortage will be resolved by building a sub-assembly show a **"via [Design name]"** badge,
  indicating the shortfall is covered by exploding into that Design's BOM rather than
  purchasing the part. Hover a line row to reveal a navigation icon — click it to open the
  **Parts** list pre-filtered to all parts matching that line's spec (category and attribute
  matchers). If the line is pinned to a specific part, the icon navigates directly to that
  part's detail.
- **To acquire**, beside the lines in a wide window and under them in a narrower one, is the exploded list of purchasable parts you need to obtain, with the
  total shortage quantity for each. It is based on the shortage **after delivery**, so parts
  already on order are not bought a second time. When the analysis counts on a build that is still
  being allocated, the parts **that build itself is missing** are in the list too, because it cannot
  start without them. For example, a sub-assembly's build needs 10 resistors and only 4 are in
  stock: the sub-assembly shows as incoming, and 6 resistors are to be acquired. The build's own
  analysis lists the same 6, so add them to a shopping list from one of the two only.
  A part is listed **more than once** when other parts can substitute for only some of its
  quantity; under each such row you see which parts fit it.

When every line is covered only once incoming stock arrives, the analysis says so in a warning
and still lists the lines that are short now.

If a matching part is itself the output of another Design, the analysis nets that
sub-assembly's own stock first and then recurses into that Design's latest revision, so the
**To acquire** list contains only leaf (purchasable) parts. Stock shared between several
lines or sub-assemblies is counted once: the design's own lines are covered first, then the lines
of the sub-assemblies it still needs, and a line that several parts fit leaves room for the others
there too. If Designs reference each other in a loop, the
cycle is reported instead of analyzed.

Next to **To acquire**, click **Create shopping list** to add these items to a new or
existing shopping list, one that is still [open](purchasing.md#open-and-ordered-lists). If a shortage could be filled by more than one matching
part, choose which part to add from a dropdown. Every part offered fits the whole quantity of its
row: a part of which only some can be substituted has a row for each quantity. Only genuinely purchasable parts are
offered, not sub-assemblies the analysis would otherwise build. Quantities default to the
computed shortage and can be edited before adding, and remain editable afterward like any
shopping list item. This action requires permission to write shopping lists.

The same shortage preview appears in the **build create dialog** once you pick a revision
and target quantity, so you can spot missing parts before creating the build.

### Deleting a Design

Choose **Delete** in the **⋯** menu of a design's row or of its details panel, and confirm.

Deletion is blocked if the output part has any recorded inventory (current stock above zero or any historical stock movements). Move stock to zero and ensure no inventory history exists before deleting.

## Assembled Parts in the Parts List

The Parts list includes an optional **Source** column (hidden by default — enable it via **Configure list**). Parts created as the output of a Design show an **Assembled** badge in this column.
