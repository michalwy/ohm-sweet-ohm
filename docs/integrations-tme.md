# TME Integration Notes

This document describes how OSO currently integrates with the TME API for parts import suggestions and supplier matching.

## Endpoint Summary

- Token: `POST /auth/token`
- Search suggestions: `GET /products/search`
- Product-specific attributes: `GET /products/parameters`
- Prices for the part price list (#483): `GET /products/data`
- Category metadata: `GET /products/categories/list` and `GET /products/categories/tree`

Base URL: `https://api.tme.eu`

## Authentication

TME auth uses OAuth2 client credentials with HTTP Basic Auth:

- Basic username: TME API token
- Basic password: TME application secret
- Body: `grant_type=client_credentials`

The app stores these workspace credentials in `WorkspaceTmeIntegration`.

## Search Behavior

`/products/search` is used for live supplier suggestions in the Add part dialog.

Request shape currently used by the app:

- `country=PL`
- `phrase=<query>`
- `limit=<page size>`
- `page=<1-based page>`
- `scope[]=products`
- `scope[]=parameters`
- `scope[]=counters`

Pagination mapping:

- Incoming UI offset is converted to TME page using `page = floor(offset / limit) + 1`.
- Next-page cursor/offset uses `data.counters.total` (with fallbacks to `data.total`, `total`, `data.count`, `count`).

## Important Payload Shapes

Observed shapes from live API calls, except where noted:

- Product rows come from `data.products.elements[]`.
- A product's manufacturer's part numbers are in its `manufacturer_symbols`, a list of strings that
  may be empty or hold several (`ERA6AEB5361V`, `ERA-6AEB5361V`); `symbol` is TME's own number. The
  part's default catalog number is the listed one that was searched for, else the first, else
  `symbol` (#626). The field is taken from TME's v2 API documentation: the trimmed samples below do
  not show it, and no live answer with it has been captured yet.
- Search-level parameter facets come from `data.parameters.elements[]`.
- Broad phrases (for example `NE`) return mixed products and mixed parameter facets.

Because search-level `parameters` are faceted for the whole result set, they are not reliable for per-product matching when the query is broad.

## Per-Product Attribute Extraction

When the user chooses a specific TME suggestion, OSO performs an additional call:

- `GET /products/parameters?country=PL&symbols[]=<selected symbol>`

The response contains per-symbol parameters under:

- `data.elements[].parameters.elements[]`

This is the preferred source for supplier-to-attribute matching in the dialog.

### An AC and a DC rating in one parameter (#694)

A parameter with exactly one AC and one DC value, in either order and whether TME sends them as one
value or two (`Operating voltage` = `63V AC, 100V DC`), becomes two supplier attributes,
`Operating voltage (AC)` and `Operating voltage (DC)` (`splitAcDcRating` in
`src/server/integrations/acDcRatings.ts`), each with its own stored matching (the owner, 2026-12-25,
#694). A single value (`50V DC`) keeps the parameter's name and matching; any other list of values stays
one text joined with commas. It changes only how the answer is read, not what is sent. Which of the two
forms TME uses has not been seen.

### A range or memory sizes in one parameter (#761)

A parameter whose whole value has one of these forms becomes one supplier attribute per value
(`divideTmeField` in `src/server/integrations/tmeFieldParts.ts`; the owner, 2026-12-30, #761):

| TME parameter | Supplier attributes |
| --- | --- |
| `Supply voltage` = `2.3...5.5V DC` | `Supply voltage (min)` = `2.3V DC`, `Supply voltage (max)` = `5.5V DC` |
| `Operating temperature` = `-40...85°C` | `… (min)` = `-40°C`, `… (max)` = `85°C` |
| `Voltage supply range` = `± 2.25...20V DC, 4.5...40V DC` | `… (split, min)` = `2.25V DC`, `… (split, max)` = `20V DC` (one rail), `… (min)` = `4.5V DC`, `… (max)` = `40V DC` |
| `Operating voltage` = `90...264V AC, 120...370V DC` | `… (AC, min)`, `… (AC, max)`, `… (DC, min)`, `… (DC, max)` |
| `Memory` = `128B EEPROM, 224B SRAM, 3500B FLASH` | `Memory (EEPROM)` = `128B`, `Memory (SRAM)` = `224B`, `Memory (FLASH)` = `3500B` |
| `Memory` = `64kB FLASH` | `Memory (FLASH)` = `64kB` |

- A range needs a unit, written once at the end (it belongs to both values) or on both, and a first value
  that is not above the second. `±` is a split supply only with a voltage; with another unit it is a
  tolerance and stays as it is.
- A memory size is a number of bytes or bits followed by a kind that ends in `RAM` or `ROM`, or `FLASH`.
- Every other text stays one attribute: two ordinary ranges in one parameter, `24...240V AC/DC`,
  `1...10`, the same kind of memory twice. Nothing is guessed.
- **A matching saved for the undivided field keeps working until it is deleted**: in the supplier and
  workspace category it was saved for, the undivided field is offered before its parts. That is for a text
  or choice attribute, which can hold the text; a matching to a quantity attribute is for the field's
  single values (`5V DC`) and does not bring the range back. An "ignore" of the undivided field is not
  carried over to the parts.
- The texts are as users reported them; only `4.5...16V DC` has been seen in a live answer. What is sent
  to TME does not change.

### Several values for one choice attribute (#763)

A parameter can list values that do not exclude each other: `Interface` = `8bit BUS, I2C, SPI`. TME sends
them as separate `values[]`; OSO joins the first five with a comma and a space, which is the text stored
matchings know. The others come beside it as `furtherValues`, so none is lost.

When the parameter is matched to a choice attribute that lets a part have several options, the text is read
in this order (`readSupplierChoice` in `src/server/integrations/supplierChoiceValues.ts`):

1. the option with the whole text, else the option remembered for it;
2. else each value on its own, divided at a comma followed by a space (`1,5 mm` stays whole), by the same
   rule: the option with its text, else the one remembered for it. A value given twice counts once.

A value with no option is never guessed: the others are filled in and it is named, in the dialog beside its
empty choice and over the API as an `invalid-value` warning (the owner, 2026-12-30, #763). Any other
attribute takes the text as one value, as before. A field that is divided under names of its own (#694, #761)
is not divided again. The rule belongs to the attribute, so DigiKey's values are read the same way. What is
sent to the supplier does not change.

### A number the search does not list (#693)

The same request is sent once more often through the API and MCP (#693): when
`create_part_from_supplier` searched for a number and the search did not find it, it asks for the
parameters of exactly that number. TME keeps them for some discontinued products that its search no
longer lists (reported for `UEP1C470MED1TD`, `R76PI31205050J`, `MC5-470N`, `MKS2-1U/50` and
`CCK-47P/100V`; no live answer has been captured). The manufacturer is then the `Manufacturer`
parameter; `Part status` is not used.

### Fallback

- If the per-product call returns no usable data or fails, the UI falls back to attributes already present in the selected search suggestion.

## Prices (#483)

When a part is opened or its prices are refreshed (on opening at most once a day per part, on a
refresh at most once a minute, #871; only for members with `parts:write`), OSO searches TME for the
part's catalog number as the dialog does, and for the TME symbols of the products that are the part, by `symbol` or by `manufacturer_symbols`, asks:

- `GET /products/data?country=PL&scope[]=prices&symbols[]=<symbol>`

No `currency` is sent, so TME answers in its default currency for the country. Prices are read
from `data.elements[].prices.elements[]` (`amount` = from quantity, `price` = unit price) and
`data.elements[].prices.currency` (falling back to `data.currency`). The request takes up to 50
symbols.

**A price is net or gross, by the TME account the token belongs to** (#875), and each product's
`prices` says which. The example in TME's own API reference is a gross one:

```json
{
  "elements": [{ "amount": 1, "price": 0.647, "special": false }],
  "tax": { "type": "VAT", "rate": 23 },
  "currency": "PLN",
  "type": "GROSS"
}
```

- `type` is `NET` or `GROSS`. A net price is saved as it is, a gross one as
  `price / (1 + tax.rate / 100)`, rounded to the 4 decimals a price is kept with.
- `tax.rate` is a percentage. The reference declares it as text and shows a number; both are read.
- Without a known `type`, or gross without a usable `tax.rate`, nothing is saved for the product: the
  earlier price stays, the part counts as asked, and the case is logged and reported as an error.
  Neither is ever assumed.
- No other answer OSO receives says anything about the account or the kind of its prices.
- What TME answered is not stored, so a price saved before #875 cannot be told to be gross or net. It
  is replaced the next time TME is asked for the part.

The shape is from TME's API v2 reference (its OpenAPI file, `developers.tme.eu/openapi.json`, read on
2026-12-31 from a copy another open source project keeps). No live answer has been captured yet.

## Category Path Enrichment and Cache

`/products/search` includes only immediate category info per product (`category.id`, `category.name`).

To derive full source category paths, the app caches `GET /products/categories/list` by workspace and country and reconstructs paths using `parent_id` relationships.

Cache table:

- `WorkspaceTmeCategoryCache`

Cache key and freshness:

- Key: `(workspaceId, country)`
- TTL: 10 days
- If stale, refresh from TME; if refresh fails, continue using existing cache when available.

## Sample Payload Files

The repository includes trimmed, real-world examples captured from live calls:

- `docs/integrations-tme-search-ne555p-sample.json`
- `docs/integrations-tme-search-ne-sample.json`
- `docs/integrations-tme-parameters-ne555p-sample.json`
- `docs/integrations-tme-categories-list-sample.json`
- `docs/integrations-tme-categories-tree-sample.json`

The existing DigiKey reference remains in:

- `docs/integrations-digikey-search-sample.json`
