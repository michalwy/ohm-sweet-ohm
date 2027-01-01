---
title: Builds
---

A **build** is a concrete production run of a design revision for a target quantity. A build
walks through a series of states, and each state change moves stock: from planning, to a hard
reservation, to actual consumption, and finally to producing the design's output part.

Builds live under **Builds** in the workspace navigation. Reading builds requires the
`builds:read` permission; creating and advancing builds requires `builds:write`.

The builds list shows each build's **Allocated** progress (how many of the required designator-units
have a `BuildLineAllocation` covering them, as a fraction and progress bar) and its **Assembled**
progress (how many designator-units have been marked assembled). Both columns follow the same visual
treatment: a numeric fraction and a progress bar. Columns can be shown, hidden, and reordered from
*Configure list*.

Click a build to open its [details panel](index.md#the-details-panel) under the list. Its output part,
output location, target quantity and progress stay in sight over its two tabs:

- **Units** — every unit with its designators, where you [assemble](#assembling-and-completing) them. A build that
  is still allocating has no units yet, so the tab comes with **Start**.
- **Allocations** — the BOM lines with the parts and locations each one takes, where you
  [allocate](#allocating-parts) them. What you typed and did not apply yet stays while you look at the other tab.

The buttons that move it on are at the right of the panel's first line: **Apply**
and **Start** while it is allocating, **Receive finished units** once it is started; the rest is in the
**⋯** menu beside them: the printouts, **Close build**, **Cancel build** and **Delete**.

## Stock terms

A build shows all of these for its parts to everyone with the `builds:read` permission.

- **On hand** — the stock you physically have (the Stock column on the parts list).
- **Incoming** — stock that isn't on hand yet but is on its way: on order from a supplier, or being
  produced by another started build. A build can plan against incoming stock, but cannot **start**
  until it actually arrives as on-hand stock. The [shortage analysis](designs.md#shortage-analysis)
  also counts what a build still being allocated will produce; you can allocate those units once
  that build has started.
- **Allocated** — a soft, informational reservation ("I plan to use these"), covering both on-hand
  and incoming stock. It does **not** reduce what is available, and over-allocation is allowed.
- **Reserved** — a hard reservation. It reduces **Available** stock, so reserved parts cannot be
  used by another build until they are consumed or released.
- **Available** — `On hand − Reserved`. This is the amount you can still commit elsewhere. The
  parts list has optional **Reserved**, **Allocated**, and **Available** columns (enable them
  from *Configure list*).

## Creating a build

1. Open **Builds** and choose **New build**, or [start from a design](#starting-from-a-design).
2. Pick a **design** and one of its **revisions**; the latest one is chosen for you. The list of designs has a search field
   that takes a part of the design's name or of its output part's catalog number.
3. Choose an **output location** — where the finished output part will be received on completion.
   This is required; a build cannot be created without one. It is pre-filled with the output part's
   default location, or, when the part has none, the
   [workspace default location](inventory.md#workspace-default-location).
4. Enter the **target quantity** — how many units of the design you intend to produce. A design with
   [parameters](#values-of-a-designs-parameters) also has a field for each of them.

A revision whose BOM has no designators gives nothing to assemble, so OSO refuses to create a build
of it ("nothing to assemble", `nothing-to-assemble`); starting such a build, made before this rule,
is refused the same way. Add BOM lines to the revision first.

One unit can have at most 10,000 designators, and all units of a build together 50,000 (for example
250 boards of 200 parts each). A larger build is refused when it is created or started (`build-too-large`):
make several smaller ones.

Once a revision and target quantity are set, the dialog shows a **shortage preview** — which
BOM lines cannot be fulfilled from available stock and which parts you would need to acquire or
sub-build. This is informational and does not block creating the build. See
[Shortage Analysis](designs.md#shortage-analysis) for how it is calculated.

While a build is **Allocating**, the shortage analysis is also accessible from the **Allocations** tab of
its details panel. There the build's own allocations count as available to it, while what other builds hold
(allocated or reserved) does not, and the analysis names those builds. For any shortage line sourced by a sub-assembly, a **Create build** button appears next to
the sub-design name in the shortage modal. Clicking it closes the modal and opens the build
creation dialog pre-filled with the sub-design's latest revision and the unmet quantity as the
target quantity, and, when a [variant](designs.md#variants) is short, with that variant's values; the output
location is pre-filled as above, otherwise you still need to choose one before creating. From then on the analysis shows those units as incoming, and lists under
**To acquire** what the new build is itself missing. The resulting
sub-build is independent — no parent/child link is stored.

When the build is created, the chosen revision's bill of materials is **frozen** into the build:
each BOM line becomes a build line. Each designator needs `target quantity` parts, so a line with
designators `R1, R2, R3` and a target quantity of 2 requires 6 parts in total. The build also
pre-fills a suggested allocation for each line from stock that is currently available, which you
can adjust. The suggestion looks at all lines together, the way the shortage preview does (without the output of builds still being allocated): a line
that several parts fit leaves the part another line needs to that line, and a line that on-hand
stock cannot cover is planned against incoming stock of any part that fits it. Stock that other builds have already allocated or reserved is left out of the
suggestion, so a second build planned on the same parts starts without them.

### Starting From A Design

**Create build** on the **Designs** page opens the same window with the design filled in:

- in a design's [details panel](designs.md#viewing-design-details): the revision chosen there, with the target quantity and the
  parameter values entered on its **Shortage** tab, if any;
- in the **⋯** menu of a design's row: the latest revision;
- beside a [variant](designs.md#variants) on the **Variants** tab: the revision chosen in the panel, with the values of that
  variant.

You can still change everything. Once the build is created, its page opens, where you allocate its parts. You need
permission to create builds; you do not need permission to edit designs.

### Values Of A Design's Parameters

A build of a design with [parameters](designs.md#parameters) is for **one set of values**, such as `L=2`, given when it is
created and fixed from then on. **New build** has a field for each parameter, filled in with its default, and its shortage
preview follows them. The formulas of the BOM are worked out for
these values and **frozen** with the build: a later change of a formula or a default does not touch it. A line that comes to 0
is not in the build, nor does it count towards the largest build allowed. A value that a parameter does not allow, and a formula without a usable result, are refused, and no
build is created.

Where the BOM [compares with a parameter](designs.md#comparing-with-a-parameter), the values of the build also decide which
parts fit a line: those filled in when it is created, those offered while you allocate, and those that **Change part**
takes. They stay the build's own when a default changes.

The build produces the output part of [these values](designs.md#variants), its **variant**, made with the first build
that needs it. So stock, planned and in production quantities and the cost per unit are those of cords of that length alone. A
build shows its values behind the design's name in the list, under its name in the details panel, and on both printouts.
Its output part's catalog number names them too (`CORD-0001 L=2`).

## Build states

| State | What it means | Effect on stock |
|---|---|---|
| **Allocating** | Editable at any time. Allocate each line to one or more parts. | Every saved entry immediately marks parts **allocated** (informational) |
| **Started** | Stock is hard-reserved. | Converts allocated into **reserved**; reduces Available |
| **In progress** | At least one designator assembled. | Each assembled designator **issues** its parts from the line's source location |
| **Completed** | Every unit received, or closed by hand. | Every finished unit is **received** as the output part into the output location |
| **Cancelled** | Stopped manually. | Receives finished units not received yet; releases the remaining allocation/reservation |

A build stays in **Allocating** for as long as you're planning it — there is no separate "Allocate"
step or locked-then-reopened state. Allocation entries can be added, edited, or removed at any time
before you choose **Start**, and every save immediately updates the **Allocated** figures shown on
the parts list.

Every build action — saving allocations, **Start**, **Assemble**, **Assemble whole unit**,
**Receive finished units**, **Close build**, **Cancel** and **Delete** — takes effect once. While one is running, the build's action buttons are
disabled. A repeated request (a second tab, or an API or MCP retry) is refused with the action's
usual error, such as "already assembled", and changes no stock.

Starting a build and assembling a whole unit take about the same time for a large board as for a
small one: a unit of hundreds of designators is assembled in one step. If the server cannot complete
an action, you see "The server could not complete this. Nothing was changed; try again." and no
stock moves; the API and MCP answer with a fixed error code (for example `assemble-failed`) and
never with internal error text.

## Allocating parts

While a build is **Allocating**, open it and allocate each line. The lines are a list: each shows its
designators, its category (**spec** opens what a part has to match), the parts it takes with their source
location and quantity, and how much of it is allocated. In a narrow window the fields of a line stand one
under another. A line can be **split across
several parts** — for example 50 resistors met as 20 from one part and 30 from another — and each
part is drawn from its own **source location**. For each entry you choose the **part** (from the
parts that match the line's specification **and still have available stock**, each shown with its
manufacturer and available quantity), the **source location** to consume from, and a **quantity**.
**Add part**, at the end of the line, adds another entry, pre-filled with the next best available part, location, and
quantity to cover what is still unallocated (for this line only; other lines keep their
allocations); adjust it as needed. The remove button drops an entry.

Saving refuses a part that does not match its line, an archived one included. An allocation saved
before its part stopped matching (the part was archived, or the BOM line changed) stays as it is
until you change the allocation: then remove that entry or choose a matching part.

An entry can also be left **without a source location**, which plans against **incoming** stock
(on order from a supplier, or being produced by another started build) instead of on-hand stock —
labeled **Incoming** rather than **On hand**. This lets you prepare a build ahead of parts arriving.
Each line's progress bar shows both shares side by side (dark green for on-hand, light green for
incoming). An incoming-backed entry always keeps its line — and so the build — from being ready to
**Start**, since starting requires the parts to be physically on hand; once the incoming stock
actually lands, edit the entry to add a real location (an ordinary save, no extra step needed) and
the build becomes start-ready.

Each designator of each unit takes the line's **quantity per designator** (frozen from the BOM when
the build is created) from a single part and location, so an entry covers whole designators: its
quantity is a multiple of the line's quantity per designator. A line of 0.5 m of wire per designator
for 4 units needs 2 m, allocated as 0.5, 1, 1.5 or 2 m per entry, never 0.75 m. Such a line shows
its quantity per designator beside its category.

Each line shows its running **Allocated** total against the required quantity. You cannot allocate
more of a part than is **available** — on hand plus incoming, combined — nor more from a location
than that location has **available** there — the source-location picker and its per-location
figures already net out any hard reservation another started build holds at that location, so an
entry that exceeds either is highlighted.

**Apply** saves the allocation of **all lines at once**, in a single step. This is deliberate: it
keeps the whole build consistent, so rearranging parts between lines (for example moving a part off
one line and onto another) can never leave the build temporarily over-allocated. Apply is available
once your edits differ from what is saved, every entry is complete, and nothing exceeds available
stock; partial lines are allowed while you work.

**Start** becomes available once every line is fully allocated — every entry has a real source
location — and your changes are saved; it stays disabled otherwise.

Because allocation is a soft, informational hold, stock can still move while a build is
**Allocating** — for example another build reserves the same part, or someone transfers stock out
of the chosen source location. The build detail view re-checks the allocation against current stock
continuously and shows a warning banner naming the affected part(s)/location(s) when the plan no
longer holds. The warning is informational only; it does not block **Start**, but starting will
still fail with the same guard described below until the allocation is fixed or stock is restored.

## Starting a build

Once every line is fully allocated, choose **Start**. A build can only start when:

1. Every line is fully allocated.
2. **Available** stock (on hand minus existing reservations) covers every part's requirement.
3. Each chosen source location physically holds enough of its part.
4. Each chosen source location still has enough of its part **free** once the reservations other
   started builds hold there are set aside. Two builds can therefore never both start on the same
   units at one location: the second is refused at **Start**, with a message saying how much is
   free at that location and which build (or builds) hold the rest, instead of failing later at
   assembly.

Starting converts the soft allocation into a hard reservation, so the reserved parts are no
longer available to other builds. Starting also **distributes** each line's allocation down to a
per-unit assembly list: every one of the build's `target quantity` physical units gets its own
assignment for each designator, each naming a concrete part (and location). When a line is split
across parts, units are handed out in order, and each assignment reserves (and, when assembled,
consumes) the line's quantity per designator, so a single designator can end up using different
parts on different units (possible when the target quantity is greater than one) — for example
unit 1's `R5` might use one resistor and unit 3's `R5` another.

## Assembling and completing

From **Started**/**In progress**, the build detail view shows a grid of its units (boards) —
**Unit 1** through **Unit *target quantity***, each labeled not started, in progress, or complete.
Select a unit to see its designators and the part assigned to each. Assemble a single designator
(**Assemble**) or the whole selected unit at once (**Assemble whole unit**) — useful for building
board by board. Assembling issues the part from that designator's source location for that one
unit (reducing on-hand stock) and releases its reservation.

If the wrong part was actually used, choose **Change part** on a designator that has not been
assembled yet (on that unit) and pick any part that matches the line's specification (with its
source location); the reservation moves to the new part for that unit only — other units of the
same designator are unaffected. The new source location must have a unit of that part that no
other build has reserved there. A source location is required: "no location" exists only while a
build is allocating, so a reassignment without one is refused (`source-location-required`; through
the API or an assistant, the location field is required). A unit is finished (complete) once every one of its designators is
assembled.

### Receiving finished units

Finished units do not have to wait for the whole build. **Receive finished units (N)** puts every
finished unit that is not in stock yet into the output location as the output part, so five
finished boards of ten can be used or counted at once. The build stays open, the units grid marks
those units **received**, and the progress shows how many units are finished and how many are
received; the parts list's **In production** goes down by the units received. When the last unit is
assembled, every unit not received yet is received and the build completes.

Every movement a build books names the build: the issues of its assembled designators and the
receipts of its finished units. The part's movement history shows it in the **Source** column as a
link to the build.

Assembling takes a part's **New** pieces at the source location first, then NOS, not stated, used and
salvaged ones ([condition of stock](inventory.md#condition-of-stock)).

Each unit is received at the **cost of what it consumed**: every assembled designator's part of
that unit at the average cost of the pieces taken **when the designator was assembled**, which is what it
left stock at, added up. A purchase received between assembling a unit and receiving it does not
change what the unit costs, so the value of your stock is the same before and after a build, apart
from what new receipts bring. (Designators assembled before this rule, on 2026-12-17, are valued at
their part's average when the unit is received.) That cost enters the
output part's average cost, and the build shows the average over its received units as **Cost per
unit** under its target quantity, read from the receipts that name the build (units received
before movements named their build are not counted). A part without an average cost adds nothing; if none of a unit's
parts has one, the unit is valued like any receipt without a cost, at the output part's own average
([what a movement costs](inventory.md#what-a-movement-costs)).

### Closing a build early

**Close build** completes a build before every unit is finished, for example when the rest will not
be built. Finished units not received yet are received, the reservations of the designators not
assembled are released, and the units never finished stop counting as in production. Parts already
assembled into an unfinished unit stay used, as when cancelling. A build with no finished unit
cannot be closed; cancel it instead.

## Printing a pick list

From **Allocating**, **Started**, or **In progress**, choose **Print pick list** in the **⋯** menu to open a
printable document (in a new tab) listing every part to physically gather, grouped by **source
location** to minimize walking back and forth, with a blank checkbox next to each line for
tick-off while picking. Each line shows the part's catalog number, manufacturer, the BOM line's
full category, and quantity needed at that location.

- While **Allocating**, quantities come from the current allocation plan (incoming-backed entries
  have no location yet, so they appear ungrouped until a location is assigned).
- While **Started**/**In progress**, quantities reflect the full original allocation, with a note
  on any line where some units have already been assembled — the list does not shrink as you
  assemble, so it always shows the complete picture for the build.

The page reflects live data each time it is opened; nothing is saved when you tick a box or close
the tab. Use your browser's print dialog (including "Print to PDF") to produce a physical copy.

## Printing an assembly list

From **Started**, **In progress**, or **Completed**, choose **Print assembly list**, in the **⋯** menu until the build is completed, to open a
printable document (in a new tab) for use while assembling. It mirrors the unit grid from the
build detail view: grouped by **unit**, then by **designator** in order, each line showing the
designator, the assigned part's catalog number, manufacturer, full category, and source location.
Designators that are already assembled are shown checked and struck through — the list always
shows every designator for every unit (it never shrinks), so it reflects current progress on
re-print rather than only what remains.

## Cancelling

Cancelling releases stock that has not yet been consumed:

- From **Allocating**, the soft allocation is released.
- From **Started**/**In progress**, the remaining reservation is released. Units already received
  stay in stock, and **finished units not received yet are received first**, into the output
  location at the cost of the parts they consumed, as closing does: their parts are used, so the
  boards stay in the books. A unit you do not want in stock is then taken out with a stock
  adjustment, which leaves a record. If a finished unit cannot be received — the build has no output
  location, or it is archived — the cancel is refused and nothing changes.

Designators that were already assembled are **not** reversed — those parts were physically used.
To recover them (for example by desoldering), make a manual stock adjustment in
[Inventory](inventory.md).

## From An Assistant Or Script

Builds — listing, creating, allocating, starting, assembling (one designator or a whole unit),
receiving finished units, closing, cancelling and deleting them, their pick and assembly lists, and the builds holding or producing a
part — are also available through the API and the MCP server, with the same rules and stock effects
as these screens. See [API & MCP](api-and-mcp.md#what-is-available). In claude.ai and Claude
Desktop, a build's pick list can appear as an interactive checklist in the conversation, where
ticking a designator assembles it as **Assemble** does here (see
[API & MCP](api-and-mcp.md#a-builds-pick-list-in-the-conversation)).
