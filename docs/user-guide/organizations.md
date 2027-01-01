---
title: Organizations
---

Use **Organizations** to manage the manufacturers, suppliers, and other external entities you work with. Each organization can hold one or more roles:

- **Manufacturer** — an organization that makes parts. Referenced when creating or editing a part.
- **Supplier** — an organization you order from. Required when creating a purchase order or converting a shopping list to an order.

One organization can have both roles at the same time.

## Creating An Organization

1. Open **Organizations** from the sidebar.
2. Click **Add organization**.
3. Enter a name and check at least one role.
4. Save.

A supplier can also be created while you order from it, from the **Supplier** field of a new order. See
[Creating An Order](purchasing.md#creating-an-order).

**Defaults for orders.** Currency, price entry mode and tax rate are for new purchase orders from this
supplier. Leave one empty and the workspace's own is used; the form names it, for example *Workspace
default (Gross)*. See [supplier and workspace defaults](purchasing.md). The **Default platform** is the
marketplace you buy from this supplier through, such as Allegro; the workspace has none of its own.

## Editing An Organization

Use the pencil icon on any row to open the edit dialog. You can rename the organization or add/remove roles.

## Deleting An Organization

Open the **⋯** menu on any row and choose **Delete**. An organization cannot be deleted if it is still referenced by parts (as a manufacturer), by purchase orders (as a supplier) or by workshop equipment (as either). Remove those references first.

> **Note:** Organizations with the **Manufacturer** role are also created automatically when you type a new manufacturer name in the part form. You can then open the organization in the Organizations screen to assign the Supplier role if the same company also sells parts to you.

## From An Assistant Or Script

Organizations can also be listed, read, created, changed and deleted through the API and the MCP
server, with the same rules as this screen. See [API & MCP](api-and-mcp.md#what-is-available).
