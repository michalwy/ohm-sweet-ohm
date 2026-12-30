type JsonObject = Record<string, unknown>;

const PLAIN_TYPES: ReadonlySet<unknown> = new Set(["string", "number", "integer", "boolean"]);

/**
 * A schema with each nullable plain value written as `"type": ["string", "null"]` in place of an
 * `anyOf` with a null branch (#787), as zod itself writes one without further keywords. It accepts
 * exactly the same: `format`, `pattern`, `minLength`, `minimum` and the like say nothing about null, and
 * an `enum` gets null as a value of its own. A field described both outside and inside its `anyOf` stays
 * as it is, so no text is lost.
 */
export function withNullableTypes(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withNullableTypes);
  if (typeof node !== "object" || node === null) return node;

  const { anyOf, ...outer } = node as JsonObject;
  const value = nullableBranch(anyOf);
  if (value && !Object.keys(outer).some((key) => key in value)) {
    return {
      ...outer,
      ...value,
      type: [value.type, "null"],
      ...(Array.isArray(value.enum) ? { enum: [...value.enum, null] } : {})
    };
  }

  return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, withNullableTypes(child)]));
}

/** The other branch of `anyOf: [<a plain value>, { type: "null" }]`; undefined for anything else. */
function nullableBranch(anyOf: unknown): JsonObject | undefined {
  if (!Array.isArray(anyOf) || anyOf.length !== 2) return undefined;
  const [value, none] = anyOf as [JsonObject, JsonObject];
  const isNull = none.type === "null" && Object.keys(none).length === 1;
  // A `const` allows one value, so null could not be added to it.
  return isNull && PLAIN_TYPES.has(value.type) && !("const" in value) ? value : undefined;
}
