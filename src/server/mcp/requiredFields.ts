/**
 * An output schema without the `required` lists that only repeat every field of their object (#892):
 * nearly all objects a tool returns always have all their fields, and naming each of them a second time
 * was ~18,000 characters of `tools/list`. An object some of whose fields may be missing keeps its list,
 * and the server's instructions say how to read one without, so nothing is lost to a model. Output
 * schemas only: in an input schema the list says what a call must send. Results are still checked
 * against the full zod schema (`executeOperation`); applied after `compactOutputSchema`, whose shape
 * matching reads the full schema.
 *
 * An object none of whose fields is sure to be there has no list to keep, so its description says it
 * ("any field may be missing"); `tests/unit/mcpRequiredFields.test.ts` finds one that does not.
 */
export function withoutCompleteRequired(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(withoutCompleteRequired);
  }

  if (typeof node !== "object" || node === null) {
    return node;
  }

  const { required, properties } = node as Record<string, unknown>;
  // As a keyword, a list beside the fields; a field of that name is an object.
  const complete =
    Array.isArray(required) &&
    typeof properties === "object" &&
    properties !== null &&
    Object.keys(properties).every((name) => required.includes(name));

  return Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => !(complete && key === "required"))
      .map(([key, value]) => [key, withoutCompleteRequired(value)])
  );
}

/** How the server's instructions tell a client to read the lists that are left. */
export const REQUIRED_FIELDS_INSTRUCTION =
  "In a tool's output schema, fields listed without a required list are always all there.";
