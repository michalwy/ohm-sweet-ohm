import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { withoutNameEchoes } from "../../src/server/mcp/nameEchoes";

/** What `tools/list` leaves out of a schema because the property's name already says it (#691). */

function described(name: string, description: string) {
  const schema = { type: "object", properties: { [name]: { type: "string", description } } };
  const result = withoutNameEchoes(schema) as typeof schema;

  return "description" in result.properties[name]!;
}

describe("MCP descriptions that repeat a property's name (#691)", () => {
  test("a description that is only the property's name is left out", () => {
    assert.equal(described("buildId", "Build id."), false);
    assert.equal(described("shoppingListId", "The shopping list's id."), false);
    assert.equal(described("notes", "Notes."), false);
  });

  test("a description with any other word stays", () => {
    assert.equal(described("orderId", "Purchase order id."), true);
    assert.equal(described("id", "The shopping list's id."), true);
    assert.equal(described("notes", "Free-text notes."), true);
    assert.equal(described("partId", "Part id, from list_parts."), true);
  });

  test("nested schemas are read; nothing but a description is ever removed", () => {
    const nested = (part: object) => ({
      type: "object",
      description: "Parts.",
      properties: {
        description: { type: "string", description: "Description." },
        properties: { type: "array", items: { anyOf: [{ type: "object", properties: part }, { type: "null" }] } }
      },
      required: ["description", "properties"]
    });
    const before = nested({ partId: { type: "string", minLength: 1, description: "Part id." } });
    const after = nested({ partId: { type: "string", minLength: 1 } });
    // A field called "description" is a property like any other: only its own text goes.
    after.properties.description = { type: "string" } as typeof after.properties.description;

    assert.deepEqual(withoutNameEchoes(before), after);
  });
});
