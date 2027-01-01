import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

import { getOperationJsonSchemas } from "../../src/server/api/operations";
import { withOrderSummaryOutput } from "../../src/server/mcp/orderSummaryOperation";
import { compactOutputSchema, shapeKey, sharedShapes } from "../../src/server/mcp/sharedShapes";

/**
 * Shapes described once (#347, `src/server/mcp/sharedShapes.ts`): a tool's output schema that
 * refers to another tool for a shape is the same schema, with only that shape replaced, and the
 * tool it refers to describes the shape in full.
 *
 * Every operation is checked, found as `tools.ts` finds them: the exported operations of every
 * `*Operations.ts` module under `src/server/`. The tools that change a purchase order answer its
 * summary where their operation answers the order (#793); all others answer what their operation does.
 */

/** The tools that answer the whole purchase order. */
const WHOLE_ORDER_TOOLS = ["get_purchase_order", "create_purchase_order"];

type JsonObject = Record<string, unknown>;
type Operation = { name: string; input: never; output: never };

const serverDir = path.join(import.meta.dirname, "../../src/server");

async function loadOperations() {
  const files = readdirSync(serverDir, { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith("Operations.ts")
  );
  const operations: Operation[] = [];

  for (const file of files) {
    const exported = (await import(path.join(serverDir, file))) as Record<string, unknown>;

    for (const value of Object.values(exported)) {
      if (
        typeof value === "object" &&
        value !== null &&
        typeof (value as Operation).name === "string" &&
        "input" in value &&
        "output" in value
      ) {
        const operation = value as Operation;
        const short = WHOLE_ORDER_TOOLS.includes(operation.name) ? null : withOrderSummaryOutput(value as never);

        operations.push(short ? (short.operation as unknown as Operation) : operation);
      }
    }
  }

  return operations;
}

/** An operation's output schema as `describeTool` starts from it: without `$schema`. */
function fullOutputSchema(operation: Operation) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { $schema, ...schema } = getOperationJsonSchemas(operation).output as JsonObject;
  return schema;
}

function segments(pointer: string) {
  return pointer
    .split("/")
    .slice(1)
    .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function at(schema: unknown, pointer: string): unknown {
  return segments(pointer).reduce<unknown>(
    (node, segment) => (node as Record<string, unknown>)[segment],
    schema
  );
}

function setAt(schema: unknown, pointer: string, value: unknown) {
  const keys = segments(pointer);
  const parent = at(schema, `/${keys.slice(0, -1).join("/")}`.replace(/\/$/, ""));

  (parent as Record<string, unknown>)[keys.at(-1) as string] = value;
}

/** Every object node of a schema with its JSON Pointer, the schema itself included. */
function* pointers(node: unknown, pointer = ""): Generator<[string, JsonObject]> {
  if (Array.isArray(node)) {
    for (const [index, item] of node.entries()) {
      yield* pointers(item, `${pointer}/${index}`);
    }
  } else if (typeof node === "object" && node !== null) {
    yield [pointer, node as JsonObject];

    for (const [key, value] of Object.entries(node)) {
      yield* pointers(value, `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`);
    }
  }
}

/** The schemas at a shape's path in a tool's result ("items[].choiceOptions[]"), through any union. */
function schemasAtPath(schema: JsonObject, resultPath: string | undefined): JsonObject[] {
  const branches = (node: JsonObject): JsonObject[] =>
    Array.isArray(node.anyOf) ? (node.anyOf as JsonObject[]).flatMap(branches) : [node];
  let nodes = branches(schema);

  for (const step of resultPath?.split(".") ?? []) {
    nodes = nodes
      .map((node) => (node.properties as JsonObject | undefined)?.[step.replace("[]", "")] as JsonObject)
      .filter(Boolean)
      .flatMap(branches);

    if (step.endsWith("[]")) {
      nodes = nodes.flatMap((node) => (node.items ? branches(node.items as JsonObject) : []));
    }
  }

  return nodes;
}

describe("MCP shared output shapes (#347)", async () => {
  const operations = await loadOperations();
  const byName = new Map(operations.map((operation) => [operation.name, operation]));

  test("finds the operations", () => {
    assert.ok(operations.length > 100, `found ${operations.length} operations`);
    assert.equal(byName.size, operations.length, "operation names are unique");
  });

  test("a compact output schema differs from the full one only where it refers to a shape", () => {
    for (const operation of operations) {
      const full = fullOutputSchema(operation);
      const { schema, references } = compactOutputSchema(operation.name, full);
      let restored: unknown = structuredClone(schema);

      for (const { pointer, shape } of references) {
        const original = at(full, pointer) as JsonObject;
        const reference = at(schema, pointer) as JsonObject;

        // In the tool that describes the shape, only its other places refer to it (#892).
        assert.ok(
          shape.describedBy !== operation.name ||
            schemasAtPath(schema, shape.at).some((node) => shapeKey(node) === shapeKey(original)),
          `${operation.name} ${pointer} refers to a place that has ${shape.noun} in full`
        );
        assert.equal(
          shapeKey(original),
          shapeKey(getOperationJsonSchemas({ input: shape.schema, output: shape.schema }).output as JsonObject),
          `${operation.name} ${pointer} is ${shape.noun}`
        );
        assert.ok(original.type, `${operation.name} ${pointer} has a type`);
        assert.equal(reference.type, original.type);
        assert.ok(
          typeof original.description !== "string" ||
            (reference.description as string).startsWith(original.description),
          `${operation.name} ${pointer} keeps its own description`
        );
        assert.match(reference.description as string, new RegExp(`\\b${shape.describedBy}\\b`));

        if (pointer === "") {
          restored = structuredClone(original);
        } else {
          setAt(restored, pointer, original);
        }
      }

      assert.deepEqual(restored, full, `${operation.name}: nothing else changed`);
    }
  });

  test("the tool a shape refers to describes it in full, and some other place refers to it", () => {
    const referred = new Set<string>();

    for (const operation of operations) {
      for (const { shape } of compactOutputSchema(operation.name, fullOutputSchema(operation))
        .references) {
        referred.add(shape.noun);
      }
    }

    for (const shape of sharedShapes) {
      const owner = byName.get(shape.describedBy);
      const key = shapeKey(
        getOperationJsonSchemas({ input: shape.schema, output: shape.schema }).output as JsonObject
      );

      assert.ok(owner, `${shape.describedBy} is an operation`);

      // Where the owner's full schema holds the shape, its compact schema keeps it: no reference
      // there or above it (a smaller shape inside it may still be a reference to its own tool).
      const full = fullOutputSchema(owner);
      const places = [...pointers(full)].filter(([, node]) => shapeKey(node) === key);
      const { references } = compactOutputSchema(owner.name, full);

      assert.ok(places.length > 0, `${shape.describedBy} returns ${shape.noun}`);
      assert.ok(
        places.some(([place]) =>
          references.every(({ pointer }) => !`${place}/`.startsWith(`${pointer}/`))
        ),
        `${shape.describedBy} describes ${shape.noun} in full`
      );
      assert.ok(referred.has(shape.noun), `${shape.noun} is referred to from another place`);
    }
  });

  test("a shape is where its reference says it is (#691)", () => {
    for (const shape of sharedShapes) {
      const key = shapeKey(
        getOperationJsonSchemas({ input: shape.schema, output: shape.schema }).output as JsonObject
      );
      const full = fullOutputSchema(byName.get(shape.describedBy) as Operation);

      assert.ok(
        schemasAtPath(full, shape.at).some((node) => shapeKey(node) === key),
        `${shape.noun} is ${shape.describedBy}'s ${shape.at ?? "result"}`
      );
    }
  });

  test("a reference names the shape and the tool, after the place's own description", () => {
    const [shape] = sharedShapes;
    const { schema, references } = compactOutputSchema("some_tool", {
      type: "object",
      properties: {
        order: {
          ...(getOperationJsonSchemas({ input: shape.schema, output: shape.schema })
            .output as JsonObject),
          description: "The order after the change."
        }
      }
    });

    assert.deepEqual(references.map(({ pointer }) => pointer), ["/properties/order"]);
    assert.deepEqual((schema.properties as JsonObject).order, {
      type: "object",
      description:
        "The order after the change. Same as get_purchase_order's result."
    });
  });
});
