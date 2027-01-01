import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

/**
 * The size of the MCP tool list (#347).
 *
 * A client that loads every tool definition pays for the `tools/list` answer in every conversation.
 * The administrator's list (every tool) was 512,214 characters for 135 tools on 2026-12-16, 71% of
 * it output schemas, because every tool that returns a build or a purchase order wrote the whole
 * shape out again. Such shapes are now described by one tool and referred to by the others
 * (`src/server/mcp/sharedShapes.ts`), which brought it to 281,710 characters. It had grown to 299,863
 * for 180 tools when #892 took out what it still said twice, which brought it to about 278,000.
 *
 * The list measured is the recorded wire answer (`tests/integration/records/`), which
 * `mcp-wire-record.test.ts` keeps equal to what the server answers: the member's tools and the
 * administrator's additions together, as JSON without whitespace.
 */

/** About 6% above the list this was set on (281,710 characters, 135 tools). */
const TOOL_LIST_BUDGET = 300_000;

/** A schema at least this large written out in two tools is a shape to describe once. */
const REPEATED_SHAPE_LIMIT = 1_000;

type Tool = { name: string; inputSchema: unknown; outputSchema?: unknown };

function readRecordedTools(file: string) {
  const record = JSON.parse(
    readFileSync(new URL(`../integration/records/${file}`, import.meta.url), "utf8")
  ) as { result: { tools: Tool[] } };

  return record.result.tools;
}

const recordedTools = [
  ...readRecordedTools("mcp-tools-list-member.json"),
  ...readRecordedTools("mcp-tools-list-admin.json")
];

function toolListSize(tools: readonly Tool[]) {
  return JSON.stringify(tools).length;
}

/**
 * Schemas of at least `REPEATED_SHAPE_LIMIT` characters that more than one tool writes out, each
 * with the places it is written; only the outermost of nested repeats is named.
 */
function findRepeatedShapes(tools: readonly Tool[]) {
  const places = new Map<string, { tools: Set<string>; places: string[] }>();

  function visit(node: unknown, tool: string, place: string) {
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, tool, `${place}/${index}`));
      return;
    }

    if (typeof node !== "object" || node === null) {
      return;
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { description, ...rest } = node as Record<string, unknown>;
    const key = JSON.stringify(rest);

    if (key.length >= REPEATED_SHAPE_LIMIT) {
      const entry = places.get(key) ?? { tools: new Set<string>(), places: [] };

      entry.tools.add(tool);
      entry.places.push(`${tool}${place}`);
      places.set(key, entry);
    }

    for (const [name, value] of Object.entries(node)) {
      visit(value, tool, `${place}/${name}`);
    }
  }

  for (const tool of tools) {
    visit(tool.inputSchema, tool.name, "#input");
    visit(tool.outputSchema, tool.name, "#output");
  }

  const repeated = [...places.values()].filter((entry) => entry.tools.size > 1);

  return repeated
    .filter(
      (entry) =>
        !repeated.some(
          (outer) =>
            outer !== entry &&
            entry.places.every((place) =>
              outer.places.some((outerPlace) => place.startsWith(`${outerPlace}/`))
            )
        )
    )
    .map((entry) => entry.places);
}

describe("MCP tool list size (#347)", () => {
  test("the recorded tool list is within its budget", () => {
    const size = toolListSize(recordedTools);

    assert.ok(
      size <= TOOL_LIST_BUDGET,
      `tools/list is ${size} characters for ${recordedTools.length} tools, over the budget of ${TOOL_LIST_BUDGET}: describe a repeated shape once (src/server/mcp/sharedShapes.ts) before raising it`
    );
  });

  test("no large shape is written out by more than one tool", () => {
    assert.deepEqual(
      findRepeatedShapes(recordedTools),
      [],
      "describe each of these once, in src/server/mcp/sharedShapes.ts"
    );
  });

  test("a tool that writes out a large shape another tool has is caught", () => {
    const getBuild = recordedTools.find((tool) => tool.name === "get_build");

    assert.ok(getBuild);

    const withCopy = [
      ...recordedTools,
      { name: "copy_build", inputSchema: { type: "object" }, outputSchema: getBuild.outputSchema }
    ];

    assert.deepEqual(findRepeatedShapes(withCopy), [["get_build#output", "copy_build#output"]]);
  });

  test("result schemas do not close their objects (#509)", () => {
    const outputs = JSON.stringify(recordedTools.map((tool) => tool.outputSchema ?? {}));

    assert.equal(outputs.includes('"additionalProperties":false'), false);
  });
});
