import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { createZip, type ZipEntry } from "./zip";

/**
 * The Claude plugin each instance offers for download (#350): OSO's MCP server as a connector, plus
 * skills that teach the assistant OSO's workflows.
 *
 * Nothing instance-specific is committed. The plugin's files are generated when the archive is
 * downloaded, and the connector entry's address comes from the instance's public URL setting
 * (`BETTER_AUTH_URL`, through `getOAuthBaseUrl()`). The plugin holds no secret: everyone who
 * installs it receives its files, and signing in goes through OSO's OAuth flow (#322).
 *
 * The skills are Markdown files in `src/server/plugin/skills/<name>/SKILL.md`. They restate the
 * user guide and name MCP tools in backticks; `tests/integration/plugin.test.ts` checks that every
 * tool a skill names exists in the registry.
 *
 * Layout, as read on 2026-12-16 (claude.com/docs/plugins/build): the manifest at
 * `.claude-plugin/plugin.json`, the remote server in `.mcp.json`, each skill at
 * `skills/<name>/SKILL.md`, no top-level `bin/` (claude.ai refuses to install one). The archive
 * holds the plugin as its single top-level folder, which claude.ai accepts and which unpacks to a
 * folder Claude Code can load.
 */

/** The plugin's permanent identity: people install and refer to it by this name. Never change it. */
export const PLUGIN_NAME = "ohm-sweet-ohm";
export const PLUGIN_DISPLAY_NAME = "OhmSweetOhm";
/** The key of the connector entry in `.mcp.json`; the user guide calls the server `oso` too. */
export const PLUGIN_SERVER_NAME = "oso";
export const PLUGIN_ARCHIVE_FILE_NAME = `${PLUGIN_NAME}-plugin.zip`;

export const DEFAULT_SKILLS_DIRECTORY = path.join(process.cwd(), "src", "server", "plugin", "skills");

export type PluginSkill = { name: string; description: string; content: string };

export type PluginOptions = {
  /** The instance's public origin, without a trailing slash (`getOAuthBaseUrl()`). */
  baseUrl: string;
  /** The app version (`getAppVersion()`): a release's version, or "dev". */
  appVersion: string;
  skills: PluginSkill[];
};

const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
/** A tool named in a skill: a snake_case identifier in backticks, as every MCP tool name is. */
const TOOL_REFERENCE_PATTERN = /`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g;

/** Reads a `SKILL.md`'s front matter: the `key: value` lines between the two `---` lines. */
export function parseSkillFrontMatter(content: string): Record<string, string> | null {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(content.replace(/\r\n/g, "\n"));

  if (!match) {
    return null;
  }

  const fields: Record<string, string> = {};

  for (const line of match[1].split("\n")) {
    const separator = line.indexOf(":");

    if (separator > 0) {
      fields[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
    }
  }

  return fields;
}

/** The MCP tools a skill names, in order of first mention. */
export function skillToolReferences(content: string): string[] {
  return [...new Set([...content.matchAll(TOOL_REFERENCE_PATTERN)].map((match) => match[1]))];
}

/** Reads every skill folder; each needs a `SKILL.md` whose front matter names it and describes it. */
export function readPluginSkills(directory = DEFAULT_SKILLS_DIRECTORY): PluginSkill[] {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const content = readFileSync(path.join(directory, name, "SKILL.md"), "utf8");
      const fields = parseSkillFrontMatter(content);

      if (!SKILL_NAME_PATTERN.test(name) || fields?.name !== name || !fields.description) {
        throw new Error(`Skill ${name}: SKILL.md needs front matter with name: ${name} and a description.`);
      }

      return { name, description: fields.description, content };
    });
}

/** The plugin's version: the app's release version, or a pre-release of 0.0.0 for a dev build. */
export function pluginVersion(appVersion: string) {
  const version = appVersion.trim().replace(/^v/, "");

  return SEMVER_PATTERN.test(version) ? version : "0.0.0-dev";
}

export function pluginMcpUrl(baseUrl: string) {
  return `${baseUrl.replace(/\/+$/, "")}/api/mcp`;
}

function json(value: unknown) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function readme(options: PluginOptions) {
  const skills = options.skills.map((skill) => `- **${skill.name}**: ${skill.description}`).join("\n");

  return `# ${PLUGIN_DISPLAY_NAME}

${PLUGIN_DISPLAY_NAME} (OSO) manages a home electronics workshop: parts, storage locations and
stock, designs and builds, shopping lists and purchase orders. This plugin connects Claude to the
OSO instance at ${options.baseUrl} and teaches it OSO's everyday workflows.

## What it adds

- The **${PLUGIN_SERVER_NAME}** connector: OSO's MCP server at ${pluginMcpUrl(options.baseUrl)}. Connect it once
  and sign in to OSO; you choose the workspace and the access (read-only or read-write) there.
- Skills, which Claude uses when a request fits one of them:

${skills}

## Data

Claude reads and changes your OSO workspace through the connector, as you and with no more than
your role allows. The plugin holds no password or token, and sends nothing anywhere else. Disconnect
it in OSO under Settings, Connected apps.
`;
}

/** The plugin's files, by path inside the plugin folder. */
export function buildPluginFiles(options: PluginOptions): ZipEntry[] {
  const manifest = {
    name: PLUGIN_NAME,
    displayName: PLUGIN_DISPLAY_NAME,
    version: pluginVersion(options.appVersion),
    description:
      "Manage your home electronics workshop in OhmSweetOhm (OSO) from Claude: parts, stock, designs, builds and purchasing, with skills for the everyday workflows.",
    author: { name: PLUGIN_DISPLAY_NAME },
    homepage: options.baseUrl
  };
  const mcp = {
    mcpServers: {
      [PLUGIN_SERVER_NAME]: { type: "http", url: pluginMcpUrl(options.baseUrl) }
    }
  };

  return [
    { path: ".claude-plugin/plugin.json", content: json(manifest) },
    { path: ".mcp.json", content: json(mcp) },
    { path: "README.md", content: readme(options) },
    ...options.skills.map((skill) => ({ path: `skills/${skill.name}/SKILL.md`, content: skill.content }))
  ];
}

/** The downloadable archive: the plugin's files under a single top-level folder. */
export function buildPluginArchive(options: PluginOptions): Buffer {
  return createZip(
    buildPluginFiles(options).map((file) => ({ path: `${PLUGIN_NAME}/${file.path}`, content: file.content }))
  );
}
