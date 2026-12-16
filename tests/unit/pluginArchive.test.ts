import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { inflateRawSync } from "node:zlib";

import {
  buildPluginArchive,
  buildPluginFiles,
  parseSkillFrontMatter,
  PLUGIN_NAME,
  PLUGIN_SERVER_NAME,
  pluginVersion,
  readPluginSkills,
  skillToolReferences
} from "../../src/server/plugin/pluginArchive";
import { createZip } from "../../src/server/plugin/zip";

/**
 * The Claude plugin archive (#350): its structure, and that the instance's address comes only from
 * the setting it is generated with. `tests/integration/plugin.test.ts` checks the tools the skills
 * name against the registry.
 */

const SKILLS_DIRECTORY = path.join(process.cwd(), "src", "server", "plugin", "skills");
const PLUGIN_SOURCE_DIRECTORY = path.join(process.cwd(), "src", "server", "plugin");
const FIRST_SKILLS = [
  "add-part-from-supplier",
  "buy-design-shortage",
  "check-location-stock",
  "plan-and-start-build",
  "receive-purchase-order"
];

/** Reads a ZIP archive through its central directory, as an unzip tool does. */
function readZip(archive: Buffer) {
  const endOffset = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(endOffset >= 0, "end of central directory record");
  const count = archive.readUInt16LE(endOffset + 10);
  let offset = archive.readUInt32LE(endOffset + 16);
  const files = new Map<string, string>();

  for (let index = 0; index < count; index += 1) {
    assert.equal(archive.readUInt32LE(offset), 0x02014b50, "central directory header");
    const method = archive.readUInt16LE(offset + 10);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const size = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const localOffset = archive.readUInt32LE(offset + 42);
    const name = archive.toString("utf8", offset + 46, offset + 46 + nameLength);

    assert.equal(archive.readUInt32LE(localOffset), 0x04034b50, `local header of ${name}`);
    const localNameLength = archive.readUInt16LE(localOffset + 26);
    const localExtraLength = archive.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = archive.subarray(dataStart, dataStart + compressedSize);
    const content = method === 8 ? inflateRawSync(data) : data;

    assert.equal(content.length, size, `size of ${name}`);
    files.set(name, content.toString("utf8"));
    offset += 46 + nameLength + extraLength + commentLength;
  }

  return files;
}

function generate(baseUrl: string, appVersion = "0.17.0") {
  return readZip(buildPluginArchive({ baseUrl, appVersion, skills: readPluginSkills(SKILLS_DIRECTORY) }));
}

function urlsIn(text: string) {
  return [...text.matchAll(/https?:\/\/[^\s"'`)<>]+/g)].map((match) => match[0]);
}

describe("Claude plugin archive", () => {
  const baseUrl = "https://instance-a.test";
  const files = generate(baseUrl);
  const root = `${PLUGIN_NAME}/`;

  test("holds the plugin as its single top-level folder, with no bin/", () => {
    for (const name of files.keys()) {
      assert.ok(name.startsWith(root), `${name} is inside ${root}`);
    }

    assert.ok(![...files.keys()].some((name) => name.startsWith(`${root}bin/`)));
  });

  test("has a manifest with the fields every Claude app reads", () => {
    const manifest = JSON.parse(files.get(`${root}.claude-plugin/plugin.json`) ?? "null");

    assert.equal(manifest.name, PLUGIN_NAME);
    assert.match(manifest.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.equal(typeof manifest.displayName, "string");
    assert.equal(manifest.version, "0.17.0");
    assert.ok(manifest.description.length > 0);
    assert.equal(typeof manifest.author?.name, "string");
    assert.deepEqual(
      [...files.keys()].filter((name) => name.startsWith(`${root}.claude-plugin/`)),
      [`${root}.claude-plugin/plugin.json`],
      "only the manifest goes in .claude-plugin/"
    );
  });

  test("has one remote connector entry, at the instance's own address", () => {
    const mcp = JSON.parse(files.get(`${root}.mcp.json`) ?? "null");

    assert.deepEqual(Object.keys(mcp.mcpServers), [PLUGIN_SERVER_NAME]);
    assert.deepEqual(mcp.mcpServers[PLUGIN_SERVER_NAME], { type: "http", url: `${baseUrl}/api/mcp` });
  });

  test("has every skill, each named by its folder and described", () => {
    const skillFiles = [...files.keys()].filter((name) => name.startsWith(`${root}skills/`));

    assert.deepEqual(
      skillFiles,
      FIRST_SKILLS.map((name) => `${root}skills/${name}/SKILL.md`)
    );

    for (const name of FIRST_SKILLS) {
      const content = files.get(`${root}skills/${name}/SKILL.md`) ?? "";
      const fields = parseSkillFrontMatter(content);

      assert.equal(fields?.name, name);
      assert.ok((fields?.description ?? "").length > 20, `${name} has a description`);
      assert.ok(skillToolReferences(content).length > 0, `${name} names the tools it uses`);
    }
  });

  test("has a README of at least 40 words", () => {
    const readme = files.get(`${root}README.md`) ?? "";

    assert.ok(readme.split(/\s+/).filter(Boolean).length >= 40);
  });

  test("names no address but the one it was generated with", () => {
    for (const [name, content] of files) {
      for (const url of urlsIn(content)) {
        assert.ok(url.startsWith(baseUrl), `${name} names ${url}`);
      }
    }

    const other = generate("https://instance-b.test/oso");

    assert.equal(
      JSON.parse(other.get(`${root}.mcp.json`) ?? "null").mcpServers[PLUGIN_SERVER_NAME].url,
      "https://instance-b.test/oso/api/mcp"
    );

    for (const [name, content] of other) {
      assert.ok(!content.includes("instance-a.test"), `${name} keeps nothing of another instance`);
    }
  });

  test("its sources hard-code no address", () => {
    const sources: string[] = [];
    const walk = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const full = path.join(directory, entry.name);

        if (entry.isDirectory()) walk(full);
        else sources.push(full);
      }
    };

    walk(PLUGIN_SOURCE_DIRECTORY);
    sources.push(path.join(process.cwd(), "src", "app", "api", "plugin", "route.ts"));

    for (const source of sources) {
      assert.deepEqual(urlsIn(readFileSync(source, "utf8")), [], `${source} names no address`);
    }
  });

  test("is the same for the same input", () => {
    const skills = readPluginSkills(SKILLS_DIRECTORY);
    const options = { baseUrl, appVersion: "0.17.0", skills };

    assert.deepEqual(buildPluginArchive(options), buildPluginArchive(options));
    assert.equal(buildPluginFiles(options).length, FIRST_SKILLS.length + 3);
  });
});

describe("plugin version", () => {
  test("follows the release, and marks a dev build as a pre-release", () => {
    assert.equal(pluginVersion("0.16.2"), "0.16.2");
    assert.equal(pluginVersion("v1.2.3"), "1.2.3");
    assert.equal(pluginVersion("dev"), "0.0.0-dev");
    assert.equal(pluginVersion(""), "0.0.0-dev");
  });
});

describe("skill tool references", () => {
  test("are the snake_case names in backticks", () => {
    assert.deepEqual(
      skillToolReferences("Call `whoami`, then `list_parts` and `list_parts` with `includeSublocations` or `ADJUSTMENT`."),
      ["list_parts"]
    );
  });
});

describe("ZIP writer", () => {
  test("round-trips UTF-8 names and contents", () => {
    const files = readZip(createZip([
      { path: "a/b.txt", content: "Ω µF" },
      { path: "c.json", content: "{}" }
    ]));

    assert.deepEqual([...files], [["a/b.txt", "Ω µF"], ["c.json", "{}"]]);
  });

  test("refuses unsafe or duplicate paths", () => {
    for (const bad of ["/abs", "../up", "a/../b", "a//b", "dir/", "a\\b", ""]) {
      assert.throws(() => createZip([{ path: bad, content: "" }]), new RegExp("Invalid ZIP entry path"));
    }

    assert.throws(() => createZip([{ path: "a", content: "" }, { path: "a", content: "" }]), /Duplicate/);
  });
});
