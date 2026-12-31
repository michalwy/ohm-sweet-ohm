# Supplier integrations

## DigiKey

- The repository keeps a supplier-response shape note at `docs/integrations-digikey-search-sample.json`.
- For source category mapping, prefer the explicit tree path from `Products[].Category.Name` and the
  nested `Products[].Category.ChildCategories[]` (deepest branch), instead of flat or fuzzy category
  keys.

## TME

- Response notes and examples: `docs/integrations-tme.md` and `docs/integrations-tme-*-sample.json`.
- In `/products/search`, product rows are under `data.products.elements[]`, while
  `data.parameters.elements[]` are result-level facets — not reliable as per-product attributes for
  broad queries. A search result therefore takes them only when the search matched exactly one
  product (counter total 1); otherwise it carries only its own row's parameters, often none (#533).
- For per-product attributes, use `GET /products/parameters` with the selected symbol.
- A parameter with one AC and one DC value is two supplier attributes, `… (AC)` and `… (DC)` (#694,
  `splitAcDcRating`, applied where `tme.ts` reads parameters). A supplier attribute's name is its
  matching's key: renaming one loses what the workspace has matched.
- A range (`2.3...5.5V DC`) and memory sizes (`224B SRAM`) are one supplier attribute per value: `… (min)`,
  `… (max)`, `… (split, min)`, `… (SRAM)` (#761, `tmeFieldParts.ts`, forms in `docs/integrations-tme.md`).
  `tme.ts` still returns the undivided field; `supplierLookup.ts` divides it, because the field stays beside
  its parts where the workspace has matched it to a text or choice attribute (the owner, 2026-12-30, #761).
  The lookup keeps it when it is matched in any category, `getSupplierMatchingSuggestions` only when it is
  matched in the part's own, so the dialog asks again with everything the supplier gave when the target
  category changes.
- For full source category paths, derive from cached `GET /products/categories/list` data (`id` +
  `parent_id`) rather than relying on the immediate `product.category.name` alone.

## The API and MCP (#285)

- The add-part dialog's server actions (`supplierActions.ts`, `matching.ts`) and the API/MCP
  (`supplierApi.ts`) both go through `supplierLookup.ts`, and every request to a supplier is built by
  `digikey.ts` / `tme.ts`. **Keep it that way**: the owner approved API-triggered supplier requests
  only with exactly the payloads the UI sends (#285). The API asks for at most the dialog's page
  size (10). `tests/integration/api-supplier-lookup.test.ts` records the outgoing requests and
  compares them with the dialog's path; changing what is sent stays a guardrail.
- **A lookup needs the right to edit** (the owner, 2026-12-25, #707), in the server actions as in the
  API and MCP: `parts:write` for the search and the attributes, `purchase-orders:write` for
  `lookup_supplier_item`.
- Credentials are never in an operation's input or output.
- **`supplierCredentials.ts` is the only way to stored credentials** (#715, ADR 0053). The two columns hold
  either what was entered or `enc:v1:…`; a query that reads them past it would send the encrypted text
  to the supplier. Credentials that cannot be opened count as missing.
- Accepted matches are recorded by `create_part`'s `supplierMatching`; its category and attribute ids
  are checked to be the workspace's own before `learnSupplierMatching` stores them.
- **Stored matchings are managed on their own** (#509, `matchingManagement.ts`):
  `list_supplier_matchings`, `save_supplier_matching` and `delete_supplier_matchings`, and the
  dialog's **Forget**. A supplier attribute can be matched to **"ignore"**
  (`SupplierAttributeIgnoreStat`, scored and scoped like an attribute mapping); the suggestion for an
  attribute is whichever of its mappings and its "ignore" scores highest. An explicit save replaces
  the other mappings of what it names and starts a new mapping at 0 acceptances. None of it sends
  anything to DigiKey or TME. Deleting needs `parts:write`, like every matching tool (the owner,
  2026-12-17, #509).
- **A supplier category can have several workspace categories** (#765; the owner, 2026-12-30): every
  category a part from it was saved in counts, one mistaken pick too, until it is forgotten.
  `categoryCandidates` (`supplierLookup.ts`) lists them, the last used first, and the first is the one
  proposed, however often another was used. A category that was deleted or cannot hold parts is left out;
  one only saved through the API comes last. With two or more the dialog lists them beside its choice, and
  `create_part_from_supplier` without `primaryCategoryId` creates nothing (`ambiguous-category`, after the
  same requests as any call). Nothing is guessed from the part's description or values.
  `save_supplier_matching` replaces them unless `addCategory` is true; `scopeCategoryId` narrows **Forget**
  and `delete_supplier_matchings` to one.
- **A supplier's value can mean a choice option** (#695, `SupplierValueMappingStat`): per supplier,
  supplier attribute and value, and in every category, the option it was matched to, scored like the
  other mappings, so one per workspace attribute is suggested (`rememberedOptions`). It is learned from
  the option picked in the matching dialog for a value that matches none (the owner, 2026-12-25, #695),
  only when the part is saved with that option, and from `create_part`'s and
  `save_supplier_matching`'s `valueMappings`. An option with the value's own text wins over it; an
  unknown value stays empty. It goes with its option. Managed as kind `value`; `all` leaves it, because
  it belongs to no supplier category.
- **A field that lists several values fills several options** (#763) of a choice attribute that allows them:
  the whole text first, then each value alone (`valueParts`), with what is remembered for that value. Only
  `readSupplierChoice` (`supplierChoiceValues.ts`) applies the rule, for the dialog and for
  `create_part_from_supplier`; the order is in `docs/integrations-tme.md`. TME's text keeps the first five
  values, because stored matchings are keyed by it; the others travel as `furtherValues`.
- The search and attribute tools carry the MCP `openWorldHint` (`openWorld: true` in `tools.ts`).
- **`create_part_from_supplier`** (#510, `createPartFromSupplier.ts`) is the dialog's path in one
  call and sends exactly the dialog's requests: one search with the number as typed and the
  dialog's page size, and for TME the parameter lookup the dialog makes after a pick, or after a
  search that did not find the part (#693, below)
  (`api-part-from-supplier.test.ts` compares the search with `search_supplier_parts`'). It picks
  the result with exactly that catalog number and chooses targets as the dialog's
  `applySuggestedTargetAttributes` does. Keep the two in step: a change to how the dialog maps a
  supplier part is a change here too.
- **The part number is the manufacturer's part number** (the owner, 2026-12-17, #534): a search
  result carries the supplier's own `catalogNumber` (TME's symbol) and `manufacturerPartNumber`
  (from TME's `manufacturer_symbols`, DigiKey's manufacturer product number). The dialog and
  `create_part_from_supplier` fill the part's number from `manufacturerPartNumber`, falling back to
  `catalogNumber`; every further request to the supplier (TME's parameter lookup) still names
  `catalogNumber`, so nothing sent changed. `create_part_from_supplier` finds the number asked for
  by either; an old TME symbol is accepted only as a single close match (a result's symbol that
  extends it), with a `close-match` warning. The TME price path matches by either too since #541
  (§ *Prices*).
- **A TME number its search no longer lists** (#693): when the search did not find the part (nothing
  exact, no single close match), `create_part_from_supplier` asks `GET /products/parameters` once for
  exactly the number given and creates the part from the answer, with a `not-listed` warning. The owner
  allowed that one request on 2026-12-25 (#693); it is the dialog's lookup, with the token request every
  lookup makes. It is not sent for a number too short to search for, nor when the search lists that
  symbol by another manufacturer than `supplierManufacturer`. The parameters bring no supplier category:
  the attribute mappings are those learned for the chosen workspace category under any supplier category
  (`anySourceCategory`), and no matching is recorded. TME's `Part status` parameter fills nothing (the
  same decision). The add-part dialog does not do this.
- **TME's `manufacturer_symbols` is a list** (#626), in each `/products/search` row: none, one or
  several numbers. Of several, `manufacturerPartNumber` is the one searched for (letter case
  ignored), else the first (the owner, 2026-12-25, #626); with none it is null and the part takes
  TME's symbol. `selectManufacturerPartNumber` in `tme.ts` is the only place that chooses. The field
  comes from TME's v2 documentation; no live answer with it has been captured yet.
- **`create_parts`** (#511, `createPartsImplementation` in `partsApi.ts`) runs each item through
  `executeOperation` with the `create_part` or `create_part_from_supplier` implementation, so a
  supplier item sends exactly what one `create_part_from_supplier` call sends (one search and at most
  one parameter lookup each, at most 50 of either a call). Its item schema only names `fromSupplier`
  and refers to the two tools, to keep
  the MCP tool list within its budget; each item is still checked against its tool's full input.

## Prices (#421)

- The owner approved price requests on 2026-12-16 (recorded on #421) only under three rules: read
  prices from answers OSO already receives; send an extra request only when one part is opened or
  its prices are refreshed, never in bulk or in the background; and do not ask again while the
  stored check is younger than 24 hours. **For a manual refresh that is one minute since 2026-12-31**
  (the owner, #871: `PRICE_REFRESH_INTERVAL_MS`; the button, REST and MCP alike); opening a part keeps
  the 24 hours. `supplierPrices.ts` holds all three (`savePricesFromLookup`;
  `getPartSupplierPricesOnOpen` and `refreshPartSupplierPrices`; `PartSupplierPriceCheck`, which
  `claimCheck` takes in one step, so two asks at once send one request). Any other price
  request, or a change to what is sent, is a guardrail.
- The extra request is the add-part dialog's DigiKey keyword search for the catalog number (page
  size 10), so DigiKey sees nothing new. Prices are read from
  `Products[].ProductVariations[].StandardPricing[]` (`BreakQuantity`, `UnitPrice`) in
  `SearchLocaleUsed.Currency`.
- **A DigiKey price is saved only for the part's own manufacturer** (the owner, 2026-12-25, #708):
  `getSupplierProductFinder` (`supplierProductMatch.ts`) finds the product by number **and**
  manufacturer (name or stored matching), for prices and the lifecycle status alike.
- TME's `/products/search` answer has no prices. The owner extended the rules to TME on 2026-12-17
  (recorded on #483): on part open or refresh, under the same checks (per supplier), OSO
  sends the dialog's TME search for the catalog number and then `GET /products/data`
  (`country=PL`, `scope[]=prices`, `symbols[]`; no `currency`, so TME's default for the country) —
  `fetchTmeProductPrices` in `tme.ts`. Prices are read from `data.elements[].prices.elements[]`
  (`amount`, `price`) in `prices.currency`.
- **A TME price is net or gross by the token's account** (the owner, 2026-12-31, #875): each product's
  `prices.type` and `prices.tax.rate` say which and at what rate, and `tme.ts` returns net prices. A
  product whose answer does not say it comes back as `null`: nothing is saved and nothing further is
  asked. Never assume a kind or a rate. The shape is in `docs/integrations-tme.md`.
- **Which symbols** (the owner approved the change on 2026-12-17, #541, so parts named by their MPN
  since #534 get TME prices): `askTmeForPrices` first asks `/products/data` alone for the symbol
  the part was last priced by (its TME entry's `supplierSku`); only when TME prices nothing for it,
  the dialog's search for the catalog number follows, then one `/products/data` for the results
  `tmeSymbolsForPart` takes — a result whose symbol is the part's number (any manufacturer, as
  before), or whose `manufacturerPartNumber` is, by the part's manufacturer (same normalized name, or
  a TME manufacturer key the stored manufacturer matching maps to it), or by a single manufacturer
  when none is the part's — the part's manufacturer's first; the first one priced is saved.
  `tests/integration/supplier-prices.test.ts` records these requests. Any other TME request stays a
  guardrail.

## Lifecycle status (#630)

- **Only from answers OSO already receives**: `readDigiKeyLifecycleStatus` reads `ProductStatus` of the
  keyword search, and every place that calls `savePricesFromLookup` for DigiKey calls
  `fillLifecycleStatusFromDigiKey` beside it. No request is made for the status; a new one is a guardrail.
- **Only an empty status is written**, and one that is set stays when DigiKey changes it later (the
  owner, 2026-12-25, #630). "Discontinued at Digi-Key" is about DigiKey's own offer, so it is unknown
  (the same decision); so is any text not in the list. TME's status is not read, for the same reason.
- An existing part is matched as for prices (`getSupplierProductFinder`). It writes a part, so it needs `parts:write`, which a SKU lookup
  does not.
- No live answer with `ProductStatus` has been captured yet: the shape (`{ Id, Status }`) and the texts
  come from other public clients of version 4.
