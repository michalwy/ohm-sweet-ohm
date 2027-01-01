---
title: Equipment
---

Use **Equipment** for the tools and instruments of your workshop: oscilloscopes, meters, power supplies,
soldering irons and what belongs to them. It tells you what you have, where it lies, who has it now, until
when its warranty runs and what you paid for it.

Equipment is not a [part](parts.md). It never counts as stock, and no design, build or report uses it.

## What Gets a Record

- **Each device has its own record**, with its own serial number, place and warranty. Two equal meters are two records.
- **Small accessories that are all alike**, such as ten probes, can be one record with a **Quantity**. They then
  share one place and one state: when you lend the record, all of them are lent.

## Add And Edit Equipment

1. Open **Equipment** in the **Inventory** group of the sidebar.
2. Click **Add equipment** and give it a name. Everything else can wait.
3. Click **Add equipment** in the window. The new record opens in the [details panel](index.md#the-details-panel).

**Category** is a word of your own; the field suggests those you have used. It is not a category of parts.
**Manufacturer** suggests your [organizations](organizations.md), and a name that is not there yet is added to them as a
manufacturer. **Location** is one of your [storage locations](inventory.md#build-storage-locations) that can hold stock.

For the **warranty**, enter its last day, or its length in months and the day of purchase, and OSO works the last day
out. Only the last day is kept, so changing the day of purchase later does not move it.

**Link to the manual** is a web address. Files and pictures cannot be stored.

Under **Purchase** you can note the supplier, the day, the price for one piece and the order number. You see these
fields, and the purchase anywhere on the page, only if you may read purchase orders.

To change a record, click **Edit** in its row or its panel. When you change the location or the quantity, you can
add a note, which is kept in the history.

## The State of Equipment

| State | What it means |
|---|---|
| **Working** | In use or ready for it. |
| **Broken** | It does not work. |
| **In repair** | It is being repaired. |
| **Lent** | Somebody else has it. It keeps its location, the place it comes back to. |
| **Sold**, **Retired** | You no longer have it. The record stays for its history, without a location. |
| **Returned** | It went back to the supplier. You cannot choose this state yourself. |

In the details panel:

- **Lend** asks to whom and, if you like, until when.
- **Take back** is there while something is lent. It comes back as **Working**, unless you choose another state,
  for example **Broken**.
- **Change state** is for everything else. Each of the three takes the day it happened, today unless you
  change it, and a note.

Sold, retired and returned equipment is left out of the list. To see it, tick these states in the **State** filter.
If you sold or retired something by mistake, **Change state** brings it back; then give it its location again.

**Delete**, in the **⋯** menu, removes the record together with its history. It is meant for a record made by mistake;
what you sold or scrapped is better kept as **Sold** or **Retired**.

## The Details Panel

Click a row to open it. **Details** holds the record, its warranty and its purchase. **History** lists every change of state,
location and quantity, the newest first, with its day, its note and who entered it. A name you entered under
**Lent to** stays in the history after the equipment is back, until you delete the record.

## Warranties That End Soon

The number beside **Equipment** in the sidebar says how many records have a warranty that ends within 60 days, today
and the sixtieth day included. With none, there is no number. Nothing is sent by mail.

To see which they are, choose **Ends within 60 days** in the **Warranty** filter. The number and the filter leave out a
warranty that has already ended, and equipment that is sold, retired or returned. In the list and in the panel a
warranty close to its end is marked **Ends soon**, and one that is over **Ended**.

The number counts records: ten probes in one record count once.

## Find Equipment

The search looks in the name, manufacturer, model, serial number, category and notes. Filters narrow the list by **State**,
**Location** (with everything below it) and **Warranty**; **Configure filters** adds one for **Category**. The list
[remembers them](index.md#working-with-lists). Click a heading to sort by it, and choose further columns, such as
**Lent to** or the price, in **Configure list**.

To see what lies in one place, open the location in **Storage Locations**: its **Equipment** tab lists it, see
[See What a Location Holds](inventory.md#see-what-a-location-holds). A location where equipment is kept cannot be archived or
deleted; move the equipment first.

## Who Can Do What

Members who may only read equipment see the list, the panel and the number, and no buttons that change anything. For
members who may not read it, the page and its entry in the sidebar are not there.

Scripts and Claude can do the same through the [API and MCP](api-and-mcp.md#equipment).
