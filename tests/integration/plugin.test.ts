import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { mcpTools } from "../../src/server/mcp/tools";
import { readPluginSkills, skillToolReferences } from "../../src/server/plugin/pluginArchive";

/**
 * The Claude plugin's skills (#350) name MCP tools in backticks; each must be a tool the MCP server
 * offers every user (not an instance-admin tool), so that a renamed or removed tool fails here
 * rather than leaving a skill that sends the assistant after a tool that is not there.
 */
describe("Claude plugin skills", () => {
  const registry = new Set(mcpTools.map((tool) => tool.implementation.operation.name));

  for (const skill of readPluginSkills()) {
    test(`${skill.name} names only tools the registry offers`, () => {
      const references = skillToolReferences(skill.content);

      assert.ok(references.length > 0, `${skill.name} names the tools it uses`);
      assert.deepEqual(
        references.filter((name) => !registry.has(name)),
        [],
        `${skill.name} names tools the registry does not offer`
      );
    });
  }
});
