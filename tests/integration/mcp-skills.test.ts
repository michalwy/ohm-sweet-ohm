import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SKILLS_EXTENSION_ID, SkillsClient } from "@modelcontextprotocol/client/ext/skills";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { readPluginSkills } from "../../src/server/plugin/pluginArchive";
import { bearer, createApiTestWorkspace, createTestToken } from "./apiFixtures";

/**
 * OSO's skills over MCP (#351): a client of revision 2026-07-28 lists the skills through the Skills
 * extension, gets and reads each one, and what it reads matches the listed digest and size and is
 * byte for byte the plugin's `SKILL.md` (#350) — one source for both. The tools stay listed for a
 * client that loads no skills.
 */

const endpoint = new URL("http://localhost/api/mcp");

async function connect(token: string) {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client(
    { name: "oso-skills-test", version: "1.0.0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } }
  );

  await client.connect(transport);

  return client;
}

function sha256(text: string) {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

describe("MCP skills (#351)", () => {
  const plugin = readPluginSkills();

  test("a client lists, gets and reads the plugin's skills through the extension", async () => {
    const { workspace, owner } = await createApiTestWorkspace("mcp-skills");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
    const client = await connect(value);

    try {
      assert.ok(client.getServerCapabilities()?.extensions?.[SKILLS_EXTENSION_ID], "the extension is declared");

      const skills = new SkillsClient(client);

      assert.ok(skills.supported, "the server declares the Skills extension");

      const listing = await skills.list();

      assert.deepEqual(listing.invalid, []);
      assert.deepEqual(
        listing.skills.map((skill) => skill.uri),
        plugin.map((skill) => `skill://${skill.name}/SKILL.md`),
        "one skill per plugin skill, at skill://<name>/SKILL.md"
      );

      for (const [index, entry] of listing.skills.entries()) {
        const source = plugin[index];

        assert.deepEqual(entry.frontmatter, { name: source.name, description: source.description });
        assert.deepEqual(entry.resources, [
          { uri: entry.uri, digest: sha256(source.content), size: Buffer.byteLength(source.content, "utf8") }
        ]);

        const { skill } = await skills.get(entry.uri);

        assert.deepEqual(skill, entry, `${entry.uri}: skills/get answers the listed entry`);

        // `read` checks size, digest and frontmatter against the entry; a mismatch throws.
        const file = await skills.read(skill);

        assert.equal(file.verified, true);
        assert.equal(file.text, source.content, `${entry.uri} is the plugin's SKILL.md`);
      }

      // The tools stay complete for a client that loads no skills.
      const { tools } = await client.listTools();

      assert.ok(tools.some((tool) => tool.name === "whoami"));
    } finally {
      await client.close();
    }
  });
});
