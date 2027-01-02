# Parts, stock and builds

The rules of [`architecture.md`](architecture.md) come first; these are the area's own.

- Manufacturers are workspace-scoped organizations with a `manufacturer` role, not a
  manufacturer-only table (ADR 0009). Do not infer supplier, buyer, purchase or pricing behavior from
  this model.
- Category attributes (ADR 0011): attributes are workspace-scoped dictionary records; category
  attachments/overrides define defaults, sort order and `isPrimary`; a category's `valueAttributeId`
  controls the parts-list Value column; all attributes are optional.
- A part form's effective attribute set is the primary category's attributes plus the secondary
  category's, deduplicated by attribute id. When an attribute appears in both, the primary category's
  configuration always wins. The parts-list Value column comes only from the primary category's
  effective `valueAttributeId`.
- Part attribute values survive category changes. Removing a local attribute attachment or changing a
  part's primary or secondary category must not delete existing `PartAttributeValue` records; if the
  attribute becomes effective for that part again, reuse the saved value.
- **Never show, search or sort a stored value by `displayValue` alone** (#764): a choice's label comes from its
  option, because the stored text keeps the old name after a rename. Select `shownValueSelect` and read
  `getShownValue` (`attributeValues.ts`); SQL joins `AttributeChoiceOption`. That is for defaults and
  matchers, which hold one option. **A part's value can hold several** (#762): read it with
  `readShownAttributeValues` or `shownValueSql`, and ask for one option with `hasOptionWhere`
  (`shownAttributeValues.ts`), never by `choiceOptionId` alone, which is only the first of them.
- When a local category attribute attachment overrides an inherited one, detaching the local
  attachment reveals the inherited effective attribute instead of removing that attribute from the
  category.
- Per-location stock (ADR 0034, #378): `PartLocationStock` is derived from `InventoryEntry` and never
  edited on its own. Whatever writes an `InventoryEntry` calls `applyMovementToLocationStock` in the
  same transaction (`applyMovementsToLocationStock` for a batch, #379); read balances with
  `getPartLocationBalancesWithDb`, never by summing the history.
- Condition of stock (ADR 0049, #627): a movement says which pieces it is about (`condition`). A new
  path that writes an `InventoryEntry` passes the condition on to the balances; one that takes stock
  resolves it with `resolveHeldCondition` (a person or a caller says which) or `takeInBuildOrder` (a
  build). Read a cost with `getConditionCost`, never from `Part.avgNetCostPrimary` alone, which is an
  average over the conditions. "Not stated" is derived, never stored, and a part nobody gave a
  condition to keeps the single average it always had.
- Returns to a supplier (ADR 0050, #423): the only `ISSUE` that moves the average cost, because it
  leaves at what the pieces came in at (`purchaseOrderReturnId`, `getReceivedCost`). What an order
  item still waits for is `getItemOutstanding` (`orderProgress.ts`), or `outstandingQuantity` on the
  order detail, never ordered minus received: a replacement is on order again after its item was
  received in full. What closing an order gave up is on the return (`givenUpQuantity`, #737).
  A return can be undone (#748), and its row stays: a query over returns leaves out those with
  `undoneAt`, as `getOrderReturns` does. The movement that undoes it is a `RECEIPT` without an order
  item, so that it never counts as received.
- Undoing a receipt (ADR 0052, #713) or a return works the averages out again from the state before it,
  through the movements since (`stockState.ts`, `applyMovement`). A change to how a movement moves an
  average goes into `getChangedConditionCosts`, which both use; a new way to change an average
  without a movement has to be known to `averageReplay.ts`. A query that sums an order item's receipts
  leaves out the undone ones (`undoneByEntry: { is: null }`).
- An additional cost added after a receipt (ADR 0015, #714) is the only thing that changes an average
  without a movement (`lateCosts.ts`): it takes the locks of the order and its parts, and writes the
  part's state before it so that it can be taken back. What a piece carries of it, at the time or when
  it comes later, is `getLateShares` (`lateShares.ts`, #736).
- **A BOM line's quantity comes from `getLineQuantity`** (`src/server/designs/lineQuantities.ts`, #826, ADR 0055), for the
  values that are built with. `quantityPerDesignator` read alone is wrong for a line with a formula: it is the result at
  the defaults. **Which part a build makes comes from `src/server/builds/buildOutput.ts`** (#827), in Prisma and in SQL: never
  reach it through the build's design, for a design with parameters has an output part per variant. A formula is written only under `lockParametersOfRevision`, taken before the revision's lock.
- **A BOM line's matchers are read with `withParameterValues`** (`src/server/designs/parameterMatchers.ts`, #829, ADR 0055) for
  a build or an analysis: a stored matcher that compares with a parameter holds the value of the default only.
- **The parts that a stored BOM line takes** are always `toMatchSpec` and `findMatchingPartsForSpecs` (`src/server/designs/matching.ts`):
  the count in the BOM tab, the list under it (`lineMatches.ts`, #873) and the shortage analysis agree because of it. That list shows the
  columns of the parts list, read through `getPartsListPage` (#886), with the same rights, except that what is in stock there is for those with `inventory:read` (#873).
- **Every quantity and cost column of the parts list needs `parts:read` only** (#210, confirmed by the owner 2027-01-01, #898), also over
  REST and MCP and for sorting. It is a decision, not a missing check; `parts-list-sort.test.ts` guards it.
- Which stock covers which BOM line (#735, ADR 0024) is decided in one place,
  `src/lib/stockMatching.ts`, for the shortage analysis and the pre-fill of a new build. Neither
  serves lines from stock on its own: a second way would make the two disagree. Only the analysis
  also counts the output of builds still being allocated (#749): an allocation may use what is on
  order or in production, nothing earlier.
- Archived parts (#410): a part with stock or any `InventoryEntry` is never deleted, only archived
  (`Part.isArchived`); the database enforces it (both tables RESTRICT the part). The
  same goes for a part that an order, shopping list, design or build refers to; a pinned BOM line (#696)
  is guarded by `deletePartForActor` alone, because its foreign key would clear the pin. A new part list,
  search or picker reads through `getPartsListPage`, whose archived filter hides archived parts by
  default; a by-id read (pinned part, `get_part`, a link) still returns one. Archiving changes no
  stock, history or record that refers to the part.
- Lifecycle status (#628, the owner, 2026-12-25): `Part.lifecycleStatus` is the user's own statement;
  null means unknown. It only marks a part: no rule blocks, skips or prefers a part because of it, and
  whatever fills it in automatically writes an empty status only, never over the user's. DigiKey's
  answers do (#630, [`integrations.md`](integrations.md) § *Lifecycle status*).
- Replacement part (#629, the owner, 2026-12-25): `Part.replacedById` is information only; nothing
  switches to it on its own. Whatever writes it calls `assertReplacementAllowed` first, in the same
  transaction.
- Archived locations (ADR 0013): a location can be archived only when stock is zero for every part;
  archived locations stay visible in stock read views and cannot be used in new stock movements.
- Equipment (#893, ADR 0056) is not a part and never touches stock, costs, BOMs, builds or their reports. Its
  keys to locations and organizations are SET NULL, so only the app refuses to archive or delete one it names
  (`location-has-equipment`, `referenced-by-equipment`): a new way to remove either needs that check too, under a
  lock on the row.
- Equipment on purchase orders (#895): an equipment line is `partId` null and `isEquipment`, so code that tells a part
  line by `partId` needs no change. Every change of a record's state or quantity raises `Equipment.changeCount`, or
  undoing a receipt or a return would overwrite it. A record's price is worked out from its order on reading, never stored.
- Files of equipment (#911): the database deletes them with the record. So whatever deletes a record for another reason than
  that somebody asked for it refuses first while it has files (`equipment-has-files`, `takeBackEquipment`).
- Default locations (#37, #39): a part's own `defaultLocationId` wins; a part with none falls back to
  the workspace's `Workspace.defaultLocationId` (Settings → Inventory). Both must name a non-archived
  location of the same workspace when set, and a location that either names cannot be deleted
  (`location-in-use`). Pickers resolve the preselection with `resolvePreselectedLocationId`
  (`src/lib/defaultLocation.ts`): the receive-order dialog and a build's output location.
- Build mutations (ADR 0021, #371): a new one runs in `runBuildTransaction` and calls
  `lockBuildOrThrow` before it reads the build's state or rows, then locks parts; never check a
  build's state outside its transaction. Refusals are thrown as `BuildActionError`; anything that is
  not a domain code is logged and returned as the action's fixed `…-failed` code, never as its text
  (#379).
- Work that grows with a build is written in batches (#379): starting a build and assembling rows
  send a number of statements that grows with neither the designators nor the parts — the
  assignment rows in one `createMany`, the issues through `issueQuantitiesWithinTx` (one `ISSUE` per
  designator, of the row's quantity, ADR 0024, ADR 0036), part counters through `groupByAmount` (one `updateMany` per distinct
  quantity). A new build or stock path does not loop a statement over rows or parts.
  `tests/integration/build-large.test.ts` counts the statements. The few transactions whose work
  still grows with the input (starting, assembling, receiving an order) take
  `LARGE_TRANSACTION_OPTIONS` (30 s) instead of Prisma's 5 s.
- Receiving an order is written in batches too (#799): `receiveQuantitiesWithinTx`
  (`src/server/inventory/receiveQuantities.ts`) books any number of receipts as
  `createInventoryEntryWithinTx` books one, working each part's averages out in memory with
  `applyMovement`. A change to how a receipt is valued goes into the functions both share
  (`getMovementCost`, `getChangedConditionCosts`). The movements of one batch have the same
  `createdAt`, so their ids ascend in the order they were booked; `purchase-order-receive-batches.test.ts`
  compares a batch with the same receipts booked one by one and counts the statements.
- **When a movement happened is not when it was entered** (#788). `InventoryEntry.occurredAt` (and
  `PurchaseOrderReceipt.receivedAt`) is a past day given by hand, on a delivery or on a movement recorded
  by hand (#790), null for "when it was entered". It is
  for the history (`readMovementPositions`) and the exchange rate alone. Whatever asks what came before
  or after (averages, undoing, returns, late costs) goes by `createdAt` and id; never set `createdAt`
  to a past day.
- **What an order received is not always what came into stock** (#789). An item's `receivedQuantity`
  counts pieces that were gone when an old delivery was entered; `PurchaseOrderReceiptLine.goneQuantity`
  says how many. A receipt's movement is the line less these, and there is none when all are gone.
  Whatever asks which pieces of an order are in stock, or can go back, takes them off (`getGoneByItem`,
  `getCoveredInStock`).
- **Stock integrity report (#422; a workspace's since #547)** — `getStockIntegrityReport`
  (`src/server/inventory/stockIntegrity.ts`, page `/w/<slug>/settings/stock-integrity`) recomputes every stored quantity from its source in SQL and lists
  only the differences: `Part.currentStock`, `onOrderQty`, `plannedQty`, `allocatedQty`,
  `reservedQty`, `inProductionQty`, `PartLocationStock.quantity` and its split by condition, plus negative stored location
  balances and draft/ordered orders whose items are all received; since #462 also stored numbers
  that are NaN (the tables and columns are listed in `NUMBER_COLUMNS`: a new stored decimal column
  belongs there), locations holding less than started builds reserve there, and started builds'
  reservations without a location. Its file comment holds the
  definition of each quantity; **a change to what a mutation adds to or takes from one of these
  quantities (a new order status, partial build receipts, fractional reservations…) changes that
  definition too, in the same task**, or the report lists every row of the new kind as drift.
  It reads one workspace's rows only, and only for that workspace's administrators, as its settings
  are (the owner, 2026-12-18, #547: it left the instance administration panel): the settings page
  (session `admin`), `GET /inventory/stock-integrity` and the MCP tool `get_stock_integrity_report`
  (token `workspace:read` and the user's administrative role, `workspace-requires-admin`). Read-only;
  a repair would rewrite data and needs the owner's decision.
