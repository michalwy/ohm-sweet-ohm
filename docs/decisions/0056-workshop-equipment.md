# ADR 0056 — Workshop Equipment

**Status:** Accepted
**Date:** 2027-01-01

Built by #893 (records, API and MCP) and #894 (the page); equipment lines on purchase orders #895. The owner's decisions of
2027-01-01 are recorded in those issues.

## Context

A workshop also has tools: oscilloscopes, meters, soldering irons, and their probes and tips. The owner wants to know
what there is, where it lies, who has it, until when the warranty runs and what it cost. Until now OSO knew parts only,
and a tool could appear no further than as an "Other item" on a purchase order, which leaves nothing behind once received.

## Decision

**Equipment is its own record, not a kind of part.** A part is a catalog number of which any number of equal pieces is
stocked, valued at an average cost and used up in builds. A tool is one thing with a serial number, a state and a
history, it is not used up, and its value is no stock value. As a part it would need an exception in every rule on
stock, costs, BOM matching, low stock and the integrity report. So nothing of equipment enters any of those, and none of
them reads it. The price: a tool is not found in the parts list, and a category of equipment is free text, not a part category.

**One record for each device; small alike accessories are one record with a quantity** (the owner). The quantity is a
whole number of at least 1. All pieces share the one state and place: to lend two probes out of five, they need a record
of their own. A lost piece is a lower quantity with a note of why.

**State.** `WORKING`, `BROKEN`, `IN_REPAIR`, `LENT` (to whom, and optionally until when), `SOLD`, `RETIRED`, `RETURNED`
(to the supplier). The last three are *gone*: the record stays for its history, holds no location, and is left out of the list
unless asked for. A mistaken sale or retirement can be taken back. `RETURNED` is never set by hand: it comes from a return
on a purchase order (#895), and only undoing that return takes it back. Lent equipment keeps its location, the place it comes back to.

**History.** Each change of state, location or quantity writes an entry with its time, its author, a note where one was
given and, for a state, the day it happened. Changes of other fields write none. Entries are never edited, and go only
with the record. Whom something was lent to stays there after it is back.

**The purchase** is typed by hand: supplier, day, price for one piece with its currency, order number. A price is kept as
typed, without saying whether it is net or gross. Since it says what was bought where and for how much, it is given only to those who may read
purchase orders; to anyone else it is null.

**Warranty** is its last day, null when unknown. Months can be sent instead and are counted from the day of purchase or
delivery; only the day they give is kept, so a later change of the purchase date does not move it.

**The warranty reminder** (#894) is a count in the menu and a filter of the list, both from one condition
(`warrantySoonClause`): the warranty ends from today to the sixtieth day, both included, and the equipment is not gone.
Today is the day where the person is, which only the browser knows, so the browser asks for the count and no page waits for it.

**Organizations and locations.** Manufacturer and supplier are organizations of the workspace. One that equipment names
cannot be deleted (`referenced-by-equipment`). Equipment is kept only in a location that could hold stock; a location
with equipment cannot be archived, made organizational or deleted (`location-has-equipment`), and one that only its history
names cannot be deleted (`location-in-use`), as with stock movements.

The foreign keys to both are `SET NULL`, although the app refuses such a delete. With `RESTRICT`, the release before this
one, which still runs while the new one starts and is the way back, could no longer delete or reset a workspace with equipment, because it
does not know the table. The refusals therefore lock the organization's or the location's row before they count, and
whatever names one in equipment holds that row until it commits.

**Permissions** are `equipment:read` and `equipment:write`, given to the built-in roles by what they already may do: reading to *reader*
and *editor*, writing to *editor*. The migration adds them to the roles that exist.

## Not included

- No files or pictures: a link to the manual only (the owner; #897).
- No reminder outside the app when a warranty ends (the owner).
- No count of use (telemetry): the issue adds none.
