import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  chooseCallWorkspace,
  explainArchivedWorkspace,
  splitWorkspaceArgument,
  withWorkspaceArgument
} from "../../src/server/mcp/workspaceArgument";

const lab = { id: "ws_lab", name: "Lab", slug: "lab" };
const home = { id: "ws_home", name: "Home", slug: "home" };

describe("the MCP workspace argument (#348)", () => {
  test("left out, it is the only workspace reached, and required when several are", () => {
    assert.deepEqual(chooseCallWorkspace([lab], undefined), { ok: true, workspace: lab });

    const several = chooseCallWorkspace([lab, home], undefined);

    assert.equal(several.ok, false);
    assert.ok(!several.ok);
    assert.equal(several.error.code, "workspace-required");
    assert.match(several.error.message, /lab \(Lab\), home \(Home\)/);
    assert.deepEqual(several.error.details, { workspaces: "lab, home" });

    const none = chooseCallWorkspace([], undefined);

    assert.ok(!none.ok);
    assert.equal(none.error.code, "workspace-not-found");
  });

  test("a slug or an id picks a reached workspace, also when it could be left out", () => {
    assert.deepEqual(chooseCallWorkspace([lab, home], "home"), { ok: true, workspace: home });
    assert.deepEqual(chooseCallWorkspace([lab, home], "ws_lab"), { ok: true, workspace: lab });
    assert.deepEqual(chooseCallWorkspace([lab], "lab"), { ok: true, workspace: lab });
  });

  test("a workspace not reached is not found, and anything but a non-empty string is invalid input", () => {
    const outside = chooseCallWorkspace([lab], "home");

    assert.ok(!outside.ok);
    assert.equal(outside.error.code, "workspace-not-found");
    assert.deepEqual(outside, chooseCallWorkspace([lab], "does-not-exist"));

    for (const value of ["", 42, null, ["lab"]]) {
      const invalid = chooseCallWorkspace([lab], value);

      assert.ok(!invalid.ok);
      assert.equal(invalid.error.code, "invalid-input");
      assert.equal(invalid.error.issues?.[0].path, "workspace");
    }
  });

  test("an archived workspace of the scope is named as the reason, and nothing else is (#586)", () => {
    const archived = [{ ...lab, deleting: false }, { ...home, deleting: true }];

    assert.equal(explainArchivedWorkspace(archived, "elsewhere"), null);
    assert.equal(explainArchivedWorkspace([], undefined), null);

    for (const named of ["lab", "ws_lab"]) {
      assert.deepEqual(explainArchivedWorkspace(archived, named), {
        code: "workspace-archived",
        message:
          "The workspace lab (Lab) is archived. An archived workspace can be used again once an administrator of it restores it.",
        details: { workspaces: "lab" }
      });
    }

    assert.deepEqual(explainArchivedWorkspace(archived, "home", "header"), {
      code: "workspace-deletion-scheduled",
      message: "The workspace home (Home) is being deleted. It cannot be used or restored.",
      details: { workspaces: "home" }
    });
    assert.deepEqual(explainArchivedWorkspace(archived, undefined, "header"), {
      code: "workspace-archived",
      message:
        "This token reaches no active workspace: lab (Lab) is archived, home (Home) is being deleted. An archived workspace can be used again once an administrator of it restores it.",
      details: { workspaces: "lab, home" }
    });
  });

  test("the argument is the adapter's: added to a tool's schema, taken out of its arguments", () => {
    const schema = withWorkspaceArgument({
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
      additionalProperties: false
    });

    assert.deepEqual(Object.keys(schema.properties as object), ["name", "workspace"]);
    assert.deepEqual(schema.required, ["name"], "the argument is optional");
    assert.throws(() => withWorkspaceArgument({ type: "object", properties: { workspace: {} } }));
    assert.throws(() => withWorkspaceArgument({ type: "array" }));

    assert.deepEqual(splitWorkspaceArgument({ name: "x", workspace: "lab" }), {
      workspace: "lab",
      input: { name: "x" }
    });
    assert.deepEqual(splitWorkspaceArgument({ name: "x" }), { workspace: undefined, input: { name: "x" } });
  });

  test("the REST header (#349) chooses the same way and names itself in its errors", () => {
    assert.deepEqual(chooseCallWorkspace([lab, home], "home", "header"), { ok: true, workspace: home });

    const several = chooseCallWorkspace([lab, home], undefined, "header");

    assert.ok(!several.ok);
    assert.equal(several.error.code, "workspace-required");
    assert.match(several.error.message, /OSO-Workspace header/);
    assert.deepEqual(several.error.details, { workspaces: "lab, home" });

    const outside = chooseCallWorkspace([lab], "home", "header");

    assert.ok(!outside.ok);
    assert.equal(outside.error.code, "workspace-not-found");

    const empty = chooseCallWorkspace([lab], "", "header");

    assert.ok(!empty.ok);
    assert.equal(empty.error.issues?.[0].path, "OSO-Workspace");
  });
});
