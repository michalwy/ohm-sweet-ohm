---
title: OSO User Guide
---

Welcome to OhmSweetOhm (OSO).

This guide explains how to use the current version of the app in everyday work. It focuses on what you can do today, in plain language, without describing internal implementation details.

## Before You Start

OSO is currently designed for desktop browsers and the UI is in English.  
All data is workspace-scoped, so each workspace is its own isolated workshop context.

## Run OSO On Your Computer (Local Use)

If you want to run OSO for your own use, the simplest path is Docker Compose.

### What You Need

- Docker Desktop (or Docker Engine + Docker Compose)
- Internet connection for the first image/build pull
- The repository includes a ready-to-use default `.env` file

### Steps

1. Open a terminal in the repository folder.
2. Run:

```bash
docker compose up
```

3. Wait until startup finishes.
4. Open `http://localhost:3000` in your browser.
5. Create your own account on the sign-up screen. (Further accounts need `OSO_AUTH_ALLOW_SIGN_UP=1`; see the deployment guide.)
6. Sign in with the account you created.

To stop the app, press `Ctrl+C` in the terminal where it is running.

## Run OSO On A Server (Self-Hosting)

To run OSO on an always-on server such as a Raspberry Pi, using a prebuilt image and your
own PostgreSQL database, see the [Deployment guide](deployment.md).

## Quick Start Checklist

If you are setting up a new workspace, this sequence usually works best:

1. Create or open workspace.
2. Define units.
3. Create attributes.
4. Build part categories and attach attributes.
5. Add locations.
6. Add organizations (at least one Manufacturer, one Supplier if you plan to create purchase orders).
7. Add parts.
8. Record stock movements.
9. Configure integrations if needed.
10. Use shopping lists to collect parts to buy.
11. Create purchase orders and receive deliveries to update inventory automatically.
12. Run builds of a design revision to allocate, reserve, and consume parts and produce the output part.

## Working With Lists

- **Row buttons.** The small icon buttons at the end of a list row (edit, add to purchase order,
  add to shopping list, and so on) show their name in a tooltip when you rest the mouse on
  them for a moment, or when you reach them with the keyboard.
- **The ⋯ menu.** Operations you need less often, such as **Archive** and **Delete**, are in the **⋯**
  menu (**More actions**) at the end of the row. On the keyboard, **Enter** or the down arrow opens
  it, the arrows move through it, **Enter** chooses and **Escape** closes it. The button is grey when
  nothing in it can be done with that row.
- **Links to related records.** Where a list shows a related part, purchase order or shopping list,
  hovering the row reveals a small link icon next to its name. Rest the mouse on the icon to see a
  short preview without leaving the page — manufacturer, catalog number and description for a part;
  supplier, status and number of items for a purchase order; name, description and number of items
  for a shopping list. Click the icon to open that record.
- **The details panel.** Click a row in **Parts**, **Storage Locations**, **Equipment**, **Designs**, **Builds**,
  **Shopping Lists** or **Purchase Orders** and what is in it opens in a panel under the list. A click means
  the same on every one of them; see [The Details Panel](#the-details-panel).
- **Filters and buttons.** The filters a list starts with stand in one row with its buttons; more filters
  take more rows. Where a list shows its number of records, it stands above the buttons with **Clear filters**.
- **Several at once.** A list's **Status** filter (**State** for builds, **Lifecycle** for parts) opens a list to tick.
  Tick one or several, and the list shows the records with any of them; **All** unticks them.
- **A list remembers its filters.** When you open it again, the filters you used last are set, for you, in this
  workspace and in this browser. The search is not kept. A filter in use has a coloured frame and is always
  shown, even if you took it off the bar in **Configure filters**. **Clear filters** is remembered too. A link that
  names a filter or a record shows just that and changes nothing you had; a remembered supplier, category or other
  record that has been deleted is left out.
- **What you changed is in every list you open next**: an order made from a shopping list is in the
  purchase orders at once. A change made elsewhere, by Claude, over the API or by another person, shows
  when you open the list, or after a moment away when you come back to the window; a list you are looking at
  does not change by itself.

### The Details Panel

The panel lies under the list and takes the whole width of the page, so that both the list and the record
have room for their columns.

- **Open a record** with a click on its row, or with **Enter** or **Space** on the row you reached with the
  keyboard.
- **Go through the list with the arrow keys.** While the panel is open, **↑**, **↓**, **Home** and **End** in
  the list also show the record they move to. While it is closed they only move.
- **Its first line** names the record and its state, and for an order its gross value. On the right are the
  buttons used most, the one that matters most now last and in colour; the rest is in the **⋯** menu, with **Archive** and **Delete**.
- **Tabs** divide what is in a part, a shopping list, a purchase order, a design, a build, a storage location or equipment; a number beside a name says how many
  entries the tab has. Your browser remembers for each list the tab you chose last, so the next record opens
  on the same one. With the keyboard, **←**, **→**, **Home** and **End** go from tab to tab. A tab you have no
  permission for is not there.
- **Arrange the lists in it as you arrange the main ones.** Click a heading to sort by it: once up, twice down,
  the third time back to the list's own order. Drag a heading to move the column and its right edge to change the
  width; a double click on that edge gives the first width back. The small table icon at the right end of the headings chooses which
  columns are shown. Your browser remembers all of it for each list and workspace, so the next part, order or
  design opens the same way. What has no value is always last. The lists in the windows where you edit, receive or count
  something can be arranged too. There the rows stay where they are while you type, a new one is added at the end, and the order you
  choose is only for you: it does not change the record. What such a window needs filled in cannot be hidden.
- **Change its height** by dragging its upper edge. The list always keeps a few rows and the panel its
  first lines. Your browser remembers the height for each list; in a lower window the panel is lower, and
  gets its height back with the window.
- **Fill the list's place** with the arrows button at the top right of the panel; the same button, now **Show
  the list again**, brings the list back where you left it.
- **Close it** with **×** or **Escape**. An open dialog, a menu or a field you are typing in takes **Escape**
  first.
- **The address of the page names the open record**, so a reload or a copied link opens it again.

## When OSO Is Updated While You Work

A page you have open goes on working after an update; you do not need to reload it.

- **Come back after five minutes or more** and the page loads itself again, so that you get the new
  version. It does not when you have typed something, have a dialog open, or a save is on its way. Filters
  stay as they were.
- **"OhmSweetOhm was updated"** appears when a page is too old for what you asked. Copy what you have
  typed, then press **Reload page**.
- **A list that gets no answer** tries again for about half a minute before it says that it could not be
  loaded, which is longer than an update usually takes.
- **"No answer from OhmSweetOhm"** after a save means that it is not certain whether it was saved. Look
  whether your change is there before you try again: OSO never repeats a save by itself.

## Moving Between Pages

The sidebar on the left groups the pages of a workspace:

- **Inventory** — Parts, Storage Locations, Equipment, Low Stock, Stock Value. A number beside Equipment
  says how many [warranties end soon](equipment.md#warranties-that-end-soon)
- **Production** — Designs, Builds
- **Purchases** — Shopping Lists, Purchase Orders, Organizations
- **Dictionaries** — Part categories, Attributes, Units

**Settings**, below the groups, opens the settings, with the list of all of them beside the page: the
workspace's own and your personal ones (see [Settings & Permissions](settings.md)).

At the bottom of the sidebar:

- three icons: **Send feedback**, **My feedback** and **User guide** (rest the mouse on one to see its
  name). While in-app feedback is off, **Report an issue on GitHub** stands in place of the first two;
  see [Feedback](feedback.md);
- the row with your email, which opens a menu with the theme, **Switch workspace** and **Sign out**.

To give the page more room, press the double arrow at the top of the sidebar, beside the app's name
(**Collapse sidebar**). Only the icons stay; rest the mouse on one to see its name. The same button, now
pointing right under the logo, opens the sidebar again. Your browser remembers which you chose.

Click a page in the sidebar and it opens at once: the sidebar stays, the new page's heading appears, and grey placeholders show where its content will be until it has been read.

## Feedback And Support

If you run your own installation and something does not work, or you have an idea, open an issue on
GitHub with one of the [issue forms](https://github.com/michalwy/ohm-sweet-ohm/issues/new/choose).
Include your OSO version and how it is installed, and never paste secrets or private data.

To report a security vulnerability, do not open an issue. Follow the
[security policy](../../SECURITY.md) and report it privately.

## Guide Sections

- [Workspaces](workspaces.md) — sign in, create, archive, restore, delete workspaces
- [Organizations](organizations.md) — manage manufacturers and suppliers
- [Parts](parts.md) — create and manage parts, categories, attributes, and units
- [Designs](designs.md) — designs, revisions, and bills of materials
- [Builds](builds.md) — production runs that allocate, reserve, and consume stock
- [Inventory](inventory.md) — storage locations and stock movements
- [Equipment](equipment.md) — tools and instruments: where they are, who has them, their warranty
- [Purchasing](purchasing.md) — shopping lists and purchase orders
- [Integrations](integrations.md) — DigiKey, TME, and currency settings
- [Settings & Permissions](settings.md) — workspace settings, access control and personal API tokens
- [API and MCP](api-and-mcp.md) — use OSO from scripts and connect Claude to it
- [Deployment](deployment.md) — self-host OSO on your own server with a prebuilt image
- [Instance administration](admin.md) — accounts, workspaces and their members, storage, registration and feedback for the whole instance (administrator only)
- [Sending feedback](feedback.md) — tell the people who build OSO about a problem, an idea or a question
