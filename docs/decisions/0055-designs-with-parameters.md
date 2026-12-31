# ADR 0055 — Designs with Parameters

**Status:** Accepted
**Date:** 2026-12-31

Built by #826 (parameters, formulas, the shortage analysis), #827 (builds and variants) #828 (the screens) and
#829 (a parameter that chooses the part). The owner's decisions of 2026-12-31 are recorded in those
issues. A statement marked **(reading)** is this ADR's own and the owner can change it.

## Context

A cable is made in many lengths from one recipe: the plugs stay, the wire grows. With a fixed quantity on
every BOM line each length needed a design of its own, copied and kept in step by hand.

## Decision

### Parameters belong to the design

A design has any number of parameters, the same for all its revisions: a name, a short symbol, an optional
unit (shown, never converted), a default, and optionally the values allowed, as a range or as a list
(`DesignParameter`). They are numbers, or the values of an attribute (below). Either end of a range may be open **(reading)**.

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
(`parameter-value-not-allowed`). An analysis for a build that exists takes that build's values. A design used inside
another is worked out for the variant its part belongs to.

### Variants (#827)

- **Each set of values has its own output part**, a *variant*, with its own stock, average cost, minimum and
  history. One part for all was turned down: a 0.3 m cord does not serve where 2 m are needed.
- **One build has one set of values**, fixed when it is created; its line quantities are worked out then and
  frozen, as a build freezes its BOM already (ADR 0021). A line is matched for the quantity its build froze.
- **The design's own part is the variant of the default values.** A design that gets parameters keeps its
  part with everything on it.
- **Another design uses one named variant**: its BOM line is pinned to the variant's part. Parameters are not
  passed through.

**Stored** as `DesignVariant` (design, output part) with a `DesignVariantValue` per parameter, and a nullable
`Build.variantId`. **A build that names no variant is one of the design's own part**, so nothing stored had to change:
every build before this, and every build of a design without parameters. Which part a build makes is answered in one
place, `src/server/builds/buildOutput.ts`, for the planned and in production quantities, receiving, cost, the
stock integrity report and the shortage analysis alike.

A build looks its variant up, and creates it with its part when there is none
(`src/server/designs/designVariants.ts`). `DesignVariant.valuesKey`, a digest of the values, is unique in a design, so
equal values are one variant however they were typed. Both, and any change of the parameters, hold the design's row, and the
build reads the parameters again under that lock.

Readings, which the owner can change:

- The own part becomes a variant when the design gets its first parameters, with the defaults of that moment. It keeps them,
  as every variant does, when a default changes, and builds with the new default then make another part.
- A parameter added later gives every variant its default. One is not removed while two variants differ in it
  (`parameter-has-variants`): they would become one variant with two parts.
- The variant's catalog number is the own part's with every value behind it, and stays as it is when parameters change. If it
  is taken, ` (2)` follows.
- The values a variant has are used as they are, also when the parameter no longer allows them.
- Asking for a variant that exists answers that one.
- A design whose BOM takes another variant of the same design is reported as a cycle.

### A parameter that chooses the part (#829)

The colour of a cord decides which cable it takes. The owner decided that a parameter may do that, as a second stage. The link
goes through an **attribute** of the workspace **(reading)**: parts are matched by attributes already (ADR 0020), so a
parameter that has an attribute's values can stand where a matcher has a fixed one.

- `DesignParameter.attributeId` links a parameter to a choice, a number or a quantity. Text and yes/no attributes are left out
  **(reading)**: nobody asked for them.
- Values are typed and shown as the attribute's are. A quantity is stored in its base unit, a number without a unit counts
  in it, and that is what a formula gets. A choice is stored as its option (`defaultChoiceOptionId`,
  `DesignVariantValue.choiceOptionId`), so a new label shows everywhere. A formula does not know the symbol of a choice.
- `BomMatcher.parameterId` makes a matcher compare with a parameter linked to its own attribute, with every operator the
  attribute's type has. The matcher's own columns hold the default's value, and are kept so when a default changes. They serve
  what is asked of a line without any values (the match count, the preview, both of which say so), and the release
  before this one. **Whatever matches a line for a build or an analysis calls `withParameterValues`**
  (`src/server/designs/parameterMatchers.ts`).
- A build takes the values of its variant, so the parts it is offered do not change with a default. Nothing more is frozen: a
  matcher that is edited applies to a build as it did before.
- A pinned line goes by no matcher, so by no parameter either.

Readings, which the owner can change:

- A choice takes every option of its attribute; a shorter list cannot be given. Its unit is none, and a quantity's is always the
  attribute's base unit.
- A number that becomes a choice, or a choice of another attribute, is the old parameter removed and a new one with its
  symbol, under the rules for both. A number can be linked, linked elsewhere or unlinked while no matcher compares with it.
- A variant's part gets the values of the linked attributes when it is made, and the parts there are when a parameter is linked
  later, but only where the part has no value of its own. After that they are the part's, and yours to change. With two
  parameters of one attribute the first gives the value.
- An attribute that is linked cannot be deleted or change its type or base unit; an option that is a default or that a variant
  has cannot be deleted. The attribute is not added to a category: where the parts list shows it follows the category's
  configuration as ever.
- A variant's catalog number keeps the label an option had when the variant was made.

## Consequences

- A revision is still added with an empty BOM, so nothing copies a line. Whatever copies lines one day has to
  copy the formula with them.
- A formula that gives a wrong result for some values is found only when somebody uses those values.
- The previous release shows and edits the number beside a formula. While both run during an update, a
  number typed there leaves the formula in place. It does not know `Build.variantId` either: a build of a variant that it
  starts, receives or cancels in those minutes is counted on the design's own part. A variant needs a parameter, which only this
  release can create, so no build that was there before is concerned.
- That release matches a line that compares with a parameter by the default's value, and shows 0 as the default of a choice.
  When it saves such a line, the line has the fixed value from then on.
