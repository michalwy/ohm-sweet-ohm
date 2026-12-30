import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { withNullableTypes } from "../../src/server/mcp/nullableTypes";

/** How `tools/list` writes a value that may be null (#787). */

const none = { type: "null" };

describe("MCP nullable values written as two types (#787)", () => {
  test("a plain value keeps every keyword and its text", () => {
    assert.deepEqual(
      withNullableTypes({
        type: "object",
        properties: {
          orderedAt: { description: "When.", anyOf: [{ type: "string", format: "date-time" }, none] },
          count: { anyOf: [{ type: "integer", minimum: 1, maximum: 9, description: "How many." }, none] },
          status: { anyOf: [{ type: "string", enum: ["A", "B"] }, none] }
        }
      }),
      {
        type: "object",
        properties: {
          orderedAt: { description: "When.", type: ["string", "null"], format: "date-time" },
          count: { type: ["integer", "null"], minimum: 1, maximum: 9, description: "How many." },
          status: { type: ["string", "null"], enum: ["A", "B", null] }
        }
      }
    );
  });

  test("the two texts of a field become one (#794)", () => {
    assert.deepEqual(
      withNullableTypes({ description: "The order's rate.", anyOf: [{ type: "string", description: "In percent." }, none] }),
      { description: "The order's rate. In percent.", type: ["string", "null"] }
    );
  });

  test("anything it could not write without losing something stays as it is", () => {
    for (const schema of [
      { title: "Rate", anyOf: [{ type: "string", title: "Percent" }, none] },
      { anyOf: [{ type: "object", properties: {} }, none] },
      { anyOf: [{ type: "array", items: { type: "string" } }, none] },
      { anyOf: [{ type: "boolean", const: true }, none] },
      { anyOf: [{ type: "string" }, { type: "number" }] },
      { anyOf: [{ type: "string" }, { type: "number" }, none] },
      { type: "string", format: "date-time" }
    ]) {
      assert.deepEqual(withNullableTypes(schema), schema);
    }
  });

  test("a field called anyOf is a field", () => {
    const schema = { type: "object", properties: { anyOf: { type: "string" } } };

    assert.deepEqual(withNullableTypes(schema), schema);
  });
});
