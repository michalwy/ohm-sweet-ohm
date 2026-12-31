# ADR 0055 — Designs with Parameters

**Status:** Accepted
**Date:** 2026-12-31

Built by #826 (parameters, formulas, the shortage analysis) and #827 (builds and variants); the screens are
#828, a parameter that chooses the part is #829. The owner's decisions of 2026-12-31 are recorded in those
issues. A statement marked **(reading)** is this ADR's own and the owner can change it.

## Context

A cable is made in many lengths from one recipe: the plugs stay, the wire grows. With a fixed quantity on
every BOM line each length needed a design of its own, copied and kept in step by hand.

## Decision

### Parameters belong to the design

A design has any number of parameters, the same for all its revisions: a name, a short symbol, an optional
unit (shown, never converted), a default, and optionally the values allowed, as a range or as a list
(`DesignParameter`). They are numbers. Either end of a range may be open **(reading)**.

A symbol is a letter followed by letters, digits or `_`, at most 20 in all; upper and lower case differ
**(reading)**.

### A BOM line's quantity per designator is a number or a formula

| Allowed | |
| --- | --- |
| numbers | with a decimal point; no comma, no exponent |
| parameters | by symbol |
| `+` `-` `*` `/` | the usual precedence, from left to right; a minus may stand before a value **(reading)** |
| `( )` | |
| `ceil( )` | rounds up to a whole number |

There are no conditions: a part that only some variants have is written so that it comes to **0, which leaves the line
out**. Refused, naming the line: a result below zero (`formula-result-negative`), a division by zero
(`formula-division-by-zero`), and a fraction of a pinned part that is not divisible
(`fractional-quantity-not-allowed`). An unpinned line with a fraction matches divisible parts only, as ADR
0036 says.

`src/lib/quantityFormula.ts` reads a formula into a tree with a parser of its own and works it out in
whole-number fractions, so `ceil(0.3 / 0.1)` is 3 and `1 / 3 * 3` is 1. It is rounded once, at the end, to
what a quantity column stores. No formula is ever run as code, and one is at most 200 characters.

A formula is checked when it is saved: it can be read, and the design has every parameter in it
(`formula-symbol-unknown`). So a parameter cannot be removed, and its symbol cannot change, while a formula of any
revision uses it (`parameter-in-use`). Both take a lock on the design's row, before that of the revision,
its lines or a part, so neither can miss the other. Whether a result makes sense depends on the values, so
that is refused when it is worked out.

### How it is stored

`BomLineItem.quantityFormula` holds the formula as it was written; without one the line is what it always was. Beside a
formula `quantityPerDesignator` holds the result for the default values, or 1 when that is no
amount to build with, and is kept so when a default changes. It serves the questions asked of a line without any values
(how many parts match it, whether its part may stop being divisible), and the release before this one, which reads
only that column. **Whatever works out a need for a build or an analysis calls `getLineQuantity`.**

Over the API one field carries both: `quantityPerDesignator` is a number or a formula, in and out. Values are
written `SYMBOL=value` in a list (`["L=2"]`), which a query string carries as well as a body.

### The shortage analysis takes values

One left out is the default; one outside the range or the list is refused by name
(`parameter-value-not-allowed`). A design used inside another is worked out at its defaults, until #827 lets a
line name a variant.

### Variants (#827)

What follows is decided and not built yet. Until then a build of a revision with a formula is refused
(`formula-build-not-supported`), because its result would go into the stock of one part whatever its length.

- **Each set of values has its own output part**, a *variant*, with its own stock, average cost, minimum and
  history. One part for all was turned down: a 0.3 m cord does not serve where 2 m are needed.
- **One build has one set of values**, fixed when it is created; its line quantities are worked out then and
  frozen, as a build freezes its BOM already (ADR 0021).
- **The design's own part is the variant of the default values.** A design that gets parameters keeps its
  part with everything on it.
- **Another design uses one named variant**: its BOM line is pinned to the variant's part. Parameters are not
  passed through.
- A build that names no variant is one of the design's own part, so nothing stored has to change.

## Consequences

- A revision is still added with an empty BOM, so nothing copies a line. Whatever copies lines one day has to
  copy the formula with them.
- A formula that gives a wrong result for some values is found only when somebody uses those values.
- The previous release shows and edits the number beside a formula. While both run during an update, a
  number typed there leaves the formula in place.
