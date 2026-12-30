---
name: add-part-from-supplier
description: Add a part to OhmSweetOhm (OSO) from a DigiKey or TME search. Use when the user wants to add, create or import a part by its catalog number or a description, or asks to look a part up at their supplier.
---

# Add a part from a supplier search

OSO can search the workspace's active supplier (DigiKey or TME) with the workspace's own
credentials, as the add-part dialog does, and create the part from the result. A part is unique in
the workspace by its manufacturer and catalog number.

1. Call `whoami` to see the workspaces you can act in and your permissions in each. When there are
   several, agree with the user which one, and pass its slug as `workspace` in every call. Searching
   the supplier and creating a part both need write access to parts.
2. Check that the part is not in OSO already: search `list_parts` for the catalog number.
3. Search the supplier with `search_supplier_parts` (a catalog number, a manufacturer or
   keywords). Show the user the results and let them pick one when more than one fits. If the
   answer is `missing-credentials`, the workspace has no active supplier or its credentials are
   not set: a workspace owner sets them in **Settings → Integrations**. Credentials can never be
   read or set through this connection.
4. Read the picked part's attributes. For TME, `get_supplier_part_attributes` returns them; for
   DigiKey, the search result already carries them.
5. Ask OSO how earlier parts from this supplier were mapped onto the workspace with
   `get_supplier_matching_suggestions`: the category, the manufacturer and, per supplier
   attribute, the workspace attribute. Use `get_part_category_tree`, `list_organizations`,
   `list_units` and `get_category_attributes` to fill in what the suggestions leave open, and ask
   the user where the choice is not obvious. When `categoryCandidates` has more than one category,
   show them to the user and ask which one this part belongs in, then call it again with that
   category as `targetCategoryId`, because each category has its own attribute mappings.
6. Show the user the part you are about to create (manufacturer, catalog number, description,
   unit, category, attribute values, and a default location if they want one) and, once
   confirmed, call `create_part`. Pass the matches the user accepted as `supplierMatching`, with
   the keys the suggestions returned, so that the next part from this supplier is suggested the
   same way.
7. Report the new part. If `create_part` answers `duplicate-part`, the part already exists: show
   it instead.
