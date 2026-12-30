import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

import { getOperationJsonSchemas } from "../../src/server/api/operations";

/**
 * Every tool's output schema in `tools/list` accepts what the tool returns (#773).
 *
 * `executeOperation` checks a result against the operation's full zod schema, but an MCP client
 * checks it against the schema `tools/list` gave it, which is shortened (`sharedShapes.ts`,
 * `nameEchoes.ts`, `server.ts`). A shortened schema may say less than the full one and never
 * anything else: then every result that passes the first check passes the second one too, whatever
 * the tool returns, without calling it.
 *
 * The shortened schemas are read from the recorded wire answer, which `mcp-wire-record.test.ts`
 * keeps equal to what the server answers.
 */

type JsonObject = Record<string, unknown>;
type Operation = { name: string; input: never; output: never };
type Tool = { name: string; outputSchema?: JsonObject };

const serverDir = path.join(import.meta.dirname, "../../src/server");

/** Keywords for which "says less" inside means "accepts less", or that would need their own rule. */
const UNSUPPORTED_KEYWORDS = ["oneOf", "not", "if", "then", "else", "contains", "dependentSchemas"];

function readRecordedTools(file: string) {
  const record = JSON.parse(
    readFileSync(new URL(`../integration/records/${file}`, import.meta.url), "utf8")
  ) as { result: { tools: Tool[] } };

  return record.result.tools;
}

async function loadOperations() {
  const files = readdirSync(serverDir, { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith("Operations.ts")
  );
  const operations = new Map<string, Operation>();

  for (const file of files) {
    const exported = (await import(path.join(serverDir, file))) as Record<string, unknown>;

    for (const value of Object.values(exported) as Array<Partial<Operation> | null>) {
      if (typeof value?.name === "string" && "input" in value && "output" in value) {
        operations.set(value.name, value as Operation);
      }
    }
  }

  return operations;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A schema with `"type": ["string", "null"]` written out as the `anyOf` it stands for (#787), so that
 * both ways to write a nullable value compare as one. An `enum` without null does not accept null, so
 * such a schema stays as it is and is reported.
 */
function withNullBranches(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withNullBranches);
  if (!isObject(node)) return node;

  const { type, description, ...rest } = node;
  const values = rest.enum;

  if (Array.isArray(type) && type.length === 2 && type[1] === "null" && !(Array.isArray(values) && !values.includes(null))) {
    const value = { type: type[0], ...rest, ...(Array.isArray(values) ? { enum: values.filter((entry) => entry !== null) } : {}) };

    return { ...(description ? { description } : {}), anyOf: [value, { type: "null" }] };
  }

  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, withNullBranches(value)]));
}

/**
 * Where a schema says something the full schema does not, as JSON Pointers with what differs. A
 * keyword left out is fine, because the schema then accepts more; a description is text for people.
 */
function findStricterPlaces(shortened: unknown, full: unknown, pointer = ""): string[] {
  if (Array.isArray(shortened) && Array.isArray(full) && shortened.some(isObject)) {
    return shortened.length === full.length
      ? shortened.flatMap((item, index) => findStricterPlaces(item, full[index], `${pointer}/${index}`))
      : [`${pointer}: ${shortened.length} schemas instead of ${full.length}`];
  }

  if (!isObject(shortened) || !isObject(full)) {
    return JSON.stringify(shortened) === JSON.stringify(full)
      ? []
      : [`${pointer}: ${JSON.stringify(shortened)} instead of ${JSON.stringify(full)}`];
  }

  // The keys of `properties` are field names, not keywords: a field may be called "description".
  const holdsFields = pointer.endsWith("/properties") && !pointer.endsWith("/properties/properties");

  return Object.entries(shortened).flatMap(([key, value]) => {
    if (!holdsFields && key === "description") {
      return [];
    }

    if (!holdsFields && UNSUPPORTED_KEYWORDS.includes(key)) {
      return [`${pointer}/${key}: this test has no rule for the keyword`];
    }

    return findStricterPlaces(value, full[key], `${pointer}/${key}`);
  });
}

describe("MCP tool output schemas (#773)", async () => {
  const operations = await loadOperations();
  const tools = [
    ...readRecordedTools("mcp-tools-list-member.json"),
    ...readRecordedTools("mcp-tools-list-admin.json")
  ];

  test("each accepts every result the operation's own schema accepts", () => {
    assert.ok(tools.length > 100, `found ${tools.length} tools`);

    const problems = tools.flatMap((tool) => {
      const operation = operations.get(tool.name);

      assert.ok(operation, `${tool.name} is an operation`);
      assert.ok(tool.outputSchema, `${tool.name} has an output schema`);

      return findStricterPlaces(
        withNullBranches(tool.outputSchema),
        withNullBranches(getOperationJsonSchemas(operation).output)
      ).map((place) => `${tool.name}#${place}`);
    });

    assert.deepEqual(problems, []);
  });

  test("a nullable value written as two types accepts what its full schema accepts, or is caught (#787)", () => {
    const full = { state: { anyOf: [{ type: "string", enum: ["A", "B"] }, { type: "null" }] } };
    const written = (values: unknown[]) => withNullBranches({ state: { type: ["string", "null"], enum: values } });

    assert.deepEqual(findStricterPlaces(written(["A", "B", null]), full), []);
    assert.notDeepEqual(findStricterPlaces(written(["A", null]), full), []);
    assert.notDeepEqual(findStricterPlaces(written(["A", "B"]), full), [], "an enum without null refuses null");
  });

  test("a schema that says something else is caught, one that says less is not", () => {
    const full = {
      type: "object",
      properties: {
        description: { type: "string", format: "date-time" },
        rows: { type: "array", items: { type: "object" } },
        note: { anyOf: [{ type: "string" }, { type: "null" }] }
      },
      required: ["description", "rows"],
      additionalProperties: false
    };

    assert.deepEqual(
      findStricterPlaces(
        {
          type: "object",
          properties: {
            description: { type: "string" },
            rows: { type: "array", description: "Rows." },
            note: { anyOf: [{ type: "string" }, { type: "null" }] }
          }
        },
        full
      ),
      []
    );
    assert.deepEqual(
      findStricterPlaces(
        {
          type: "object",
          properties: {
            description: { type: "number" },
            rows: { type: "object" },
            note: { anyOf: [{ type: "string" }] }
          },
          required: ["description", "rows", "note"]
        },
        full
      ),
      [
        '/properties/description/type: "number" instead of "string"',
        '/properties/rows/type: "object" instead of "array"',
        "/properties/note/anyOf: 1 schemas instead of 2",
        '/required: ["description","rows","note"] instead of ["description","rows"]'
      ]
    );
  });
});
