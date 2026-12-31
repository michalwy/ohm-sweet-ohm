import type { Prisma } from "@/generated/prisma/client";
import { toAttributeColumns, type ParameterValues } from "@/server/designs/designParameters";
import type { AttributeValueType } from "@/server/parts/attributeValues";

/**
 * The matchers of a BOM line that compare with a parameter (#829, ADR 0055) instead of a value of their own.
 *
 * **Match a line for a build or an analysis with `withParameterValues`, never with the stored matcher alone.**
 * Beside its parameter a matcher holds the value of the default, for what is asked of a line without any
 * values (how many parts match it), and for the release before this one, which reads nothing else.
 */

/** Beside what a matcher holds, so that `withParameterValues` can tell which parameter it compares with. */
export const matcherParameterSelect = { parameter: { select: { symbol: true } } } as const satisfies Prisma.BomMatcherSelect;

type StoredMatcher = { parameter: { symbol: string } | null; attribute: { type: AttributeValueType } };

/** The matchers with these values in place of the defaults. A matcher that names no parameter stays as it is. */
export const withParameterValues = <Matcher extends StoredMatcher>(matchers: Matcher[], values: ParameterValues): Matcher[] =>
  matchers.map((matcher) => {
    const value = matcher.parameter && values.get(matcher.parameter.symbol);
    if (!value) return matcher;
    const { shown } = value;
    // The option's own label, where a choice is shown by it.
    return { ...matcher, ...toAttributeColumns(matcher.attribute.type, value), choiceOption: value.choiceOptionId ? { label: shown } : null };
  });
