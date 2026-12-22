import assert from "node:assert/strict";
import path from "node:path";
import { describe, test } from "node:test";

import {
  findCoverageProblems,
  findPageCoverageProblems,
  pageCoverage,
  pendingCoverage,
  serverActionCoverage
} from "../../src/server/mcp/coverage";
import { readServerActions, scanServerActions, sourceFiles } from "../support/serverActionScan";

/**
 * MCP coverage check (#276): every exported server action is mapped to an MCP tool or excluded
 * with a reason (`src/server/mcp/coverage.ts`). The server actions are found by reading the source,
 * as Next.js does: every exported function of a module whose first statement is `"use server"`.
 */

describe("MCP coverage of server actions (#276)", () => {
  const repository = scanServerActions();

  test("finds the server actions (the scan is not empty)", () => {
    assert.ok(repository.actions.size > 10, "no \"use server\" modules found under src/");
  });

  test("every server action is mapped to an MCP tool or excluded with a reason", () => {
    assert.deepEqual(findCoverageProblems(repository.actions, serverActionCoverage), []);
  });

  test("no server action is declared inline", () => {
    // An inline "use server" function would escape the scan above; keep actions in modules.
    assert.deepEqual(repository.inline, []);
  });

  test("pending entries wait only for the milestone's area issues (#277–#286)", () => {
    for (const issue of pendingCoverage(serverActionCoverage).keys()) {
      const number = Number(issue.slice(1));
      assert.ok(number >= 277 && number <= 286, `${issue} is not an area issue of the milestone`);
    }
  });

  test("a new unmapped, unexcluded action fails the check", () => {
    const withNewAction = new Map(repository.actions);
    withNewAction.set("src/server/widgets/widgetActions.ts", ["createWidgetForWorkspace"]);

    const problems = findCoverageProblems(withNewAction, serverActionCoverage);

    assert.equal(problems.length, 1);
    assert.match(problems[0], /widgetActions\.ts#createWidgetForWorkspace .*no MCP coverage entry/);
  });

  test("a new action in an existing module fails the check", () => {
    const withNewAction = new Map(repository.actions);
    const file = "src/server/units/unitActions.ts";
    withNewAction.set(file, [...(withNewAction.get(file) ?? []), "mergeUnitsForWorkspace"]);

    assert.equal(findCoverageProblems(withNewAction, serverActionCoverage).length, 1);
  });

  test("an entry for an action that no longer exists fails the check", () => {
    const withoutAction = new Map(repository.actions);
    withoutAction.set(
      "src/server/auth/actions.ts",
      (withoutAction.get("src/server/auth/actions.ts") ?? []).filter((name) => name !== "signOut")
    );

    const problems = findCoverageProblems(withoutAction, serverActionCoverage);

    assert.deepEqual(problems, [
      "src/server/auth/actions.ts#signOut has a coverage entry but is no longer a server action."
    ]);
  });

  test("an action exclusion must cite the owner and a date (#352)", () => {
    const problems = findCoverageProblems(new Map([["a.ts", ["x"]]]), {
      "a.ts": { x: { excluded: "No agent needs it, in this thread's reading." } }
    });

    assert.deepEqual(problems, ["a.ts#x is excluded without citing the owner and a date."]);
  });

  test("an exclusion needs a reason", () => {
    const problems = findCoverageProblems(new Map([["a.ts", ["x"]]]), {
      "a.ts": { x: { excluded: " " } }
    });

    assert.deepEqual(problems, ["a.ts#x is excluded without a reason."]);
  });
});

/** Every `page.tsx` under `src/app`, repository-relative with forward slashes: the app's pages. */
function scanPages() {
  return sourceFiles("src/app")
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => file.endsWith("/page.tsx") || file.endsWith("/page.ts"))
    .sort();
}

describe("MCP coverage of pages (#353)", () => {
  const pages = scanPages();

  test("finds the pages (the scan is not empty, the administration pages included)", () => {
    assert.ok(pages.length > 20, "no page.tsx files found under src/app");
    assert.ok(pages.includes("src/app/admin/page.tsx"));
  });

  test("every page names the MCP tools that return what it shows, or is excluded with the owner's reason", () => {
    assert.deepEqual(findPageCoverageProblems(pages, pageCoverage), []);
  });

  test("no page waits for a tool: #352 added the last ones", () => {
    assert.deepEqual([...pendingCoverage({}, pageCoverage).keys()], []);
  });

  test("a page added without an entry fails the check", () => {
    const problems = findPageCoverageProblems(
      [...pages, "src/app/w/[workspaceSlug]/(shell)/widgets/page.tsx"],
      pageCoverage
    );

    assert.equal(problems.length, 1);
    assert.match(problems[0], /widgets\/page\.tsx is a page with no MCP coverage entry/);
  });

  test("an entry for a page that no longer exists fails the check", () => {
    const problems = findPageCoverageProblems(
      pages.filter((page) => page !== "src/app/w/[workspaceSlug]/(shell)/units/page.tsx"),
      pageCoverage
    );

    assert.deepEqual(problems, [
      "src/app/w/[workspaceSlug]/(shell)/units/page.tsx has a page coverage entry but is no longer a page."
    ]);
  });

  test("a page exclusion must cite the owner and a date", () => {
    assert.deepEqual(
      findPageCoverageProblems(["src/app/x/page.tsx"], {
        "src/app/x/page.tsx": { excluded: "Not needed, in this thread's reading." }
      }),
      ["src/app/x/page.tsx is excluded without citing the owner and a date."]
    );
    assert.deepEqual(
      findPageCoverageProblems(["src/app/x/page.tsx"], {
        "src/app/x/page.tsx": { excluded: "Signing in is not exposed (the owner, 2026-11-24)." }
      }),
      []
    );
  });
});

describe("reading server actions from source", () => {
  test("lists a \"use server\" module's exported values, not its types", () => {
    const { actions } = readServerActions(
      "x.ts",
      [
        '"use server";',
        "export type Result = { ok: boolean };",
        "export interface Shape { a: string }",
        "export async function first() {}",
        "export const second = async () => {};",
        "async function third() {}",
        "async function hidden() {}",
        "export { third, hidden as renamed };",
        "export type { Shape as Other };",
        "export default async function () {}"
      ].join("\n")
    );

    assert.deepEqual(actions, ["first", "second", "third", "renamed", "default"]);
  });

  test("ignores a module without the directive, or with it below the first statement", () => {
    assert.deepEqual(
      readServerActions("x.ts", "export async function a() {}").actions,
      []
    );
    assert.deepEqual(
      readServerActions("x.ts", 'import "x";\n"use server";\nexport async function a() {}').actions,
      []
    );
  });

  test("reports inline server actions", () => {
    const { inline } = readServerActions(
      "x.tsx",
      'export function Page() {\n  async function act() {\n    "use server";\n  }\n  return act;\n}'
    );

    assert.deepEqual(inline, ["x.tsx:2"]);
  });
});
