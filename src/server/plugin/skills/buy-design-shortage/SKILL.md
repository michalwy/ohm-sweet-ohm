---
name: buy-design-shortage
description: Find and buy what a design is short of in OhmSweetOhm (OSO). Use when the user asks what is missing to build a design, wants to order parts for a project or board, or wants a shopping list or purchase order for a design's shortage.
---

# Buy what a design is short of

OSO's shortage analysis tells what is missing to build a design revision a number of times, and
which purchasable parts to acquire. The parts go on a shopping list, and from there onto a
purchase order for a supplier.

1. Call `whoami` to see the workspaces you can act in and your permissions in each. When there are
   several, agree with the user which one, and pass its slug as `workspace` in every call. The
   analysis needs read access to designs; adding to a shopping list needs write access to shopping
   lists, and making an order write access to purchase orders.
2. Find the design with `list_designs` and its revisions with `get_design`. Use the revision the
   user names, else ask which one; agree on the target quantity (how many units). When the design has
   `parameters`, agree on their values too and pass them as `parameterValues` in steps 3 and 4.
3. Call `analyze_shortage`. Show the user the short lines (required, available on hand, incoming,
   missing now and missing after delivery) and the list of parts to acquire. Available means only
   what is physically on hand; stock on order, and what other builds will produce, is incoming. The parts to acquire
   are what is still missing after delivery, so stock already on order is not bought again. They include what a sub-assembly's build, still
   being allocated, is itself missing. Do not work the numbers out yourself: the analysis already pools
   every part that matches a line and explodes sub-assemblies into their own designs.
4. Choose a shopping list: an existing one (`list_shopping_lists`) or a new one
   (`create_shopping_list`). Call `add_shortage_to_shopping_list`. Where a line could be filled
   by more than one matching part, or the user wants another quantity, pass that choice per item;
   otherwise each item is added at its shortage quantity. A part can have several items, each with
   its own substitutes: name the one you mean by its `id` (`itemId`). A part already on the list gets the
   quantity added.
5. If the user wants to order now, put the items on a purchase order with
   `convert_shopping_list_to_purchase_order`: either a new draft order for a supplier
   (`search_suppliers` finds it; it must be an organization with the Supplier role) or an existing
   draft order (`list_draft_purchase_orders`). Items already on an order are refused.
6. Report what was added where. The order stays a draft: prices, the supplier's catalog numbers
   (`lookup_supplier_item`) and marking it ordered (`mark_purchase_order_ordered`) are the user's
   next steps, done only when they ask.
