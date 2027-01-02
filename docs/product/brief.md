# Product Brief

## Name

OhmSweetOhm, abbreviated as OSO.

## Purpose

OhmSweetOhm is a web application for managing a home electronics workshop. Exact workflows must be defined through future product decisions.

## Language

The app starts in English. Additional languages should be possible later.

## Initial Scope

The first product feature is a parts list.

Parts currently represent real purchasable electronic parts and are tracked by manufacturer organization and catalog number. A part is unique within a workspace by the combination of manufacturer organization and catalog number. The manufacturer organization is a reusable workspace-scoped entity so the same organization can later take other roles if those workflows are defined.

Current implemented extension scope beyond the base parts list includes:

- workspace-scoped part categories and category attributes
- workspace-scoped attribute dictionary
- workspace-scoped units
- a default storage location per part, with a workspace-wide fallback for parts without one, preselected when receiving purchase orders and as a build's output location
- workspace-scoped storage locations, each with a view of the parts stored in it (optionally including its sublocations), created one by one or generated as a whole multi-level structure (a counter per level, reusing locations that already exist)
- stock movements (receipt, issue, transfer, adjustment)
- a stock-take of a storage location (count, preview the differences, post them as stock-take adjustments in one step)
- a stock value report (on-hand quantity × average net cost, in the primary currency: total, by primary category and by storage location)
- a lifecycle status per part (active, not recommended for new designs, last time buy, obsolete, or unknown), set by hand or, while unknown, filled in from DigiKey's answers, which marks the part and blocks nothing
- the part that replaces a part (one, of the same workspace), recorded by hand and shown from both sides; nothing switches to it on its own
- a minimum stock per part, and a low-stock list of the parts whose stock plus on order is below it, adding the gap to a shopping list
- supplier integration settings (DigiKey and TME) and active provider selection
- shopping lists (informal lists of parts to buy)
- workshop equipment (tools and instruments with their accessories, which are not parts: state, place, whom it is lent to, warranty, purchase typed by hand or taken from the purchase order it came on, also afterwards from an older order, a history of every change of state, place and quantity, and, where the installation keeps files, its pictures and papers, see ADR-0056), with a count in the menu of the warranties that end within 60 days
- purchase orders (formal per-supplier orders with item-level receive flow)
- designs (recipes for building parts in-house, each with an auto-created output part and a revision history; each revision carries a bill of materials of attribute-based line-item specs that resolve against inventory; a design can have numeric parameters, such as a length, that line quantities are formulas over, with an output part for each set of values built, see ADR-0055)
- builds (production runs of a design revision for a target quantity, advancing through allocating → started → in_progress → completed/cancelled, with per-part allocated/reserved/available stock tracking; allocation is continuously editable and can plan against incoming as well as on-hand stock, see ADR-0025)

Part lifecycle rule (the owner, 2026-12-16, #410): a part with stock or any stock movement history cannot be deleted, only archived; an archived part is hidden from the parts list, search and pickers, keeps its stock and history, and can be unarchived. A part without history can still be deleted.

Location lifecycle rule: a location can be archived only when its stock balance is zero and no equipment is kept in it. Archived locations are read-only for inventory movement purposes and remain visible in stock views when they still hold non-zero balances from earlier history.

Purchases workflow decisions (see ADR-0014): shopping lists are informal and ad-hoc with no supplier; a list whose items are all on orders is Ordered and hidden by default, any other is Open, worked out from the items and never set by hand (#868); purchase orders are formal per-supplier documents with states DRAFT → ORDERED → RECEIVED, or CLOSED (ended after a partial delivery) or CANCELLED (ended with nothing received) (#408); a receipt may exceed the ordered quantity, with a warning; received items can be returned to the supplier for the money or a replacement, at the price they came in at (#423, ADR-0050), and a return recorded by mistake can be undone as long as nothing followed it (#748); a receipt recorded by mistake can be undone while its pieces are in stock (#713, ADR-0052); an additional cost can be in another currency and can come after the delivery, when it raises the average cost of the pieces still in stock (#714, ADR-0015); a placed order can have parcels, each with a carrier and a tracking number that links to the carrier's page, which change neither the order nor stock, and OSO asks no carrier for a status (#851); receiving items automatically creates RECEIPT inventory entries; shopping list items can be converted into a purchase order, taking their estimated prices along as prices to check (#712); suppliers are Organizations with a `"supplier"` role; an order line carries the supplier's own number (SKU), typed in its dialog (#711).

BOM line-item specs and attribute-based matching are defined (see ADR-0020). The build/assembly flow and state-driven stock transitions are defined (see ADR-0021): a build allocates parts and source locations per BOM line (splittable across several parts, see ADR-0023), reserves stock on start, consumes per assembled physical unit's designator (see ADR-0024), and receives the output part on completion. Allocation is continuously editable while a build is `allocating` (no separate allocate/reopen step) and can commit against incoming stock (on order or in production elsewhere) in addition to on-hand stock, though `startBuild`'s hard guard still requires real on-hand stock (see ADR-0025). Shortage analysis (see ADR-0024) counts as available what is on hand and not held by another build, allocated or reserved, and names the builds holding it (#420). Pricing policy and import behavior remain intentionally undefined.

## Open Questions

- Should OSO support offline-first usage?
