---
title: API and MCP
---

OSO can be used from outside the browser in two ways:

- the **REST API** under `/api/v1`, for scripts and other programs;
- the **MCP server** at `/api/mcp`, for AI assistants such as Claude, which can then look things up
  and make changes in your workshop on your behalf.

Both work in the same way: they act as **you**, in the **workspaces you choose** — every call in
exactly one of them — with a **personal API token** you create in OSO, or, for the MCP server,
through an app you connect by signing in, such as a claude.ai custom connector ([below](#claudeai-custom-connector)). They offer the same things — every MCP tool has a matching REST endpoint — and
they grow area by area (see [What is available](#what-is-available)).

**If your installation signs you in through its own identity provider**, everything below about
creating tokens and connecting apps in OSO does not apply: the provider issues the access tokens,
OSO has no **Settings → API tokens** or **Connected apps** of its own, and the four tools for them
are not offered. What a token reaches and how a call chooses its workspace are as described here.
The provider's tokens are described in
[Deployment](deployment.md#access-tokens-for-the-rest-api-and-mcp).

In the examples below, `https://oso.example.com` stands for your OSO address — the public HTTPS
address of your instance (see [Deployment](deployment.md#https-with-a-reverse-proxy)), or
`http://localhost:3000` when you run OSO on your own computer.

## 1. Create a token

Open **Settings → API tokens** and select **Create token**. Give it a name that says where it will
be used (for example "Claude Code on my laptop"), pick the **workspaces** it may reach — tick one or
more, or choose **All workspaces** — its **permissions** and when it **expires**. Copy the token's
value when it is shown — it starts with `oso_` and is shown only once.

**All workspaces** means every workspace you are a member of when the token is used: one you create
or join later is reached at once, and one you leave is not. A token that reaches one workspace
needs nothing more; one that reaches several names the workspace of each call (see
[Choosing the workspace](#choosing-the-workspace)).

Some advice:

- **One token per program or computer.** If one leaks, you revoke only that one.
- **Read-only first.** Give an assistant a read-only token until you want it to make changes.
- **Only the workspaces it needs.** A token never does more than you can do yourself, and never
  reaches a workspace you did not give it.
- Treat the token like a password: anyone who has it can act as you in its workspaces.

[Settings & Permissions](settings.md#api-tokens) explains the token's options, what it can do, and
how to revoke it.

## 2. Use the REST API

Send the token in the `Authorization` header of every request, as `Bearer <token>`. Being signed in
to OSO in your browser does not open the API; only the token does.

Check that it works with `GET /api/v1/me`, which tells you who the token acts as, which workspaces
it reaches and its permissions in each:

```bash
curl -H "Authorization: Bearer oso_…" https://oso.example.com/api/v1/me
```

```json
{
  "user": { "id": "…", "name": "Ada", "email": "ada@example.com" },
  "workspace": { "id": "…", "name": "Home lab", "slug": "home-lab" },
  "permissions": ["inventory:read", "parts:read", "…"],
  "allWorkspaces": false,
  "workspaces": [
    { "id": "…", "name": "Home lab", "slug": "home-lab", "permissions": ["inventory:read", "…"] }
  ]
}
```

`workspace` and `permissions` describe the workspace a request acts in when it names none; when the
token reaches several workspaces, `workspace` is `null`.

### Choosing the workspace

Every request acts in **one** workspace. The **`OSO-Workspace`** header names it, by the
workspace's slug (as in its address, `/w/<slug>`) or id:

```bash
curl -H "Authorization: Bearer oso_…" -H "OSO-Workspace: home-lab" \
  https://oso.example.com/api/v1/parts
```

- A token that reaches **one** workspace needs no header — tokens created before workspaces could
  be chosen are such tokens and keep working unchanged. If you send the header anyway, it must name
  that workspace.
- A token that reaches **several** must send it: a request without it is refused with
  `400 workspace-required`, whose message lists the workspaces the token reaches.
- A workspace the token does not reach — not chosen, left, or not existing — is
  `404 workspace-not-found`, all alike.
- One of the token's workspaces that is archived is `409 workspace-archived`, and one that is being
  deleted `409 workspace-deletion-scheduled`. The token stays valid: `/me` and `/workspaces` still
  answer, and an archived workspace can be used again once an administrator of it restores it.
- The endpoints that act for you rather than in a workspace — `/me`, `/workspaces` and your display
  preferences — take no header. `GET /workspaces` lists only the workspaces the token reaches, and
  it can archive or restore only those.

### The API description

The full description of the API — every endpoint, its input and its answer — is an
**OpenAPI 3.1** document at:

```text
https://oso.example.com/api/v1/openapi.json
```

Reading it needs no token. Open it in any OpenAPI viewer, or give it to a code generator to get a
client for your language. It always describes the version of OSO you are running.

### How the API behaves

- **JSON in, JSON out.** `GET` requests take their input from the query string; `POST`, `PUT`,
  `PATCH` and `DELETE` take a JSON body. A single record is addressed by its id in the path, as in
  `GET /api/v1/parts/{id}`.
- **`PATCH` changes only what you send.** Fields you leave out keep their values.
- **Lists come in pages.** A list answers with up to `pageSize` items and a `nextCursor`; pass it
  back as `?cursor=<nextCursor>` to get the next page. There are no more pages when it is `null`.
  Without a `pageSize`, a REST list gives 50 items and an MCP list tool 15, so that a page fits
  what an assistant reads at once; either may ask for up to 100.
- **A build comes a page of lines at a time.** `GET /builds/{buildId}` (`get_build`) answers the
  build's header, each unit's progress and one page of its lines, paged the same way (`pageSize`,
  `cursor`, `nextCursor`, with `lineCount` lines in all). Its `view` is `compact` unless you ask
  for `full`: compact lines carry their allocations and how many designator rows are assembled;
  full lines add their designator assignments, the parts that match them with their stock per
  location, and what a part must be to fit. Ask for a few lines at a time in the full view. A
  unit's designators are in the assembly list (`get_build_assembly_list`) and storage locations in
  `list_locations`. The calls that change a build (create it, set allocations, reassign a
  designator) answer its compact view with the first 15 lines.
- **Over MCP, changing a purchase order answers its summary.** The tools that change an order, its
  items or its additional costs, order it, receive, return, undo, close or cancel answer what
  `list_purchase_orders` gives for it (status, numbers, totals, how many items it has), with what is
  new beside it, such as the id of an added item. So an invoice entered line by line does not repeat
  the lines before each new one. `get_purchase_order` gives the whole order. The REST endpoints
  answer the whole order each time.
- **Numbers are plain decimal strings.** Quantities, prices, amounts, tax and exchange rates are sent
  as strings of digits with an optional decimal part (`"10"`, `"2.5"`); a minus only where a
  negative value is allowed (an adjustment's quantity). `NaN`, `Infinity`, exponent notation
  (`"1e3"`), other bases (`"0x10"`), more than 15 digits before the point, more than 200 characters
  altogether, or a quantity that would be stored as zero are refused with `400`: `invalid-input` where the field's schema already says
  so, otherwise the field's own code (`invalid-quantity`, `invalid-unit-price`, `invalid-tax-rate`,
  `invalid-exchange-rate`, …).
- **An input has a maximum size.** A list in it (of items, counts, values and so on) can have at most
  5,000 entries and a text at most 20,000 characters, unless the field's schema says less; more is
  refused with `400 invalid-input`, whose `issues` names the field. Send the rest in further calls.
- **Fractional quantities need a divisible part.** A part's `divisible` flag (set on `POST` /
  `PATCH /parts`, defaulting from the unit) decides whether it takes fractions; a BOM line's
  `quantityPerDesignator` is a decimal string (`"0.5"`), and a build's allocation entries are a
  whole number of designators × that amount. A fraction for a part that is not divisible answers
  `fractional-quantity-not-allowed`; turning `divisible` off while the part holds a fraction, or
  while an unfinished build takes a fraction of it per designator (whatever the total), answers
  `part-has-fractional-stock`, and while a BOM line pinned to it takes a fraction per designator,
  `part-pinned-by-fractional-bom-line`.
- **A BOM line's quantity can be a formula.** `quantityPerDesignator` is then a text such as
  `"L + 0.02"` over the [design's parameters](designs.md#parameters), and is answered as it was
  written. `parameters` of `POST /designs` sets them, that of `PATCH /designs/{designId}` replaces them all: one is
  recognized by its symbol, or by its `id` when the symbol changes, and one left out is removed. The shortage analysis and
  its shopping list take `parameterValues`, a list of `SYMBOL=value` (`["L=2", "N=3"]`; in an address
  `parameterValues=L=2&parameterValues=N=3`), with the default for each one left out. These codes name what they
  are about in `details`: `formula-symbol-unknown`, `parameter-in-use`, `parameter-not-found`,
  `invalid-parameter-value`, `parameter-value-not-allowed` (with `min` and `max`, or `allowed`), and with the line's
  `lineItemId` and `designators`: `formula-result-negative`, `formula-division-by-zero`, `formula-result-too-large` and
  `fractional-quantity-not-allowed`. A formula that cannot be read is `invalid-quantity-per-designator`.
- **A parameter can choose the part.** With `attributeId` a parameter has the values of that attribute, a `CHOICE`, a `NUMBER` or a
  `QUANTITY`; another type is `parameter-attribute-type`. Its values are written and answered as the attribute's are
  (`C=black`, `R=4.7 kΩ`), and `allowedValues` of a choice lists every option. A matcher of a BOM line has `parameter`, a
  symbol, in place of `rawValue`; in an answer `displayValue` is then the value of the default, and `matchCount` and the
  preview count with it. `parameter-attribute-differs` says that the parameter is linked to another attribute.
- **A build is for one set of values.** `POST /builds` takes `parameterValues` too, and every answer about a build gives them
  back in the same form (an empty list for a design without parameters). Each set of values has an output part of its own, a
  [variant](designs.md#variants); `variants` of `GET /designs/{designId}` lists them with their stock.
  `POST /designs/{designId}/variants` makes one before it is built, so that a line of another design can be pinned to its part,
  and answers the one there is if there is one; a design without parameters is refused with `design-has-no-parameters`. A
  parameter that variants differ in is not removed: `parameter-has-variants`, with `symbol` and `parts`. In a shortage analysis
  `sourcingParameterValues` says which values to build a sub-assembly with. `concurrent-change-try-again` means that the
  parameters changed while the build was being created: read them again.
- **Records link to the app.** A part, purchase order, shopping list, build or location in a result
  (REST and MCP alike) carries a `url`: open it to see the record in the app. It is built from the
  instance's public URL; other record types have no screen to open by address, so they carry none.
- **Errors** have one shape, `{ "error": { "code": …, "message": …, "issues": …, "details": … } }`,
  with the HTTP status telling what kind of problem it is. `issues` lists the refused input fields:
  for `invalid-input` those that do not fit the schema, for `invalid-attribute-value` every
  attribute value the part cannot take, with the attribute's id in `path`
  (`attributeValues.<attribute id>`) and its name and the value in `message`, and for a refused
  `POST /purchase-orders/{orderId}/items/batch` every line that could not be taken, by its place in the
  call (`items.0` is the first), each with its own code. `details` is there
  when you need facts to recover: `exchange-rate-unavailable`, for example, names the `from` and `to` currencies and the
  `date` of the rate to save, and `stock-reserved-by-build` (an issue, a negative adjustment or a
  build start that would take stock a started build holds) gives the `freeQuantity` at the
  location and the `builds` holding the rest. Two codes come from the database's own stock rules
  and mean a write was refused that would have left a quantity below zero
  (`stock-quantity-below-zero`) or a part's reserved quantity above its stock
  (`stock-reserved-above-stock`); four more refuse a stored number that is not a number
  (`value-not-a-number`), a movement of zero (`movement-quantity-zero`), an order or shopping list
  item quantity of zero or less (`quantity-not-positive`) and a negative price, received quantity,
  line value, additional cost or average cost (`amount-below-zero`). The app checks these first, so
  seeing one is worth reporting as a bug. `request-id-reused` (409) is explained under request ids
  below. `concurrent-change-try-again` (409) means the database stopped the request because it
  overlapped another one on the same records; nothing of it was saved, and sending it again is all
  it takes. Requests that change several parts take their locks in one order, so this is rare.

  | Status | Meaning |
  | --- | --- |
  | 400 | The input is not valid (`invalid-input`, with `issues` naming each field) or not acceptable, or the token reaches several workspaces and the request named none (`workspace-required`). |
  | 401 | No valid token: it is missing, mistyped, revoked or expired. |
  | 403 | The token, or your role in the workspace of the request, lacks the permission this needs (`permission-denied`). |
  | 404 | No such record **in the workspace of the request**, or no such workspace for the token (`workspace-not-found`). |
  | 409 | The request is valid, but the record's current state does not allow it, or the workspace of the request is archived (`workspace-archived`) or being deleted (`workspace-deletion-scheduled`). |
  | 413 | The body of the request is over 4 MiB (`body-too-large`); nothing was done. Send the records in several requests. A file may be larger, up to your installation's limit (`file-too-large`). |
  | 502 | DigiKey or TME did not answer a supplier search made for you (`token-request-failed`, `search-request-failed`). |

- **Request ids make a retry safe where a repeat would book twice.** Most calls are safe to send
  again: a repeated transition, assembly or unit receipt is refused by the state it finds, and a
  stock-take sets counts rather than adding them. Three are not: recording a movement
  (`POST /inventory/entries`, `create_inventory_entry`), receiving purchase order items
  (`POST /purchase-orders/{id}/receive`, `receive_purchase_order_items`) and returning them
  (`POST /purchase-orders/{id}/return`, `return_purchase_order_item`), where a repeat looks like
  another movement. All three take an optional `requestId` of your choosing (1 to 100 characters), unique within
  the workspace:
  - The first call with an id books as usual and the id is remembered (for 7 days).
  - The same call sent again with that id books nothing and answers what the first one answered,
    also when the order has since been received in full. Two sent at the same moment book once,
    and both get the same answer.
  - The same id with a different request, or for another of these calls, is refused with
    `request-id-reused` (409). Use a new id for each new movement or delivery.
  - Without a `requestId` every call books, as before.

- **Stable version.** Everything stays under `/api/v1`: new endpoints and new fields are added
  without notice, so a client should ignore fields it does not know. A change that would break
  existing clients would come as `/api/v2`.

## 3. Connect Claude (MCP)

The MCP server is at `https://oso.example.com/api/mcp`. It is a **remote** MCP server using
**Streamable HTTP**, authenticated by the same `Authorization: Bearer <token>` header. It speaks
MCP protocol revision **2026-07-28** and, for clients that have not moved to it yet, the earlier
revisions up to **2025-11-25**, on the same address: your client picks, and there is nothing to set
up. Once connected, ask the assistant something like *"Who am I in OSO?"* — its `whoami` tool tells it the
user, the workspace and the permissions it has.

The assistant acts in the workspaces of the token (or of the [connected
app](#claudeai-custom-connector)), one per call, with the token's permissions limited by your role in
each. When it reaches several, every tool that acts in a workspace takes a `workspace` argument —
the workspace's slug or id — and a call that names none is refused with the list; ask *"Which OSO
workspaces can you reach?"* and it lists them (`whoami`). A token that reaches one workspace needs
no argument. Tools that only
read are marked as such; tools that change or delete data are marked too, so your MCP client can
ask you before it runs them.

### Claude Code

Add the server from a terminal:

```bash
claude mcp add --transport http oso https://oso.example.com/api/mcp \
  --header "Authorization: Bearer oso_…"
```

Add `--scope user` to make it available in every project on this computer, not only the current
one. Run `/mcp` inside Claude Code to check that **oso** is connected.

Claude Code can also **sign in** instead of using a token: add the server without the `--header`
part, run `/mcp`, choose **oso** and authenticate. Your browser opens OSO's approval screen, as for
[the custom connector](#claudeai-custom-connector); it says that the answer goes back to a program on
your own computer — approve only when you started this yourself. Claude Code identifies itself by a
description it publishes on claude.ai, so your OSO instance must be able to reach claude.ai over the
internet; your OSO address itself only needs to be reachable from your computer.

### Claude Desktop

Claude Desktop starts its local MCP servers from a configuration file. Use the small
[`mcp-remote`](https://www.npmjs.com/package/mcp-remote) bridge, which needs
[Node.js](https://nodejs.org/) installed, to connect it to OSO:

1. In Claude Desktop open **Settings → Developer → Edit Config**. This opens
   `claude_desktop_config.json`.
2. Add OSO under `mcpServers`:

   ```json
   {
     "mcpServers": {
       "oso": {
         "command": "npx",
         "args": [
           "-y",
           "mcp-remote",
           "https://oso.example.com/api/mcp",
           "--header",
           "Authorization:${OSO_AUTH}"
         ],
         "env": {
           "OSO_AUTH": "Bearer oso_…"
         }
       }
     }
   }
   ```

   The header is passed through `env` because some systems split arguments at spaces.
3. Save the file and restart Claude Desktop. OSO's tools appear in the tools menu of a new chat.

Claude Desktop's own **Settings → Connectors** adds the same kind of custom connector as claude.ai,
signed in instead of with a token — see the next section.

### claude.ai (custom connector)

claude.ai connects to OSO as a **custom connector**: you sign in to OSO and approve it once, and no
token needs copying (OAuth). A custom connector is called by Claude's servers, not by your computer,
so it works only when your OSO address is **reachable from the internet** over HTTPS, and
`BETTER_AUTH_URL` is that public address (see [Deployment](deployment.md#https-with-a-reverse-proxy)).
An instance that is reachable only from your home network cannot be connected this way; use Claude
Code or Claude Desktop with a token instead.

1. In claude.ai open **Settings → Connectors** and add a **custom connector**.
2. Give it a name (for example "OSO") and, as its URL, enter `https://oso.example.com/api/mcp`.
   Leave the advanced OAuth fields empty: claude.ai identifies itself to OSO by itself, either by
   registering or by the address of a description it publishes.
3. Select **Connect**. A window opens on OSO: sign in if you are not. The screen names the app, the
   address it identifies itself by when it uses a published description, and where you go back
   after answering. Then choose the
   **workspaces** the connector may reach — tick one or more, or choose **All workspaces** — and its
   **access** — **read-only** or **read-write** — and select **Approve**.
4. You are back in claude.ai and the connector is connected. Ask *"Who am I in OSO?"* to check.

The connector acts as **you**, in the workspaces you approved, never with more than your roles
allow. **All workspaces** means every workspace you are a member of when the connector makes a
call: one you create or join later is reached at once, and one you leave is not. The access you
choose applies to every workspace, and is further limited by your role in each: where you can only
read, the connector only reads too.

Every call acts in **one** workspace. When the connector reaches a single workspace it needs
nothing more, as before. When it reaches several, each tool takes a `workspace` argument — the
workspace's slug (as in its address, `/w/<slug>`) or id — and the assistant names the workspace you
mean; ask it *"Which OSO workspaces can you reach?"* and it lists them (`whoami`). A call that
names no workspace is refused with the list, and a workspace outside the connector's choice is
refused as if it did not exist. A call for one of its workspaces that is archived or being deleted is
refused with that reason, and the connector stays connected. `list_workspaces` lists only the workspaces the connector reaches,
with what it may do in each, and it can archive or restore only those.

#### When OSO asks you during a call

A client that can ask you questions in the middle of a tool call (MCP *elicitation*, on protocol
revision 2026-07-28 — Claude Code does; claude.ai did not yet in December 2026) gets three kinds of
question from OSO, and no others:

- **A missing exchange rate**: when an order or a receipt needs a rate OSO does not have for that
  currency and day, you are asked for it, and the call goes on with it. The rate is used for that
  call only, as a manual rate would be; it is not saved as the workspace's rate (to keep one, ask the
  assistant to save it with `save_exchange_rate`).
- **Where received parts go**: when the assistant receives a purchase order line without a storage
  location, you choose one for each such line, with the part's default location (or the
  workspace's) preselected.
- **Confirming what cannot be undone**: before a call that deletes something (a part, a location, a
  purchase order, a token, a workspace member, …) or ends it for good (closing or cancelling a purchase order or a
  build, cancelling an invitation), you are asked to confirm. If you decline, nothing is changed.
  When the assistant deletes **several parts at once** (up to 50, `delete_parts`), you are asked once:
  the question says how many parts will be deleted and lists every one with its manufacturer, catalog
  number and stock, and apart from them those that will stay, with the reason (not found, stock or
  movement history, or used by a purchase order, shopping list, design or build). Your answer holds
  only for the parts you were shown, each is checked again when it is deleted, and when none of them
  can be deleted you are not asked at all.

Declining a question never leaves anything half done. A client that cannot ask works as before: the
call fails with the missing rate or location, and the assistant asks you in the conversation. What
deletes or ends something runs without a question from OSO; for `delete_parts` the assistant is told to
show you the full list and get your yes first.

To change the workspaces or the access, connect it again and approve the new choice. To take its
access away, select **Disconnect** in OSO's **Settings → Connected apps** (or remove the connector
in claude.ai): it loses every workspace at once. In an organization, a connector you add is yours:
members who use it sign in to OSO with their own account.

Claude Desktop's **Settings → Connectors** adds the same kind of connector, the same way.

#### The parts table in the conversation

When Claude lists your parts through the connector (for example *"Show me my resistors in OSO"*),
claude.ai and Claude Desktop can show the answer as an **interactive table** in the conversation
instead of as text: each part's manufacturer, catalog number, description, value, category, default
location, and its stock — **In stock**, **Available** (in stock minus reserved) and **On order**
(on open purchase orders, never counted as available).

- **Filter** the parts shown by text, or to the parts in stock or out of stock, and **sort** by any
  column. Both work on the parts already loaded; ask Claude to search or sort in OSO for a different
  set.
- **Load more** fetches the next page of the same list.
- Select a **catalog number** to open the part in OSO.

The table only shows: it changes nothing in OSO, and it sees exactly what the connector may see.
Claude may ask once whether to show it. Claude Code and other clients that do not show such views
get the same list as text, as before.

#### A design's shortage in the conversation

When Claude checks what is missing to build a design through the connector (for example *"What do I
need to buy to build 5 amplifiers?"*), claude.ai and Claude Desktop can show the answer as an
**interactive view**, as the design's **Shortage analysis** panel shows it in OSO:

- **BOM lines**: per line, **Required**, **Available** (stock on hand, less what other builds hold), **Incoming** (on order
  or from another build, not available yet), **Short now** and **Short after delivery**. It shows the
  short lines first; choose **All lines** to see every line, and sort by any column.
- **To buy**: what to buy so the build can be made once incoming stock arrives — stock already on
  order is not bought again. A part of which only some can be substituted has a row for each such
  quantity. For each part you can:
  - change the **Quantity**;
  - choose a **substitute**: another part that fits the whole quantity of the row. **Stock** shows each
    of these parts' stock (in stock, available, on order), and **Buy this** picks one;
  - **Add** it to the shopping list chosen in **Add to**, which offers the open ones. A part already on that list gets the
    quantity added to its line, as the app's **Create shopping list** dialog does.
- **Added to shopping lists** lists what you added from the view, with a link to open the list in
  OSO.

Adding to a shopping list is the only change the view makes. It needs a connection that may write
shopping lists, and your role must allow it; otherwise the view shows the refusal. The view does not
create lists: when the workspace has none, create one in OSO (or ask Claude to), then select **Reload
lists**. Claude Code and other clients that do not show such views get the same analysis as text, as
before.

#### A build's pick list in the conversation

When Claude gets a build's pick list through the connector (for example *"Give me the pick list for
the amplifier build"*), claude.ai and Claude Desktop can show it as an **interactive checklist** to
work through while assembling:

- **Grouped by part**: each part's catalog number, manufacturer and category, and below it every
  storage location it is taken from, with the quantity to **Pick** there and the **Designators** it
  goes to — per unit when the build makes more than one.
- **Progress**: placed of total for each part and for the whole build. **To place** hides the parts
  already placed; **All parts** shows every part. **Refresh** reloads the build, for example after
  assembling in OSO meanwhile.
- **Ticks**: once the build is **Started** or **In progress**, tick a designator when it is placed.
  A tick **assembles** that designator in OSO, exactly as the build's **Assemble** does: its part is
  taken from that location's stock and its reservation released, and the last one completes the
  build and receives the output part. A tick cannot be taken back, as an assembled designator
  cannot in OSO.
- While the build is still **Allocating**, the view shows what to gather and the designators of the
  lines it is for, with nothing to tick yet: start the build in OSO (or ask Claude to) first.

Assembling is the only change the view makes. It needs a connection that may write builds, and your
role must allow it; otherwise the view shows the refusal. Claude Code and other clients that do not
show such views get the same pick list as text, as before.

#### Receiving a purchase order in the conversation

When Claude opens a purchase order through the connector (for example *"The DigiKey order arrived,
let's receive it"*), claude.ai and Claude Desktop can show it as an **interactive receiving form**,
like the order's **Receive items** dialog in OSO:

- **Open lines**: every line not yet received in full, with **Ordered**, **Received** so far and
  **Open**. **Quantity** starts at what is open, and **Location** at the part's default location,
  or the [workspace default location](inventory.md#workspace-default-location) when the part has
  none. A free-text line (no part) is received without a location, as in OSO. Equipment can have a
  location or **No location**, and has a choice between a record for each piece and one record with the quantity; tell Claude
  the serial numbers and the warranty, or enter them in OSO afterwards.
- **Choose what arrived**: tick the lines that came, or tick the box in the header for all of them.
  Changing a line's quantity or location ticks it. Lines you do not tick are not received.
- **Received date** applies to every line you receive; empty is now. A past date works as in the
  [dialog](purchasing.md#entering-past-purchases), and shows **No longer in stock** on each line.
- **Receive N lines** receives each ticked line on its own: every line shows its own result, so a
  line that is refused (for example a fraction of a part counted in whole units) does not hold back
  the others; correct it and receive it again. More than is open is allowed and marked as an
  [over-delivery](purchasing.md#receiving-items) before you receive.
- After receiving, the view reloads the order: received lines move to **Received now**, and the
  order becomes **Received** once every line is in. **Open in OhmSweetOhm** opens the order in OSO.
- Only an **Ordered** order can be received. A draft shows that it must be marked ordered first;
  a received, closed or cancelled order shows that nothing more can be received.

Receiving is the only change the view makes, and it books exactly what the form showed: the same
stock receipts, costs and exchange rate as receiving in OSO. When the rate for the order's currency
on the receipt day is missing, the line shows the error, or Claude asks you for the rate where it
can ([When OSO asks you during a call](#when-oso-asks-you-during-a-call)). It needs a connection
that may write purchase orders, and your role must allow it; otherwise the view shows the refusal.
Claude Code and other clients that do not show such views get the same order as text, as before.

### Claude plugin

A **plugin** bundles the same connection with **skills**: short instructions that teach Claude
OSO's everyday workflows, so that it does not have to work them out from more than a hundred tool
names. Each OSO instance makes its own plugin, pointing at its own address; there is no public
plugin directory. The plugin holds no password or token: you sign in to OSO when you connect it, as
with the custom connector.

The skills, each used when you ask for something it covers:

- **receive-purchase-order** — receive an ordered purchase order into storage locations;
- **add-part-from-supplier** — add a part from a DigiKey or TME search;
- **plan-and-start-build** — create a build, allocate its parts and start it;
- **buy-design-shortage** — put what a design is short of on a shopping list and an order;
- **check-location-stock** — compare a location's stock with a count and correct it.

The skills only describe how OSO is used, as this guide does; every rule stays in OSO itself. They
have Claude show you what it is about to change and wait for your answer.

Download the plugin from **Settings → Connected apps → Download plugin**. It is a `.zip` holding
one folder, `ohm-sweet-ohm`.

- **claude.ai**: open **Customize → Plugins**, choose **Add → Upload plugin**
  and select the `.zip`. Then open the plugin, find the **oso** connector under **Connectors** and
  connect it: sign in to OSO and approve the workspaces and access, as in
  [the custom connector](#claudeai-custom-connector). The same condition applies: your OSO address
  must be reachable from the internet over HTTPS.
- **Claude Code**: unpack the `.zip`. For one session, start `claude --plugin-dir ./ohm-sweet-ohm`;
  to keep it, move the `ohm-sweet-ohm` folder into `~/.claude/skills/`. The skills appear as
  `/ohm-sweet-ohm:receive-purchase-order` and so on, and `/mcp` shows the **oso** server; sign in
  to OSO from there the first time.

Download the plugin again after an OSO release to get the new skills: its version is the OSO
version it came from.

#### Skills without the plugin

The OSO connector also offers the same skills itself, through MCP's **Skills** extension (in beta),
so a Claude app that loads skills from a connector gets them with no plugin:

- **Claude Code** (version 2.1.331 or later): add the server with
  `claude mcp add --transport http oso <your OSO address>/api/mcp`. `/mcp` lists the skills under
  the **oso** server, and you start one as `/oso:receive-purchase-order` and so on.
- **Chats in Claude** with the custom connector: on the plans and models where Claude loads skills
  from connectors, it uses them as it would the plugin's. It may ask you before it loads one, and a
  new or changed skill can take up to a day to show.

Where skills are not loaded from a connector, use the plugin: it is the supported way, and it works
everywhere a plugin does. Either way the tools are the same, and a client that loads no skills still
gets every tool. You need only one of the two ways.

## What is available

The API and MCP server grow area by area. Each row below lists what is available today, with REST
paths relative to `/api/v1`; the OpenAPI document and the MCP server's tool list are always the
complete, exact reference for the version you run.

| Area | REST endpoints | MCP tools |
| --- | --- | --- |
| Workspace | `GET /me`, `GET /workspace`, `PATCH /workspace` (ordering defaults, the default storage location and the supplier catalogue; only the fields you send change), `POST /workspace/starter-dictionaries`, `GET` / `PATCH /me/display-preferences` (yours, in every workspace); your workspaces: `GET /workspaces` (`includeArchived`), `POST /workspaces`, `POST /workspaces/{id}/archive`, `POST /workspaces/{id}/restore` — changing settings, loading the starter dictionaries, archiving and restoring need you to be an administrator of the workspace, and a workspace you create is reached by a token for **All workspaces**, not by one with chosen workspaces (create a token for it) | `whoami`, `get_workspace`, `update_workspace_settings`, `load_starter_dictionaries`, `get_display_preferences`, `update_display_preferences`, `list_workspaces`, `create_workspace`, `archive_workspace`, `restore_workspace` |
| Members and invitations | `GET /workspace/members` (members, pending invitations and the roles that can be given), `POST /workspace/invitations` (`email`, `roles` by name; with OSO's own accounts the answer holds the single-use link, `url`, shown only then), `DELETE /workspace/invitations/{invitationId}`, `PUT /workspace/members/{userId}/roles` (replaces them), `DELETE /workspace/members/{userId}` — as **Settings → Members**: listing needs a role that can read members, the rest one that can manage them; administrative roles and members who hold one are changed only by an administrator, and the last administrator can be neither removed nor demoted (`last-administrator`) | `list_workspace_members`, `invite_workspace_member`, `cancel_workspace_invitation`, `set_workspace_member_roles`, `remove_workspace_member` |
| Your API tokens and connected apps | MCP only | `list_api_tokens` and `revoke_api_token`, `list_connected_apps` and `disconnect_connected_app` — yours, from every workspace, as **Settings → API tokens** and **Settings → Connected apps** list them. A token's value is never shown, and **no tool creates a token**: you create tokens in the app. Revoking and disconnecting work at once and need a connection that may write; revoking the token, or disconnecting the app, that the assistant itself uses ends its connection |
| Feedback (only with in-app feedback on, [Sending feedback](feedback.md#only-where-it-is-turned-on)) | MCP only | `send_feedback` — what **Send feedback** does in the app: a problem, an idea or a question, sent as you, from the connection's workspace (none, when it reaches several). An assistant has no page or browser to describe, so the report carries none of that context and is marked as sent through MCP. `attachments` adds up to 5 files as base64 (6,000,000 bytes together, counted before base64, within your daily quota) ([Sending feedback](feedback.md#attaching-files)). The answer holds `saved`, the report's `id`, which `get_my_feedback` opens, its `number` (such as `4W8PM`, to name it to people; the tools take the `id`), and its `status` (`new`). `list_my_feedback`, `get_my_feedback`, `comment_on_my_feedback` and `reopen_my_feedback` follow your own reports: the list has the start of each message (up to 120 characters), its number and its status, `get_my_feedback` the whole message and the conversation with the administrator; then your comments, and reopening within 30 days ([Following your feedback](feedback.md#following-your-feedback)) |
| Organizations (manufacturers and suppliers) | `GET /organizations` (`searchQuery`, `roleFilter`), `POST /organizations`, `GET /organizations/{id}`, `PATCH /organizations/{id}` (only the fields you send change), `DELETE /organizations/{id}` | `list_organizations`, `get_organization`, `create_organization`, `update_organization`, `delete_organization` |
| Part categories | `GET /part-categories` (the whole tree), `POST /part-categories`, `POST /part-categories/paths` (a path such as `Passives/Resistors/SMD` at once), `PATCH /part-categories/{categoryId}`, `POST /part-categories/{categoryId}/move`, `DELETE /part-categories/{categoryId}` | `get_part_category_tree`, `create_part_category`, `create_part_category_path`, `update_part_category`, `move_part_category`, `delete_part_category` |
| Attributes | `GET /attributes`, `POST /attributes`, `PATCH /attributes/{attributeId}`, `DELETE /attributes/{attributeId}`, `POST /attributes/{attributeId}/choice-options`, `PATCH /attribute-choice-options/{optionId}`, `DELETE /attribute-choice-options/{optionId}`; on a category: `GET /part-categories/{categoryId}/attributes` (its effective attributes), `PUT /part-categories/{categoryId}/attributes` (save its whole configuration), `PUT` / `DELETE /part-categories/{categoryId}/attributes/{attributeId}` (attach or override / detach), `PUT /part-categories/{categoryId}/value-attribute`; on the workspace: `GET` / `PUT /workspace/attributes`. `allowsSeveralOptions` lets a part have several options of a CHOICE attribute; turning it off while a part has several is refused with `attribute-several-options-in-use`, with the number of such `parts` in `details` | `list_attributes`, `create_attribute`, `update_attribute`, `delete_attribute`, `create_attribute_choice_option`, `update_attribute_choice_option`, `delete_attribute_choice_option`, `get_category_attributes`, `save_category_attribute_configuration`, `attach_category_attribute`, `detach_category_attribute`, `set_category_value_attribute`, `get_workspace_attributes`, `save_workspace_attribute_configuration` |
| Units | `GET /units`, `POST /units`, `PATCH /units/{unitId}`, `DELETE /units/{unitId}` | `list_units`, `create_unit`, `update_unit`, `delete_unit` |
| Parts | `GET /parts` (archived parts only with `archived` `archived` or `all`; `lifecycleStatus` lists one status, or with `__none__` the parts without one), `POST /parts`, `GET /parts/{id}`, `PATCH /parts/{id}` (`isArchived` archives or unarchives; another `unitId` converts nothing, 100 pieces become 100 metres, so for a part that has stock or is [used elsewhere](parts.md#changing-the-unit) it needs `confirmUnitChange` `true` and is refused with `unit-change-not-confirmed` without it, with `stock`, `unit`, `newUnit` and, when it is used elsewhere, `usedIn` in `details`; `minimumStock` sets or, with `null`, clears the minimum stock, refused with `invalid-minimum-stock` when negative or a fraction for a part that is not divisible; `lifecycleStatus` sets the lifecycle status or, with `null`, makes it unknown; `replacedById` records the part that replaces it or, with `null`, removes it, refused with `invalid-replacement-part` for a part that is not in the workspace and with `part-replacement-loop` when the part would replace itself, directly or through others; in `attributeValues`, an attribute that [allows several options](parts.md#several-options-of-a-choice-attribute) takes one label or a list of them, a text is never divided at its commas, and an unknown label refuses the value with `invalid-attribute-value`; answers list its labels in `options` beside the shown `displayValue`), `DELETE /parts/{id}` (refused with `part-in-use` for a part with stock or movement history, or one that a purchase order, shopping list, design or build refers to, a BOM line pinned to it included; archive it instead), `GET /parts/low-stock` (parts whose stock plus on order is below their minimum, with the `gap` to buy; add it with `POST /shopping-lists/{listId}/items/batch`), `GET /parts/{id}/prices` (the part's supplier price list; asks no supplier), `POST /parts/{id}/prices/refresh` (asks DigiKey and TME, each when set up, for the part's prices: at any time, but a supplier not within a minute of its last ask for that part, and only with `parts:write`; `asked` says whether any was asked, `notAskedAgain` names those left out for that minute (`DIGIKEY`, `TME`), whose prices are the stored ones; `digikeyCheckedAt` and `tmeCheckedAt` say when each last was), `PUT /parts/{id}/prices` (one supplier's prices by hand, replacing its entry; empty `breaks` removes it; `invalid-currency`, `invalid-price-break`, `organization-not-found`), `POST /parts/from-supplier` (create a part from a supplier catalog number as the add-part dialog does: it searches the active supplier for the number, with the dialog's search, and takes the result whose supplier number (TME's symbol) or manufacturer's part number is exactly that number, `supplierManufacturer` choosing when several manufacturers have it, `supplier-part-not-found` or `ambiguous-supplier-part` otherwise. For TME, an old symbol that TME has since extended with a suffix (`MBB02070C4701FCT` → `MBB02070C4701FCT00`) is taken only when exactly one result extends it, with a `close-match` warning naming the symbol used; when several do, `supplier-part-not-found` lists them in `details.closeMatches`. TME's search leaves out some discontinued products whose parameters TME still has: when the search does not find the number, OSO asks TME for the parameters of exactly that number and, if there are any, creates the part from them, with a `not-listed` warning. Such a part has the manufacturer TME's parameters name (`manufacturer-name-required` when they name none: send `manufacturerName`), the number you gave, no description and no category unless you send them; send `primaryCategoryId` to have the attributes filled in from what the workspace matched for that category before. Nothing is recorded from it. The part's catalog number is the manufacturer's part number when the supplier gives it, else the supplier's number; `partCatalogNumber` and `manufacturerName` override the part's number and manufacturer; applies the stored category, manufacturer and attribute matchings, and writes the supplier's values and, from DigiKey, the lifecycle status (`null` when DigiKey gives none OSO knows). A value that matches no option of a choice attribute is written as the option remembered for it. A field that lists several values fills several options of an attribute that [allows them](parts.md#several-options-of-a-choice-attribute): when no option is known for the whole text, each value is matched alone, the known ones are written, and each unknown one is an `invalid-value` warning that names it. A supplier attribute without a stored mapping, a value the attribute cannot take, an attribute outside the part's categories and a category that is not mapped are left out and listed in `warnings`, and the part is still created. `primaryCategoryId`, `secondaryCategoryId`, `description` and `attributeValues` override what the supplier gives. When parts of the supplier category are kept in several of your categories and you send no `primaryCategoryId`, nothing is created: `ambiguous-category` lists them in `details.categories`, each with its id, the last used first; send the right one, or `null` for no category. The matching used is recorded as the dialog records it unless `recordMatching` is `false`; `dryRun` returns the part without creating anything, and refuses whatever the creation would refuse, with the same error: `duplicate-part`, `invalid-attribute-value`, `invalid-attribute`, `invalid-unit`, `invalid-category`, `invalid-default-location`, `invalid-minimum-stock`), `POST /parts/batch` (up to 50 parts in one call: each item is `POST /parts`' body, or with `fromSupplier: true` `POST /parts/from-supplier`'s, and is created on its own, so a duplicate or invalid item fails alone; `results` has one entry per item tried with its `index`, `ok`, `partId`, `error` (as the single call gives it, with its `issues` and `details`) and, for a supplier item, its `warnings`; `stopOnError` stops at the first failure; more than 50 items or none are refused as a whole), `DELETE /parts/batch` (up to 50 parts in one call, `{ "ids": [...] }` in the body: each is deleted on its own under the rules of `DELETE /parts/{id}`, so a refused part does not stop the others; `deleted` counts the deleted ones and `results` has one entry per part, in the order sent, with its `index` in the list sent, its `id` (left out for a part that was not found), `ok` and, when refused, the `error` the single call gives, such as `part-in-use` with its `details` or `part-not-found`; an id sent twice is handled once; more than 50 ids or none are refused as a whole) | `list_parts`, `get_part`, `create_part`, `create_part_from_supplier`, `create_parts`, `update_part`, `delete_part`, `delete_parts`, `list_low_stock_parts`, `get_part_prices`, `refresh_part_prices`, `set_part_price` |
| Supplier lookup (DigiKey, TME) | `GET /workspace/supplier-integrations` (whether DigiKey and TME are set up, a yes or no each, and which is active — never a credential), `GET /supplier-parts?query=…` (search the workspace's active supplier, up to 10 results a page; `offset` pages on), `GET /supplier-parts/attributes?catalogNumber=…` (a TME part's attributes; `null` for DigiKey, whose search results already carry them), `POST /supplier-matching-suggestions` (the category, in `categoryCandidates` every category that parts of this supplier category were saved in, the last used first, with how many parts were created with each and when it was last used, `null` for one never used, the manufacturer and attributes the workspace matched this supplier part to before, the attributes marked "ignore", and in `rememberedOptions` the choice options a value was matched to; for a field that lists several values, `valueParts` has the same for each of them, for an attribute that allows several options and has none for the whole text; pass a TME attribute's `furtherValues`, the values after the first five, along with it); `POST /parts` takes the accepted matches as `supplierMatching`, as the add-part dialog records them, a `targetAttributeId` of `"ignore"` marking an attribute ignored and `valueMappings` naming the option picked for a value that matches none (remembered when the part has that option); `GET /supplier-matchings` (the stored matchings, one row per supplier category's workspace category, per supplier attribute's workspace attribute or "ignore" in a workspace category's scope, per supplier value's choice option in every category (kind `value`), and per supplier manufacturer's workspace manufacturer, with how many parts were created with each), `PUT /supplier-matchings` (save a supplier category's matching without creating a part; what it names replaces the other mappings of the same category, attribute, value or manufacturer, but `addCategory: true` adds the workspace category beside those the supplier category already has; `valueMappings` can be sent with empty `attributeMappings`, `targetCategoryId` `null` and any `sourceCategoryKey`, since they hold in every category; `choice-option-not-found` for an option outside the workspace; and `mode: "replace"` also removes the scope's other attribute mappings), `DELETE /supplier-matchings` (delete a supplier category's whole matching, its categories, its attribute mappings or one of them, each only for one workspace category when `scopeCategoryId` names it, the options remembered for a supplier attribute's values or for one `sourceValue`, or a manufacturer's — the dialog's **Forget**) | `get_supplier_integrations`, `search_supplier_parts`, `get_supplier_part_attributes`, `get_supplier_matching_suggestions`; `create_part` (`supplierMatching`); `list_supplier_matchings`, `save_supplier_matching`, `delete_supplier_matchings` |
| Shopping lists | `GET /shopping-lists` (`searchQuery`, `sortBy`; each list has a `status`, `ordered` when it has items and all of them are on purchase orders, else `open`; `status` lists only those of one, and without it every list is returned), `POST /shopping-lists`, `GET /shopping-lists/{listId}` (with its items and their estimated cost from the parts' supplier prices: per line the supplier, unit price, currency and cost in the primary currency, a cheaper supplier when there is one, and the list's `estimatedTotal`, `linesWithoutPrice` and `oldExchangeRates`: the rates more than 7 days old that the estimate had to use, with their day), `PATCH /shopping-lists/{listId}`, `DELETE /shopping-lists/{listId}`, `POST /shopping-lists/{listId}/items` (one part, as a new item), `POST /shopping-lists/{listId}/items/batch` (several parts; a part already on the list is added to its item), `PATCH` / `DELETE /shopping-lists/{listId}/items/{itemId}`, `POST /shopping-lists/{listId}/convert-to-purchase-order` (to a new draft order for a supplier, which gets the supplier's, else the workspace's, currency, tax rate and price entry mode and a generated order number, or to an existing draft order; an item's estimated price goes along, marked `priceEstimated`; needs `purchase-orders:write` as well as `shopping-lists:write`), `GET /parts/{id}/shopping-lists` (the lists a part is on) | `list_shopping_lists`, `get_shopping_list`, `create_shopping_list`, `update_shopping_list`, `delete_shopping_list`, `add_shopping_list_item`, `add_shopping_list_items`, `update_shopping_list_item`, `remove_shopping_list_item`, `convert_shopping_list_to_purchase_order`, `get_part_shopping_lists` |
| Locations | `GET /locations` (the whole tree, with each location's path), `POST /locations`, `POST /locations/generate` (the location generator), `GET /locations/{id}`, `PATCH /locations/{id}` (only the fields you send change; `isArchived` archives), `DELETE /locations/{id}` | `list_locations`, `create_location`, `generate_locations`, `get_location`, `update_location`, `delete_location` |
| Equipment (tools and instruments of the workshop, not parts) | `GET /equipment` (`searchQuery`, `states` — repeat it for several; without it sold, retired and returned ones are left out — `category`, `locationId` with `includeSublocations`, `warrantyEndsBefore`), `POST /equipment`, `GET /equipment/{id}` (with its history), `PATCH /equipment/{id}` (only the fields you send change), `POST /equipment/{id}/state`, `DELETE /equipment/{id}`; its files: `GET` / `POST /equipment/{id}/files`, `PATCH` / `DELETE /equipment/{id}/files/{fileId}`, `GET /equipment/{id}/files/{fileId}/content` — see [Equipment](#equipment) | `list_equipment`, `get_equipment`, `create_equipment`, `update_equipment`, `change_equipment_state`, `delete_equipment`, `list_equipment_files`, `add_equipment_file`, `get_equipment_file`, `update_equipment_file`, `delete_equipment_file` |
| Inventory (stock) | `POST /inventory/entries` (record a receipt, issue, transfer or adjustment; an adjustment takes `adjustmentReason`, `OTHER` when left out; `condition`, `toCondition` and `unitCost` as in [condition of stock](inventory.md#condition-of-stock); `occurredAt` when it happened earlier, for the history only), `GET /inventory/entries?partId=…` (a part's movement history, by the day a movement happened, `occurredAt`, newest first; `createdAt` is when it was entered; `adjustmentReason` lists only the adjustments made for that reason; each movement's `purchaseOrder` (with the `itemId` received) or `build` says where it came from, with the record's `url`, both null for one recorded by hand; `undoesEntryId` names the receipt a movement undid), `GET /inventory/balances?partId=…` (a part's stock per location, each split by condition, and per condition with its average cost), `GET /locations/{id}/stock` (`includeSublocations`), `POST /locations/{id}/stock-take` (post a count of the location: one `STOCK_TAKE` adjustment per difference, all or none; `previewOnly` returns the differences only), `GET /inventory/stock-value` (the stock value report: total, per primary category and per location, net, in the primary currency; `includeParts` lists the parts of each group, a line per condition), `GET /inventory/stock-integrity` (the stock integrity report: each stored quantity that differs from the value recomputed from its source; the workspace's admins only, `workspace-requires-admin` otherwise, and a token needs `workspace:read`) | `create_inventory_entry`, `list_inventory_entries`, `get_part_stock_balances`, `get_location_stock`, `post_stock_take`, `get_stock_value_report`, `get_stock_integrity_report` |
| Designs and BOMs | `GET /designs` (`searchQuery`, `createdAtFilter`, `sortBy`), `POST /designs` (creates the output part too; the catalog number defaults to the next `DESIGN-…` number, as the dialog suggests), `GET /designs/{designId}` (with its parameters, variants and revisions), `PATCH /designs/{designId}` (only the fields you send change), `DELETE /designs/{designId}`, `POST /designs/{designId}/variants` (the output part for `parameterValues`), `POST /designs/{designId}/revisions`, `PATCH /design-revisions/{revisionId}` (notes), `GET` / `POST /design-revisions/{revisionId}/bom-lines`, `PUT` / `DELETE /bom-lines/{lineItemId}` (`PUT` replaces the whole line, as the dialog saves it), `POST /bom-lines/preview-matches` (the parts a line would match, without saving; a formula needs the `revisionId`); shortage: `GET /design-revisions/{revisionId}/shortage?targetQuantity=…` (what is missing and what to buy, as the shortage panel shows it, with the other builds holding each line's parts; add `buildId=…` to analyze for an existing build, whose own holdings stay available to it — needs the builds read permission; `parameterValues=L=2` for each parameter that is not at its default), `POST /design-revisions/{revisionId}/shortage/shopping-list` (add what to buy to a shopping list, optionally with a substitute part or another quantity per item, named by `partId`, and by `itemId`, the item's `id`, when a part has several; needs the designs read permission as well as shopping-lists write) | `list_designs`, `get_design`, `create_design`, `update_design`, `delete_design`, `create_design_variant`, `add_design_revision`, `update_design_revision`, `list_bom_line_items`, `create_bom_line_item`, `update_bom_line_item`, `delete_bom_line_item`, `preview_bom_line_item_matches`, `analyze_shortage`, `add_shortage_to_shopping_list` |
| Builds | `GET /builds` (`searchQuery`, `stateFilter`, `createdAtFilter`, `designIdFilter`, `sortBy`), `POST /builds` (`parameterValues` for a design with parameters; pre-fills each line with a suggested allocation, as the UI does), `GET /builds/create-options` (designs with their parameters and revisions, and locations), `GET /builds/{buildId}` (a page of lines with their allocations, compact or `view=full` with assignments and candidate parts; units, with how many are finished, received and open), `DELETE /builds/{buildId}`, `PUT /builds/{buildId}/allocations` (the whole build's allocation), `PUT /builds/{buildId}/lines/{lineId}/allocations` (one line's; both take only parts that match the line, never an archived one, and refuse others with `part-does-not-match-spec`, leaving the saved allocation as it was), `POST /builds/{buildId}/start`, `POST /builds/{buildId}/assignments/{assignmentId}/assemble` (one designator of one unit), `POST /builds/{buildId}/assemble-unit` (`unitIndex`, from 1), `POST /builds/{buildId}/assignments/{assignmentId}/reassign` (another part or location for a designator), `POST /builds/{buildId}/receive-units` (finished units into stock before the build completes: `unitIndexes`, or every finished one not received; `build-unit-not-finished`, `build-unit-already-received`, `no-units-to-receive`), `POST /builds/{buildId}/close` (complete early: finished units received, the rest released; `build-has-no-finished-units`), `POST /builds/{buildId}/cancel`, `GET /builds/{buildId}/pick-list`, `GET /builds/{buildId}/assembly-list`, `GET /parts/{id}/build-allocations`, `GET /parts/{id}/production-builds` | `list_builds`, `get_build`, `get_build_create_options`, `create_build`, `delete_build`, `set_build_allocations`, `set_build_line_allocations`, `start_build`, `assemble_build_designator`, `assemble_build_unit`, `reassign_build_designator`, `receive_build_units`, `close_build`, `cancel_build`, `get_build_pick_list`, `get_build_assembly_list`, `get_part_build_allocations`, `get_part_production_builds` |
| Purchase orders | `GET /purchase-orders` (`searchQuery`, `status`, `supplierId`, `platform`, `orderedAt`, `receivedAt`, `totalNetValue`, `sortBy`; an order's optional `platform` is the marketplace it was bought through, set on create and update), `POST /purchase-orders` (fields left out get the supplier's, else the workspace's, defaults, as the dialog pre-fills them), `GET /purchase-orders/{orderId}` (with its items, additional costs, parcels and totals), `PATCH /purchase-orders/{orderId}` (`pricesChecked: true` clears the `priceEstimated` mark of every item; `parcels` replaces all the order's [parcels](purchasing.md#tracking-parcels), so send those that stay as well, as you read them: each has a `carrier` and a `trackingNumber`, or the carrier `OTHER` and a `trackingUrl`, which for any other carrier is worked out from the number and ignored when sent; refused with `parcels-not-on-draft`, `order-cancelled`, `missing-tracking-number`, `invalid-tracking-number` for more than 100 characters, or `invalid-tracking-url` for a link that is missing or not `http` or `https`), `DELETE /purchase-orders/{orderId}`, `GET /purchase-orders/drafts` (the orders a part can still be added to), `POST /purchase-orders/{orderId}/items` (one part, [equipment](#equipment) with `isEquipment` or the `equipmentId` of the record to buy more of, or a free-text item), `POST /purchase-orders/{orderId}/items/batch` (several lines at once, e.g. a whole invoice, all or none, each with the fields of a single item; a line with only `partId` and `quantity` is added to the part's item there, any other becomes an item of its own; answers `itemIds` in the order sent), `PATCH` / `DELETE /purchase-orders/{orderId}/items/{itemId}`, `POST /purchase-orders/{orderId}/additional-costs` (`currency` when the amount is not in the order's; `rateDate` for the rate of another day than today, refused with `exchange-rate-not-needed` when the cost is not converted at a rate of its own; after a receipt it raises the average cost of the order's pieces in stock, and its `afterReceipt` says where it went), `PATCH` / `DELETE /purchase-orders/{orderId}/additional-costs/{costId}` (until anything is received; one added after a receipt can be deleted, unless `cost-pieces-used` or `cost-followed-by-receipt`), `POST /purchase-orders/{orderId}/mark-ordered` (`orderedAt` for an order placed earlier, judged in `timeZone`), `POST /purchase-orders/{orderId}/receive` (items into storage locations; more than ordered is listed under `overDeliveries`; `receivedAt` for a delivery that arrived earlier, neither in the future nor before the order's day (`invalid-received-date-in-future`, `invalid-received-date-before-order`); an item's `goneQuantity` for pieces of an old purchase that are no longer there, received without coming into stock (`invalid-gone-quantity` for more than its `quantity`); an equipment item's `equipment`: see [Equipment](#equipment); costed at the rate of the receipt's day in `timeZone`, or at an `exchangeRate` typed for it), `POST /purchase-orders/{orderId}/return` (send received pieces of one item back to the supplier; `replacement` puts them on order again; `equipmentId` says which record of an equipment item goes back), `POST /purchase-orders/{orderId}/items/{itemId}/equipment` (make [equipment](#equipment) records of what was received without one) and `DELETE` on the same address (undo that), `POST /purchase-orders/{orderId}/returns/{returnId}/undo` (undo a return recorded by mistake, listed in the order's `returns` with `undoable`, as long as nothing followed it; refused with `return-pieces-used`, `return-followed-by-receipt`, `return-followed-by-return`, `return-followed-by-cost`, `return-already-undone` or `return-cannot-be-undone`, whose `details` name the part), `POST /purchase-orders/{orderId}/receipts/{receiptId}/undo` (undo a delivery, listed in the order's `receipts`, while its pieces are in stock; refused with `receipt-pieces-used`, `receipt-pieces-moved`, `receipt-followed-by-receipt`, `receipt-followed-by-cost`, `stock-reserved-by-build`, `receipt-already-undone` or `receipt-cannot-be-undone`, whose `details` name the part), `PATCH /purchase-orders/{orderId}/receipts/{receiptId}` ([change the day a delivery arrived](purchasing.md#changing-a-received-date): `receivedAt`, judged in `timeZone`, changes only dates; refused with `invalid-received-date-before-order`, `invalid-received-date-after-entry` for a day after the one it was entered on, or `receipt-already-undone`), `POST /purchase-orders/{orderId}/revert-to-draft`, `POST /purchase-orders/{orderId}/close` (end a partly received order), `POST /purchase-orders/{orderId}/cancel` (end one with nothing received), `GET /parts/{id}/purchase-history`, `GET /parts/{id}/supplier-item` (the part at your active DigiKey or TME integration; needs `purchase-orders:write`), `GET /suppliers` (`searchQuery`), `GET /exchange-rates` (`from`, `to`, `date`; the workspace's manual rate, else the ECB's, with its `source` and `rateDate`), `PUT /exchange-rates` (save the workspace's manual rate). Prices are sent net (`unitPrice`, `lineNetTotal`, a cost's `amount`) or, on an order whose `priceEntryMode` is `gross`, gross (`unitGrossPrice`, `lineGrossTotal`, `grossAmount`), which are stored as sent; never both for one item or cost (`invalid-net-and-gross-amounts`), and gross ones only on a gross order (`invalid-gross-amount-on-net-order`). An item's `unitGrossPrice` in an answer is `null` when it was priced net. An order's currency is fixed once it exists | `list_purchase_orders`, `get_purchase_order`, `create_purchase_order`, `update_purchase_order`, `delete_purchase_order`, `list_draft_purchase_orders`, `add_purchase_order_item`, `add_purchase_order_items`, `update_purchase_order_item`, `remove_purchase_order_item`, `add_purchase_order_cost`, `update_purchase_order_cost`, `delete_purchase_order_cost`, `mark_purchase_order_ordered`, `receive_purchase_order_items`, `return_purchase_order_item`, `undo_purchase_order_return`, `add_received_item_to_equipment`, `undo_add_received_item_to_equipment`, `undo_purchase_order_receipt`, `change_purchase_order_receipt_date`, `revert_purchase_order_to_draft`, `close_purchase_order`, `cancel_purchase_order`, `get_part_purchase_history`, `lookup_supplier_item`, `search_suppliers`, `get_exchange_rate`, `save_exchange_rate` |

The instance administrator also gets the `admin_…` tools (accounts, workspaces and their members, storage, registration and invitations, and feedback while in-app feedback is on), MCP
only; see [Instance administration](admin.md).

### Equipment

Oscilloscopes, meters, soldering irons and the like are kept as equipment, apart from your parts: they never
count as stock. In the app they have [a page of their own](equipment.md).

- **One record for each device.** Small accessories that are all alike, such as probes, can be one record with a
  `quantity`; they then share one state and one place.
- **State**: `WORKING`, `BROKEN`, `IN_REPAIR`, `LENT` (`lentTo` says to whom, `lentUntil` until when), `SOLD`,
  `RETIRED`. Selling or retiring takes the record out of its location and out of the list, but keeps it. `RETURNED`, back to the
  supplier, cannot be set by hand.
- **Place**: a storage location that can hold stock. While equipment is kept there, the location cannot be archived,
  made organizational or deleted (`location-has-equipment`).
- **Warranty**: its last day, `warrantyEndsOn`, or `warrantyMonths` counted from the day of purchase.
- **Purchase**: supplier, day, price for one piece with its currency, and order number. Send the price as `netPrice` or
  `grossPrice`, not both, with a `taxRate` if it is not the supplier's or the workspace's; the answer has both. One entered
  before OSO told them apart is `unmarkedPrice`. Only those who may read purchase
  orders see it; for anyone else `purchase` is `null`.
- **From a purchase order**: add a line with `isEquipment`, or with the `equipmentId` of the record to buy more of. When you
  receive it, its `equipment` says what the pieces become (`records`: `EACH`, a record for each piece; `ONE`, one record with
  the quantity; `EXISTING`, added to a record), their `serialNumbers` and the warranty. The order then names its records under `equipment`.
  Such a record takes its `purchase` from the order, which cannot be changed there (`purchase-from-order`), and is not deleted
  (`equipment-from-order`). Undoing a receipt or a return is refused once the state or quantity of its records
  changed (`receipt-equipment-changed`, `return-equipment-changed`, which name the record in `details`). Undoing a receipt is
  also refused while a record it would delete has files (`equipment-has-files`): delete them first.
- **From an older order**: `POST /purchase-orders/{orderId}/items/{itemId}/equipment` makes records of a free-text item that was
  already received, with the same fields (`records`, `equipmentId`, `serialNumbers`, the warranty). `locationId`, the storage
  location where the new records are kept, is optional, as it is on receiving: without it they have none, until you set it with
  `PATCH /equipment/{id}`. Only a part needs the item's `locationId` when it is received: without it the call is refused with
  `invalid-entry-shape`, whose `issues` name the field, and nothing is saved. All received
  pieces that have no record and were not returned get one (`no-pieces-without-record` when there are none). `DELETE` takes it
  back, unless a record changed since (`added-equipment-changed`), one it would delete has files (`equipment-has-files`) or more
  was received as equipment (`equipment-received-since`).
- Both ways need the right to purchase orders only.
- **History**: every change of state, place and quantity, with its day, who entered it and a note if you gave one. It
  also keeps whom you lent something to after it is back, until the record is deleted.

#### Files of a record

Pictures, the invoice, the warranty card or the manual can be kept with a record, where the installation
[keeps files](deployment.md#files). Where it does not, the record says `files: null`, every call about files is refused with
`files-not-offered`, and the MCP server does not list these tools. For now this is offered through the API and MCP only, not yet on the
Equipment page.

Send a file as the body of the request, as it is, and its name in the address:

```bash
curl -X POST "https://oso.example.com/api/v1/equipment/<id>/files?name=front.jpg" \
  -H "Authorization: Bearer oso_…" \
  --data-binary @front.jpg
```

- **How large**: 25 MB, unless your installation has another limit (`file-too-large` names it). Through MCP a file travels inside the
  call, so there it is at most 6,000,000 bytes (`file-over-mcp-limit`).
- **Pictures** are PNG, JPEG, WebP and GIF. What they say about the place and the camera is removed before they are kept. HEIC is refused
  (`picture-heic-not-supported`): save it as JPEG.
- **A new picture is `PREPARING`** for a moment, and cannot be read until it is `READY` (`picture-in-preparation`). `FAILED` means that it
  could not be read; delete it.
- **Reading**: `GET …/files/{fileId}/content` answers the file itself. For a picture, `version=page` or `version=list` answers a
  smaller one (at most 1600 or 320 pixels, as WebP). Through MCP, `get_equipment_file` shows a picture in the size for a page and
  hands over any other file whole.
- **The main picture** is the first one added, until you choose another with `isMainPicture: true`. The record names it in
  `mainPictureId`.
- **Deleting the record deletes its files.** A record you sell, retire or return keeps them.

Reading needs the permission `equipment:read` and changing `equipment:write`. Members with the role **reader** or **editor** have
the first, those with **editor** the second. A token with **Custom** permissions made before this
version does not have them: create a new one.

## What is not exposed

Everything you can do in the app is meant to be reachable through the API and MCP — reading and
changing, deleting included — **except**:

- **resetting a workspace to a demo preset**, and **scheduling a workspace for deletion**;
- **signing up, signing in and signing out**, and approving an app's connection, which is part of
  signing in;
- **DigiKey and TME credentials**: they can never be read or changed through the API or MCP.
  Whether each supplier is set up can be read (a yes or no), and searching the suppliers' catalogs
  is allowed, and sends them what the app itself sends;
- **creating an API token**: a token can never create a token, so you create them in the app
  (listing and revoking them is available);
- **answering an invitation you received** (accepting or declining it on **Workspaces**, or
  opening an invitation link), which is done in the browser, like signing in;
- **creating or changing roles** themselves (members' roles are available, see the table);
- **creating a workspace in an installation that signs you in through its own identity provider**:
  there a workspace is created only in the browser, with a grant from the provider, and
  `create_workspace` / `POST /workspaces` answer `workspace-grant-required`.

Webhooks are not offered either.

Parts of the app that exist only to help a screen — the data behind a dialog, the options of a
filter, a preview of the next document number — are not offered as tools unless an assistant needs
them to finish a task.

There is no rate limiting and no audit log of what a token did; the token list shows only when each
token was **last used**.

## Troubleshooting

- **401 `unauthorized`** — check that the header reads exactly `Authorization: Bearer oso_…`, and in
  **Settings → API tokens** that the token's status is *Active*.
- **403 `permission-denied`** — the token or your role lacks a permission. `GET /api/v1/me` (or the
  `whoami` tool) lists the permissions the token really has.
- **404 on a record you can see in the app** — the record is in another workspace than the one the
  request acts in: check the `OSO-Workspace` header (or the `workspace` argument).
- **`workspace-required`** — the token or connector reaches several workspaces and the call named
  none: send the `OSO-Workspace` header, or ask the assistant to say which workspace it means.
  **`workspace-not-found`** — the workspace named is not one the token or connector was given (or
  you left it). A token's workspaces cannot be changed: create a new token. A
  connector's change when you connect it again.
- **`workspace-archived`**, **`workspace-deletion-scheduled`** — the workspace is archived, or being
  deleted for good. The token or connector is fine; connecting it again changes nothing. An
  administrator of an archived workspace can restore it on the **Workspaces** page; one being deleted
  cannot be restored.
- **400 `missing-credentials` on a supplier search** — the workspace has no active supplier, or its
  credentials are not set: an owner sets them in **Settings → Integrations** (never through the API).
- **The claude.ai connector does not connect** — claude.ai must reach your OSO address from the
  internet, and `BETTER_AUTH_URL` must be exactly that HTTPS address: OSO tells claude.ai where to
  sign in from it. Open `https://oso.example.com/.well-known/oauth-authorization-server` from outside
  your network; it should show addresses that start with your OSO address. **Settings → Connected
  apps** shows whether the connection was approved and when it was last used.
- **413 or 429 from the MCP server** — one call can be at most 8 MiB, and only a few calls over 4 MiB
  are handled at a time. Such large calls are files, sent with feedback or added to equipment: send smaller
  ones, or try again in a few seconds. The REST API takes larger files for equipment.
- **The MCP client cannot connect** — open `https://oso.example.com/api/v1/openapi.json` from the
  same computer. If that fails, the problem is the address or the network, not the token. The MCP
  server answers only `POST` requests; opening `/api/mcp` in a browser shows a *Method not allowed*
  error, which is normal.
