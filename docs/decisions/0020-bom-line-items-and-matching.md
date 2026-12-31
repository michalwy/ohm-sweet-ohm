# ADR 0020 — BOM Line Items with Attribute-Based Part Matching

**Status:** Accepted  
**Date:** 2026-06-29

> **Extended by [ADR 0055](0055-designs-with-parameters.md)** (#829): a matcher can compare with a parameter of the design
> (`BomMatcher.parameterId`) in place of a fixed value. Its own columns then hold the value of the parameter's default.

## Context

A Design revision (ADR 0019, issue #61) had no contents. Issue #62 gives each revision a
**bill of materials (BOM)**: the list of components needed to build the design. The BOM
must support substitution of passive components (resistors, capacitors) without creating
placeholder parts, while still allowing specific components (ICs) to be pinned to one exact
part. Quantities should be derived from reference designators rather than entered by hand.

The challenge is that the existing data model represents a part's identity through several
different concepts: workspace **attributes** (resistance, package, …) stored on
`PartAttributeValue`, plus first-class Part fields (`primaryCategoryId`, `catalogNumber`,
`manufacturerId`). The issue text framed everything — category, catalog number, resistance
— uniformly as "attribute matchers", but only some of these are actually attributes.

## Decision

A BOM line item is a **spec**, not a pointer to a part. It is modeled with two tables plus
one operator enum.

### Schema

```prisma
enum BomMatcherOperator { EQ NEQ LT LTE GT GTE }

model BomLineItem {
  id           String  @id @default(cuid())
  workspaceId  String
  revisionId   String
  categoryId   String?   // optional scope; drives the attribute picker and narrows matching
  pinnedPartId String?   // optional exact-part pin
  designators  String    // raw range string as entered, e.g. "R1, R3, R5-R10"
  quantity     Int       // derived count of expanded designators, cached at write time
  sortOrder    Int     @default(0)
  notes        String?
  matchers     BomMatcher[]
}

model BomMatcher {
  id                String             @id @default(cuid())
  workspaceId       String
  lineItemId        String
  attributeId       String
  operator          BomMatcherOperator
  // normalized value, mirroring PartAttributeValue:
  textValue         String?
  numberValue       Decimal?
  quantityBaseValue Decimal?
  booleanValue      Boolean?
  choiceOptionId    String?
  displayValue      String?
  @@unique([lineItemId, attributeId])
}
```

### Structure: category and pinned part are NOT matchers

Rather than encode category, catalog number, and manufacturer as pseudo-attribute
matchers, the line item carries:

- An optional structured `categoryId` that both narrows matching (to the category and its
  descendants, via the closure table) and drives which attributes the authoring UI offers
  — mirroring the part-form pattern.
- An optional `pinnedPartId`. When set, the line item resolves to exactly that part and
  matchers are **ignored**. This is the "pin to one specific part" path.

`BomMatcher` rows therefore only ever reference real workspace `Attribute`s.

### Matcher values and operators

A matcher value is stored normalized exactly like `PartAttributeValue`, parsed through the
shared `parseAttributeValue()` so a matcher value and a part value are directly comparable
(quantities normalized to base units, choices stored by option id, etc.). Operators are
constrained by attribute type:

- `NUMBER`, `QUANTITY` → `=, ≠, <, ≤, >, ≥`
- `TEXT`, `CHOICE`, `BOOLEAN` → `=, ≠`

This constraint (`MATCHER_OPERATORS_BY_TYPE`) is enforced both server-side at write time
and in the authoring UI.

### Designator grammar

`parseDesignatorRange()` (`src/lib/designators.ts`, pure and unit-tested) splits the raw
string on commas. Each token is a single designator (`R1`) or a same-prefix inclusive
range (`R5-R10`). Ranges expand to individual designators; the full set is de-duplicated
and **duplicates/overlaps are rejected**. Mixed prefixes across tokens (`R1, C2`) are
allowed. `quantity` is the count of unique expanded designators.

### Matching evaluation

`evaluateMatcher()` (`src/server/designs/bomMatcherEvaluation.ts`, pure) compares a part's
value against a matcher as `partValue <operator> matcherValue`. A part with **no value**
for the attribute satisfies only `≠`. When a choice attribute lets a part have several options
([0011](0011-category-attributes.md), #762), a matcher still names one: `=` means that the part has the
option, also among others, and `≠` that it does not (the owner, 2026-12-30). `findMatchingParts()` (`matching.ts`) returns a
pinned part directly, or every part in the (optionally category-narrowed) candidate set
that satisfies **all** matchers.

### Editing (amended 2026-12-31, #809, the owner's decision of 2026-12-30)

A revision's notes and lines are edited together in one large dialog and saved in one operation, `saveBom`
(`src/server/designs/bomSave.ts`), or not at all. REST and MCP keep the single calls, whose rules it uses.

- As for an order (ADR 0015, *An order saved as a whole*), a change goes with what the person saw, and a field that
  somebody else changed meanwhile is refused.
- **What a line is matched by is one value**: a category from one person and matchers from another would match
  parts that neither chose.
- A line keeps its id, which builds refer to; its matchers are replaced only when the spec was changed.
- Designators are still unique within one line only. The same designator in two lines is not refused.
- Locks: the revision, its lines, then the pinned parts. The single calls take them in the same order.

### Authorization

The BOM is part of a design, so it reuses the existing `designs:read` / `designs:write`
permissions. No new permission key was introduced. The authoring dialog reads categories
and the attribute dictionary through a `designs:read`-authorized helper, so designers do
not also need `part-categories:read` / `attributes:read`.

## Consequences

- Passive components are specified by their electrical/mechanical attributes and resolved
  against live inventory; no placeholder parts are needed.
- Exact components use the simple `pinnedPartId` path instead of synthesizing
  catalog-number/manufacturer matchers.
- Match counts/previews are computed on demand by re-running `findMatchingParts`; at
  workshop scale this is evaluated in application code rather than pushed into SQL. If BOMs
  or inventories grow large, matcher evaluation can be moved into the query layer later.
  *Update 2026-12-16 (#380):* it was — thousands of parts made opening a build take seconds.
  `findMatchingPartsForSpecs()` resolves many specs in a fixed number of queries and narrows
  the candidates in SQL by the matchers the database can evaluate exactly (number and quantity
  comparisons as float8, the IEEE double `evaluateMatcher` uses; text through the stored
  values that normalize to the matcher's text; choice and boolean equality). `evaluateMatcher()`
  still decides every candidate, so the results are unchanged.
- Build flow and allocation of concrete parts to individual designators (and split
  allocation across multiple matching parts) are explicitly out of scope and tracked
  separately (refs #9).
