import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

import { getOperationJsonSchemas } from "../../src/server/api/operations";
import { REQUIRED_FIELDS_INSTRUCTION, withoutCompleteRequired } from "../../src/server/mcp/requiredFields";

/** The `required` lists `tools/list` leaves out of a result's schema, and those it keeps (#892). */

type JsonObject = Record<string, unknown>;
type Tool = { name: string; inputSchema: JsonObject; outputSchema: JsonObject };

const read = (file: string) =>
  JSON.parse(readFileSync(new URL(`../integration/records/${file}`, import.meta.url), "utf8")) as JsonObject;
const recordedTools = ["mcp-tools-list-member.json", "mcp-tools-list-admin.json"].flatMap(
  (file) => (read(file).result as { tools: Tool[] }).tools
);

/** Every object schema with fields, with where it is. */
function* objects(node: unknown, place: string): Generator<[string, JsonObject]> {
  if (Array.isArray(node)) {
    for (const [index, item] of node.entries()) yield* objects(item, `${place}/${index}`);
  } else if (typeof node === "object" && node !== null) {
    const schema = node as JsonObject;
    if (schema.type === "object" && typeof schema.properties === "object") yield [place, schema];
    for (const [key, value] of Object.entries(schema)) yield* objects(value, `${place}/${key}`);
  }
}

describe("MCP result schemas without complete required lists (#892)", () => {
  const field = { type: "string" };

  test("a list that names every field goes, at any depth; one that leaves a field out stays", () => {
    assert.deepEqual(
      withoutCompleteRequired({
        type: "object",
        properties: {
          rows: {
            type: "array",
            items: { type: "object", properties: { id: field, note: field }, required: ["id"] }
          },
          total: { type: "object", properties: { value: field }, required: ["value"] }
        },
        required: ["rows", "total"]
      }),
      {
        type: "object",
        properties: {
          rows: {
            type: "array",
            items: { type: "object", properties: { id: field, note: field }, required: ["id"] }
          },
          total: { type: "object", properties: { value: field } }
        }
      }
    );
  });

  test("a field called required or properties is a field", () => {
    const properties = { required: field, properties: { type: "object", properties: { id: field } } };

    assert.deepEqual(
      withoutCompleteRequired({ type: "object", properties, required: ["required", "properties"] }),
      { type: "object", properties }
    );
    assert.deepEqual(withoutCompleteRequired({ type: "object", properties, required: ["required"] }), {
      type: "object",
      properties,
      required: ["required"]
    });
  });

  test("the recorded list has no complete list left, and its instructions say what that means", () => {
    for (const tool of recordedTools) {
      for (const [place, schema] of objects(tool.outputSchema, `${tool.name}#`)) {
        if (Array.isArray(schema.required)) {
          assert.ok(schema.required.length < Object.keys(schema.properties as object).length, place);
        }
      }
    }

    assert.ok(JSON.stringify(read("mcp-initialize.json")).includes(REQUIRED_FIELDS_INSTRUCTION));
  });

  test("an object none of whose fields is sure to be there says so", async () => {
    const serverDir = path.join(import.meta.dirname, "../../src/server");
    const files = readdirSync(serverDir, { recursive: true, encoding: "utf8" }).filter((file) =>
      file.endsWith("Operations.ts")
    );
    let operations = 0;

    for (const file of files) {
      const exported = (await import(path.join(serverDir, file))) as Record<string, unknown>;

      for (const value of Object.values(exported) as Array<JsonObject | null>) {
        if (typeof value?.name !== "string" || !("input" in value) || !("output" in value)) continue;
        operations += 1;

        const { output } = getOperationJsonSchemas(value as never);

        for (const [place, schema] of objects(output, `${value.name}#`)) {
          if (!schema.required && Object.keys(schema.properties as object).length > 0) {
            assert.match(String(schema.description), /any field may be missing/, place);
          }
        }
      }
    }

    assert.ok(operations > 100, `found ${operations} operations`);
  });
});
