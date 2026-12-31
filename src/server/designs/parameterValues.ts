import { DesignRuleError } from "@/server/designs/designRuleError";

/**
 * Values of a design's parameters as the API takes them (#826): `SYMBOL=value`, as a variant's catalog number
 * shows them, which a query string carries as well as a JSON body does. What each value may be is asked where
 * the design is known. `invalid-parameter-value` for a text of another form, and for a symbol given twice.
 */
export function readParameterValues(texts: string[] | undefined): Record<string, string> | undefined {
  if (!texts) return undefined;
  const values = new Map<string, string>();
  for (const text of texts) {
    const at = text.indexOf("=");
    const symbol = text.slice(0, at).trim();
    if (at < 1 || !symbol || values.has(symbol)) throw new DesignRuleError("invalid-parameter-value", { value: text });
    values.set(symbol, text.slice(at + 1).trim());
  }
  return Object.fromEntries(values);
}
