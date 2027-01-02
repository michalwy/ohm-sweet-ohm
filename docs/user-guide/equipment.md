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

Equipment you order gets its record when you [receive the order](purchasing.md#ordering-equipment). For what stands on an older order, [make the record
from that order](purchasing.md#equipment-you-bought-earlier). Everything else you have already, you add here.

## Add And Edit Equipment

1. Open **Equipment** in the **Inventory** group of the sidebar.
2. Click **Add equipment** and give it a name. Everything else can wait.
3. Click **Add equipment** in the window. The new record opens in the [details panel](index.md#the-details-panel).

**Category** is a word of your own; the field suggests those you have used. It is not a category of parts.
**Manufacturer** suggests your [organizations](organizations.md), and a name that is not there yet is added to them as a
manufacturer. **Location** is one of your [storage locations](inventory.md#build-storage-locations) that can hold stock.

For the **warranty**, enter its last day, or its length in months and the day of purchase, and OSO works the last day
out. Only the last day is kept, so changing the day of purchase later does not move it.

**Link to the manual** is a web address. The manual itself, like pictures and papers, can be added to
the record once it is there: see [Pictures And Files](#pictures-and-files).

Under **Purchase** you can note the supplier, the day, the price for one piece and the order number. Type the price
**net** or **gross** and the tax rate; OSO works out the other one. Both start as the supplier is set up, or else as your
workspace is. You see these fields, and the purchase anywhere on the page, only if you may read purchase orders.

A price you typed before OSO asked for net or gross says **net or gross not recorded**. Click **Edit**, choose which one it is under
**The price is**, and save.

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

**Delete**, in the **⋯** menu, removes the record together with its history and its
[pictures and files](#pictures-and-files); the question before it says how many those are. It is meant for a record made by mistake;
what you sold or scrapped is better kept as **Sold** or **Retired**. Equipment that came on a purchase order is not deleted:
retire it, or [undo the receipt](purchasing.md#undoing-a-receipt) if it was the mistake. A record
[made from an older order](purchasing.md#equipment-you-bought-earlier) goes with **Undo adding** there.

## The Details Panel

Click a row to open it. **Details** holds the record, its warranty and its purchase. **History** lists every change of state,
location and quantity, the newest first, with its day, its note and who entered it. A name you entered under
**Lent to** stays in the history after the equipment is back, until you delete the record.

### Equipment From A Purchase Order

The purchase of such a record shows the order with a link to it, and the price for one piece, net and gross, with its
share of the shipping and other costs of the order; for an order in another currency also in your primary currency. It
follows the order: when a customs invoice comes later and you add it there, the price here includes it. So the purchase is not
edited here. When pieces of one record came on several orders, **Bought on orders** lists them all.

A device that [went back to the supplier](purchasing.md#returning-equipment) is **Returned** and stays for its history. When a replacement came, each
of the two records links to the other.

## Pictures And Files

Keep the pictures of a device, its invoice, its warranty card and its manual with its record: open the record and choose
the **Files** tab. The number on the tab says how many there are. If there is no such tab, your installation
[does not keep files](deployment.md#files).

**To add some**, drop them anywhere on the panel, or click **Add files** and choose them. You can take several at once. Each
shows how far it has come, and you can go on working on the page meanwhile; closing or reloading the page stops what has not
arrived yet. A file can be added only to a record that is there, not in the **Add equipment** window.

One that cannot be added says why:

- It is **too large**. The tab says how large one file may be: 25 MB, unless your installation has another limit.
- It is a **HEIC picture**, as some phones make them. Save it as JPEG and add that.
- It is empty, it is a folder, or the picture is damaged or has more than 50 megapixels.

**Pictures** are PNG, JPEG, WebP and GIF. Where a picture was taken, with what camera and the like is taken out before it is
kept. A new one says for a moment that it is in preparation, and then appears by itself. Click a picture to see it
large, and **Download** there to get it in its full size. Every **other file** is listed with its name, its size and the day it was added, and
is only downloaded, a PDF too.

- **To rename** a picture or a file, click its name.
- **The main picture** is the first one added. To choose another, open the **⋯** menu of a picture and click **Make main picture**.
  To see the main pictures in the list, tick **Picture** in **Configure list**; the column is off until you do.
- **Delete** in the same menu asks first. A deleted file does not come back.

Equipment you sell, retire or return keeps its files. They leave no entry in the history.

If files are **not available right now**, the place where they are kept cannot be reached. Everything else on the page works;
try again later.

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

Members who may only read equipment see the list, the panel with its pictures and files, and the number, and no buttons that
change anything. For
members who may not read it, the page and its entry in the sidebar are not there.

Scripts and Claude can do the same through the [API and MCP](api-and-mcp.md#equipment).
