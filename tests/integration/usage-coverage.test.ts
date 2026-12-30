import assert from "node:assert/strict";
import { test } from "node:test";

import { serverActionCoverage } from "../../src/server/mcp/coverage";
import { adminMcpTools, mcpTools } from "../../src/server/mcp/tools";
import { actionUsage, operationUsage } from "../../src/server/telemetry/usageCoverage";
import { USAGE_EVENTS } from "../../src/server/telemetry/usageEvents";

/**
 * Every way to change something says which events it counts, or why none (#659). Whether an event really
 * is counted is `usage-counts.test.ts`.
 */

const sorted = (names: Iterable<string>) => [...new Set(names)].sort();

test("every tool that changes something says what it counts", () => {
  const changing = [...mcpTools, ...adminMcpTools].filter((tool) => !tool.behavior.readOnly);

  assert.ok(changing.length > 50, "the scan found the tools");
  assert.deepEqual(
    Object.keys(operationUsage).sort(),
    sorted(changing.map((tool) => tool.implementation.operation.name)),
    "add the operation to operationUsage (src/server/telemetry/usageCoverage.ts), or take it out"
  );
});

test("every server action without a tool says what it counts", () => {
  const withoutTool = Object.values(serverActionCoverage).flatMap((actions) =>
    Object.entries(actions)
      .filter(([, coverage]) => "excluded" in coverage)
      .map(([name]) => name)
  );

  assert.deepEqual(
    Object.keys(actionUsage).sort(),
    sorted(withoutTool),
    "add the action to actionUsage (src/server/telemetry/usageCoverage.ts), or take it out"
  );
});

test("every event is counted by something", () => {
  const counted = [...Object.values(operationUsage), ...Object.values(actionUsage)].flatMap((coverage) =>
    typeof coverage === "string" ? [] : coverage
  );

  assert.deepEqual(sorted(counted), Object.keys(USAGE_EVENTS).sort());
});
