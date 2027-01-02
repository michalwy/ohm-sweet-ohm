# UI direction

- **Desktop only.** Do not design, implement or test mobile layouts, responsive mobile breakpoints,
  mobile navigation patterns or mobile-specific fallbacks unless a future product decision reverses
  this. One such decision: the reporter's own feedback pages (`src/app/feedback/`) are usable at the width
  of a phone (#652).
- Use modal dialogs for list actions such as adding, editing and similar focused workflows.
- **A record with lines is edited in one large dialog with one save** (the owner, 2026-12-30, #805): its own
  fields, its lines as a table and its totals together. Its preview takes only in-line edits, and has no button
  that adds, edits or removes a line, except where it can come when the rest is fixed: a late cost (#714) and a
  parcel (#851) of an order; what is a step of the record (receive, mark as ordered) keeps its own
  dialog. See [§ A record with its lines](#a-record-with-its-lines).
- Build dialogs with the shared `src/app/dialog-shell.tsx` primitives. Do not duplicate the dialog
  header, close button, viewport constraint or default-tab height behavior in feature components;
  extend the shared shell first when a dialog needs a new common capability.
- A form in a dialog is submitted with `onSubmit={submitForm(handler)}` (`dialog-shell.tsx`), never with a
  form `action` that is a handler of the page: React empties the form after it, also when the save was
  refused (#791). `pnpm lint` checks it.
- **A dialog that holds tables is large**: `largeDialogWidthClassName` and `largeDialogHeightClassName` (`dialog-shell.tsx`),
  the size of a record with its lines and of the shortage analysis (#863). None sets a large size of its own.
- **The fields of a small dialog stand in `dialogFieldGridClassName`** (`dialog-shell.tsx`, #853): related ones side by
  side, up to three in a row, never one on each line. New build (`new-build-dialog.tsx`, opened from builds and from
  designs) is the pattern.
- Tabs inside a dialog are visual grouping only. A dialog has one logical save action that persists
  values from all tabs and closes the dialog when the save succeeds.
- A dialog's height is set by its primary/default tab. It may be constrained by the viewport; when
  content exceeds it, only the dialog body scrolls while header and footer stay fixed. Switching tabs
  must not change the dialog height.
- Prefer in-place editing on lists where inline edits are practical and clear.
- Build list screens on shared base components for loading state, empty state, filters, table layout
  and endless scrolling. Extend the shared primitives first when several lists need the same
  capability.
- **Every page answers a click at once** (#578). The frame of a workspace — sidebar and page heading —
  belongs to the layout `src/app/w/[workspaceSlug]/(shell)/layout.tsx`, so it stays while the person
  moves between pages, and what follows the address in it (the current link, the heading, the loading
  state) comes from the registry `src/app/workspace-pages.ts`, never from the page. A **new workspace
  page** goes under `(shell)/`, is registered there with its label, icon, title, intro and loading shape
  (`list` or `content`), and returns only its content; it needs no `loading.tsx` of its own: the one
  beside the layout serves every page, and because it sits in the layout all pages share, the browser
  already has it and links prefetch nothing for it. `tests/unit/workspacePages.test.ts` fails for a
  page that is not registered. A page outside the frame (the printed build lists) has its own
  `loading.tsx`. The blocks are in `src/app/loading-state.tsx`: they take the place and size of what
  is coming, appear after a short moment so a quick page does not flash them, only fade (no movement,
  no pulse under *reduce motion*), and say "Loading…" to a screen reader. A page's own `notFound()` or
  `redirect()` comes after the loading state, when the status 200 has been sent, so **who may be here
  is checked in the layout above it**, which answers 404 or 307 as before.
- **The sidebar** (#75, #76): `workspaceNavGroups` in the registry holds its groups (Inventory,
  Production, Purchases, Dictionaries; the owner's, 2026-12-25), and a new page joins one of them. A
  **setting** goes under `(shell)/settings/` and into `workspaceSettingsGroups` (Workspace or Personal)
  instead: the sidebar has one Settings link, and the list beside a settings page is drawn by the frame
  (`WorkspacePageBody`), never by a layout under `settings/`, so the shared loading state answers
  clicks on it too. Every item is a `SidebarItem` holding a `NavIcon` (`src/app/nav-icons.tsx`) and its
  text in `sidebarLabelClass`: collapsed, the text is for screen readers and the tooltip. Collapsed is a
  class on `<html>` set before the first paint (`src/app/sidebar-collapse.ts`); style it with the
  `sidebar-collapsed:` variant, not with React state. The collapse control is at the top, beside the
  app's name. The foot stays short (#679): an entry about the app is an icon alone (`SidebarIconItem`,
  its text `sr-only`), one about the person goes into the menu under their email
  (`SidebarAccountMenu`), never into a new full row. Single groups do not collapse and items cannot be
  pinned (the owner, 2026-12-25).
- **A page that not every member may open** (#894) names its `permission` in the registry. The layout works out the
  hidden pages (`getHiddenPages`) and the frame leaves out their link and heading; the page itself still answers
  `notFound()` without the right, and its actions check it again. **A number beside a menu entry** is the `notice` of
  `SidebarPageLink`: the browser asks for it, so no page waits, nothing is shown for zero, and it has a text for a screen
  reader (`equipment-nav-link.tsx`).
- Hierarchical management lists (part categories, storage locations) are built on
  `src/app/tree-list.tsx`: `TreeList` owns the nested list, the expand/collapse toggle and indentation,
  `TreeListRow` the row chrome, `getTreeListRowToneClassName` the assignable/organizational colouring,
  `TreeListRowActions` the add-child and edit buttons and the row menu with delete, and `usePersistedTreeExpansion` expansion
  saved in localStorage. A screen supplies only the row content and its domain actions (#15).
- **A choice from a list that can be long** (designs) uses `SearchSelect` (`src/app/search-select.tsx`, #856), never a plain
  `<select>`; locations and categories have their tree selects on the same base (`tree-select.tsx`).
- **Tooltips and hover popovers** are built on `src/app/floating.tsx` (#129, #123): `Tooltip` labels
  an icon-only button — every icon-only row action is wrapped in one, with the same text as its
  `aria-label` and no native `title` — and `HoverPopover` shows richer content, mounted only once it
  opens, so a preview that fetches on mount fetches only for a deliberate hover (the entity links of
  `src/app/entity-links.tsx` use it for their part / purchase order / shopping list previews). Both
  open after a short delay, close on leave, Escape or scroll, and render in the browser's top layer
  (Popover API), so they also show above an open modal dialog. Placement is the pure
  `computeFloatingPosition` in `src/app/floating-position.ts`. Do not add ad-hoc per-button
  tooltips or another floating library; extend these.
- **Archive and delete are not visible in a list's rows** (the owner, 2026-12-30, #777): they are entries
  of the "⋯" menu at the end of the row, `RowActionsMenu` in `src/app/row-actions-menu.tsx`, also where
  delete would be its only entry. A new list does the same; a closed menu is one button, and its entries
  are rendered only while it is open. Removing a line inside a detail panel or a form (an order's item, a
  BOM line, a cost) keeps its own button.
- **A record's details lie under its list, never beside it, and a click on a row means the same everywhere**
  (the owner, 2026-12-30, #800): it shows the record in the panel. A page gives `ListWithDetails` one
  `ListSection` and, while a record is open, one `DetailPanel` (`src/app/detail-panel.tsx`); the panel owns its
  place, height, full size and Escape, so a page adds none of these. The rules without a DOM are in
  `detail-panel-layout.ts`: the height is dragged at the upper edge, kept in localStorage for each list
  (`oso:<list>-details-panel-height:<slug>`) and cut to what leaves list and panel usable.
  - `ListTable` gets the open record as `openRowId`; its row then stands out, stays in sight, and the arrow keys
    show the record they rest on (`use-open-record.ts`). A list that is not a table uses the same hook.
    Arrow keys pass records nobody asked for, so **what a panel asks of a supplier waits until the record has
    stayed open** (`part-supplier-prices.tsx`), and a panel must be cheap to open.
  - The open record is in the address (`writeSelectedRecordParam`), the page reads it, and the panel also opens
    for a record that is not on the loaded part of the list.
  - **Escape belongs to the innermost thing that is open.** A menu or dropdown that closes on Escape calls
    `preventDefault()`, else the panel under it closes too; an open dialog and a field being edited are known
    to the panel.
  - The panel is wide: tables take its width, short sections stand side by side in `DetailColumns`.
- **Every panel has the same header, and no panel has buttons of its own above its content** (#801, #128): the
  record's name, subtitle and state, the tabs, then on the right the `figure`, the actions, the full size and
  *close*. `figure` is the one amount worth seeing in every tab (an order's gross value); most lists have none.
  - **Actions** are given as data, so their order cannot differ: `actions` are the few used most, `mainAction` is
    the one that matters most now, always the last button and the only one of the panel in the accent colour, and
    `menuActions` is the rest, in the "⋯" menu where a row has it. Archive and delete are always there. The main
    action follows the record's state (*Receive items* for an ordered order, *Edit order* for a draft); what a
    state does not allow at all is left out, what only waits for something is disabled. A button that
    adds a line stays with its table, in the plain style, as long as the record has no large dialog of its own (#805).
  - **Tabs** are for a panel with more than one content. A page passes only those the person may see and gives
    each the number of its entries where it has one, so its queries run while the panel is open, not while the
    tab is; only the open tab is rendered. `flush` lets a tab that is one table reach the panel's edges. A tab
    is never blank: it says that it loads, that it failed or that there is nothing (`DetailMessage`). The tab
    chosen last is kept in localStorage for each list (`oso:<list>-details-panel-tab:<slug>`). Name and subtitle
    are cut to one line, so **a description or notes are never the subtitle**: they stand whole in the *Details* tab, the
    second one (#864). Only a part keeps its description there too, because a catalog number alone says little. The parts panel is the
    pattern: `part-detail-tabs.tsx`. What more than one list's tabs use (the line over a table, a fact with its
    name, a grid of fields that keeps the empty ones, a tab that is one table) is in `detail-tab-content.tsx`: extend it before you copy (#803).
  - **A list whose rows hold several rows of fields** (the allocations of a build, `BuildLineList` in
    `builds-client.tsx`, #861) is one grid, and its rows are subgrids of it, so the columns stand in line. It turns
    into wrapped fields by the width of the list (`@container`), not of the window.
  - **What must stay in sight on every tab** goes into the panel's `summary`, over what scrolls (the figures of a
    build). Keep it to a line or two, because the panel may be low. **A choice that two tabs share** (the
    revision of a design) belongs to the page and is named, and can be changed, on both. What somebody typed or
    selected in a tab is kept by the page too, because the tab is gone while another is open. A tab that the
    record's state leaves empty by definition (the units of a build that has not started) is left out.
- **A free text in a list takes one line** (`OneLineCell` in `list-table-cell.tsx`, #864), so a long description does not
  make its row higher. **An option of a select names its record and nothing more**; notes stand whole beside or under it.
- **A list inside a details panel, a record or a dialog is an `InnerList`** (`inner-list.tsx`, #30), never a `<table>` of
  its own: it has the column widths, order, choice and sorting of the main lists, remembered by the same
  `useListTableConfiguration` under its `listKey`.
  - Each column says its `id`, `label`, `defaultWidth` and `cell`, and `sortBy` unless there is nothing to sort by (a
    number in a text through `sortableNumber`). The one that `grows` takes the free width until somebody sets one.
  - All rows are there at once, so the list sorts them itself. The order in which you give them is the one it
    opens with. A list that has only the first of its rows says `comesSorted` in place of `sortBy`, and asks the server
    for the order in `settings.sorting` (the matches under a BOM line, #886).
  - **A column that this person or record does not have says `isAbsent`.** Left out of the array, it loses its
    remembered settings.
  - What can be done with a row is the `end` column, which stays last beside the button that chooses the columns;
    a box that selects it is the `lead`. A second row under the first is `renderDetails`, a row being edited
    `renderInstead`.
  - **A list with fields in its rows says `isTypedIn`**: it is sorted when the sorting is chosen and then stands still, so
    no row moves away under the cursor. What its dialog cannot do without says `isAlwaysShown` and cannot be hidden.
  - Several lists on one page that are set up as one (the matches under each line of a BOM) share
    `useInnerListSettings` and are `InnerListTable`s.
  - The allocations of a build (`BuildLineList`) have none of this: a line there is several rows of fields that stand on
    each other. Nor have forms, cards, the printed lists and the tables of the reports.
  - In a test, `withoutListControls` takes the sorting and the column choice out of the markup.
- **Filters and buttons above a list take one row** with the list's default filters in a window 1440 px wide
  (#800). `ListPageToolbar` puts the count and *Clear filters* over the buttons for this; a filter shown by
  default stays narrow (about `w-44`), and only the search field grows.
- **A filter over a fixed set of statuses takes several** (#881): type `multi-choice` in `FilterDefinition`, its text
  read with `readFilterChoices` (`src/lib/filterChoices.ts`). Nothing chosen is all.
- **A list remembers its filters** (#882) through `useFilterUrlState(filters, listKey)`: per list, workspace and
  person, in the browser. An address with any parameter wins and changes nothing remembered.
  - Ask for the list only once `areFiltersLoaded` (and the column settings) are, with `settledFilterValues`:
    `useListPages` takes `enabled`, so the unfiltered list is neither shown nor asked for.
  - The search says `isRemembered: false`. **A filter that names a record says `isKnownValue`**, or the list would
    open on a deleted one. An empty list with filters set shows `NoMatchesState`.
- Reserve URL state for navigation, filters, sorting, pagination, selected records and deep-linkable
  UI. Never put ephemeral success feedback in URL parameters; use a local toast.
- **Measured quantities are centered** — the part Value column and Quantity-type attribute columns,
  header and cells, in every list (#245). Build such column definitions with
  `partValueColumnFlags()` / `attributeColumnFlags()` from `src/app/list-column-align.ts`; `ListTable`
  centers the cells of any column marked `measuredQuantity`, so a new list needs nothing more. A table
  not built on `ListTable` uses `MEASURED_QUANTITY_CELL_CLASS` on that column's header and cells.
- **Table header rows** are styled once, in `src/app/globals.css`: every `<thead>` gets the
  `--color-bg-table-header` band, so a table adds no header fill or text colour of its own. A small
  table inside a cell or a form opts out with `data-plain-header`; a table without side padding takes
  `flush-table`; a column heading row that is not a `<thead>` takes `table-header-row`.
- **The mouse** (#846), all in `src/app/globals.css`: whatever can be clicked shows the hand by itself, a disabled
  control does not, so no component sets `cursor-pointer` on a button. A clickable element that is none of those
  (a row with `onClick`) sets it. An `InlineEdit` value keeps the text cursor. A hover background is
  `--color-bg-hover`, never `--color-bg-subtle`, which is the surface's own colour in the dark theme. Rows of every
  table in a details panel and in a dialog have it already; a list there that is not a table adds it to its rows.
- **A selected row** (the record that is open, a chosen entry) is `--color-accent-soft`, never a grey surface token:
  in the dark theme `--color-bg-muted` is the colour of the header band. It keeps that colour under the mouse.
- Use the semantic color tokens in `src/app/globals.css` for accent, success, error, warning and
  primary actions instead of hard-coding black action buttons.
- User-facing copy is English, structured so it can be localized later.
- A field whose value survives a reload by itself (a filter kept in the address) sits under
  `data-reload-safe`; anything else somebody typed keeps the page from renewing itself after an update
  (`architecture.md` § *An open page outlives a release*).

## A value edited where it stands

A preview edits single values with **one component, `InlineEdit` (`src/app/inline-edit.tsx`, #807)**; no preview
makes a field of its own. It takes the stored text, how it is shown, whether it can be edited, and `onSave`, which
answers with the reason of a refusal or null.

- A value that can be edited is a button: a border on hover and focus, a click or Enter opens the field. A locked
  one is plain text, with nothing that looks editable.
- Leaving the field or Enter saves at once, Escape brings the old value back. In a long text (`isLong`)
  Shift+Enter starts a new line. As it was, it saves nothing.
- **A refused text stays in the field with its reason.** It is sent again on Enter or once it is changed, not by
  passing through. When its place goes away (another record is opened), `onLost` says the reason in a toast.
- What each event does is `src/lib/inlineEdit.ts`, without React, so tests cover it.
- Where the same place shows one record after another, the content needs a `key` with the record's id.
- One exception, for values that mean nothing apart: a parcel's carrier and number (`purchase-order-parcels.tsx`,
  #851) are edited as one row with **Save** and **Cancel**. Enter and Escape do what they do in a single value.

What a value sends belongs to the record: for orders `src/lib/purchaseOrderInline.ts` and
`use-purchase-order-inline-save.ts`, for shopping lists `shoppingListForm.ts` and `use-shopping-list-inline-save.ts`.
Both go through `useInlineSave` (`src/app/use-inline-save.ts`) and the same call as the large dialog, one value at a time.

## Files of a record

Built for equipment (#897), to be used by the next record that takes files:

- **`useFileUploads`** (`src/app/use-file-uploads.ts`) sends them one after another and says how far each is. It belongs to the page's client
  component, so that it goes on when the tab or the record changes. What can be said before sending is `src/lib/fileUploads.ts`, without React.
- **`DetailPanel` takes `fileDrop`**: files dropped anywhere on the panel, and the tab that shows them. Pass it only to who may add some.
- **`StoredPicture`** (`src/app/stored-picture.tsx`) shows one version of a picture, and its `fallback` while it does not come. Use `list` for
  anything small and `page` for the large view, never the original.
- A file field sits under `data-reload-safe`, as it is emptied at once.

## A record with its lines

The large dialog is shared code, used by purchase orders (#805), shopping lists (#808), BOMs (#809) and designs (#828). **A record adds its fields and
its rules, never a frame of its own**: extend the shared files when one is missing something.

- **`src/app/record-edit-dialog.tsx`**: `RecordEditDialog` is the frame. The header fields and the footer stay,
  the tables scroll. Its width follows the screen and its height is at most three fifths of that (#846), so it is
  never square on a wide window; no record sets a size of its own. It opens itself when mounted, says how many changes are not saved, asks before they are
  lost (Cancel, ×, Escape), is locked while it saves, and after a refused save leads to the first marked field.
  It has **no `<form>`**, so Enter never saves. `RecordTextField`, `RecordNotesField` and `RecordFixedField` are
  the header's fields. A long text beside fields of one line `startsAsOneLine`, so that they have one height (#867).
- **`src/app/line-edit-table.tsx`**: `LineEditSection` is one table (a bar with the count and what adds a line,
  a heading that stays), `LineEditRow` a line, `LineTextCell`, `LineSelectCell` and `LineNameCell` its cells.
  Enter goes to the same field one row down and from the last row to `data-line-add`; a saved line that is taken
  out stays struck through with **Keep**; the reasons of a refusal stand under the line and mark their fields.
  `LinePartCell` and `LineInfoCell` are the cells that are only shown. What is too much for a cell opens under its line:
  `LineOpenCell` says it in short, `LineEditRow`'s `details` holds it. Never a second dialog on top.
  A field in the bar takes `tableBarFieldClassName`, the height of the buttons beside it. Every cell starts at the top with
  the same space over it, so text, fields and the remove button stand on one line whatever hangs under one of them. **The
  free width of a wide window goes to the texts at both ends of a line** (they are the columns that `grow`), so that
  numbers stay near the part they belong to (#867).
  The columns are those of an `InnerList` (#30): a row gives its `cells` by the id of their column and the section shows
  them as the person set them up. Sorting changes only what is shown, never the order that is saved.
- **`src/app/use-record-edit.ts`**: `useRecordEdit` is the life of the form: it reads the record, opens the form,
  saves it, places what was refused, and puts the form on the record as it is now after a `changed-meanwhile`. A
  record passes its `RecordRules`; it writes no effect and no mutation of its own.
- **`src/app/multi-add-parts-dialog.tsx`**: choosing several parts at once; each record keeps its columns apart.
- **`src/app/record-edit-copy.ts`**: the words that are the same for every record.
- **`src/lib/recordEdit.ts`**: what a line and a problem are, and how what was typed is put on the record as it
  is now after somebody else changed it (`rebaseLines`), and where a refusal belongs on the page (`placeRefusals`,
  `placeInlineRefusal`).
- **`src/server/recordSave.ts`**: the same for the server: the shape of a refused place, gathering all of them,
  `staleFields` for what somebody else changed, and the answer an action gives.

**A new record is the same dialog, empty** (#806), created with its lines in one save. The defaults it starts
with are no unsaved changes, and one that comes later (a chosen supplier's) fills only what nobody typed in.

The record's own part, for orders:

- **`src/lib/purchaseOrderForm.ts`** holds everything typed in one object and answers from it what is changed,
  what a save sends, what is wrong and what the totals are. It has no React, so its tests need no page. **The
  count and what is sent come from one function**, so they cannot disagree.
- **`src/app/purchase-order-dialog.tsx`** lays the fields out; `purchase-order-problems.ts` puts a refusal into words.
- The save takes all changes in one call or none, each beside what was seen, and names every refused place
  (`savePurchaseOrder`, ADR 0015, #804). Another record needs a save of this kind first.

For shopping lists the same files are `shoppingListForm.ts`, `shopping-list-dialog.tsx`, `shopping-list-problems.ts` and
`saveShoppingList` (#808). What the server works out and the browser cannot, such as a line's estimate, is shown only
while the line is as it was saved.

For BOMs they are `bomForm.ts`, `bom-dialog.tsx`, `bom-problems.ts` and `saveBom` (#809). What a line is matched by
(`bom-spec-editor.tsx`) is one field, `spec`, because its category, pinned part and matchers only mean something together.

For designs they are `designForm.ts`, `design-dialog.tsx`, `design-problems.ts` and `saveDesign` (#828); the lines are the
design's parameters.

## The values of a design's parameters

Wherever a design is built or analyzed, its parameters have a field each (#828, ADR 0055): `ParameterValueFields` in a
dialog, `ParameterValueBar` over a table (`src/app/parameter-value-fields.tsx`). Both render nothing for a design without
parameters. What is typed is kept by the page and read by `readTypedValues` (`src/lib/designParameterValues.ts`), which
gives the values to send, or what is wrong with them **before** anything is sent; `src/app/parameter-problems.ts` puts
the server's refusals, with the same codes, into words. A build is named with its values by `describeBuild`.

A parameter linked to an attribute (#829) has values like the attribute's: read and show them with `readParameterNumber`,
`findChoice` and `showParameterNumber`, never as plain numbers. Whatever counts parts without a build's values counts at the
defaults and says so (`usesParameters` in `src/lib/bomForm.ts`).

## Never `autoFocus` inside a dialog

Inputs and textareas inside a `DialogShell` must **not** use React's `autoFocus` prop. Initial focus
is handled by `openDialog()` via `focusFirstDialogField()`, which focuses the first field after
`showModal()`.

Combining `autoFocus` with `showModal()` and `focusFirstDialogField()` produces an **infinite React
commit loop** (`commitMutationEffectsOnFiber` → `commitHostUpdate` repeating forever, with no
"Maximum update depth" error) that hard-freezes the tab. It only triggers when the tab is focused, so
that `requestAnimationFrame` actually fires the deferred `openDialog` — which is why it can pass a
quick look and still ship. Found while building the Designs feature (#61), whose dialogs were the only
ones setting `autoFocus`. If a dialog freezes the browser on open, look for a stray `autoFocus`.
