import "server-only";

import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";

import { DEFAULT_SKILLS_DIRECTORY } from "@/server/plugin/pluginArchive";

/**
 * OSO's skills over MCP (#351): the Skills extension (`io.modelcontextprotocol/skills`) serving the
 * skills of the Claude plugin (#350) from the same folder, `src/server/plugin/skills/`. One source
 * for both, so the connector and the plugin cannot teach different workflows.
 *
 * The SDK builds the catalog (entries, digests, sizes, frontmatter checks) and answers
 * `skills/list`, `skills/get` and the skill files' `resources/read`; a skill is
 * `skill://<name>/SKILL.md`. Loaded once per process: the skills are files of the release, the same
 * for every caller. A file that breaks the extension's rules fails the load (`strict`), so a broken
 * skill fails the tests rather than vanishing from the list.
 *
 * The extension is in beta (as read on 2026-12-16). If clients change or drop it, the plugin stays the
 * supported way to get the skills, and this module may go without a replacement.
 */
export type McpSkills = SkillCatalog;

let catalog: Promise<SkillCatalog> | undefined;

export function getMcpSkills(): Promise<SkillCatalog> {
  catalog ??= loadSkills(DEFAULT_SKILLS_DIRECTORY, { strict: true }).catch((error: unknown) => {
    catalog = undefined;
    throw error;
  });

  return catalog;
}
