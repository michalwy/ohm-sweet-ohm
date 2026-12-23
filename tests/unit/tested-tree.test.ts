import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// `scripts/ci/tested-tree.sh` decides whether `main` and a release may do without running the suites
// (#606). A wrong "tested" would let through what nobody has checked, so it runs here with `gh`
// replaced by a stub that answers from files and applies the script's real `--jq` filters.

const script = fileURLToPath(new URL("../../scripts/ci/tested-tree.sh", import.meta.url));
const COMMIT = "a".repeat(40);
const TREE = "b".repeat(40);
const OWN = "o/r";

const STUB = `#!/usr/bin/env bash
set -euo pipefail
filter=.
args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) filter=$2; shift 2 ;;
    --paginate) shift ;;
    *) args+=("$1"); shift ;;
  esac
done
from() {
  [ -e "$REPO/$1.json" ] || { echo "gh: Bad gateway (HTTP 502)" >&2; exit 1; }
  jq -r "$filter" "$REPO/$1.json"
}
case "\${args[*]}" in
  "api repos/o/r/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${COMMIT}")
    looks=$(cat "$REPO/looks" 2>/dev/null || echo 0)
    echo $((looks + 1)) > "$REPO/looks"
    if [ "$looks" -gt 0 ] && [ -e "$REPO/main-later.json" ]; then from main-later; else from main; fi ;;
  "api repos/o/r/git/commits/${COMMIT}") from commit ;;
  "api repos/o/r/actions/artifacts?name=tested-tree-${TREE}&per_page=100") from artifacts ;;
  "api repos/o/r/actions/runs/"*"/jobs?per_page=100")
    run=\${args[1]#repos/o/r/actions/runs/}; from "jobs-\${run%%/*}" ;;
  "api repos/o/r/actions/runs/"*) from "run-\${args[1]##*/}" ;;
  *) echo "stub: unexpected call: \${args[*]}" >&2; exit 97 ;;
esac
`;

let dir: string;

before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tested-tree-"));
  writeFileSync(path.join(dir, "gh"), STUB);
  chmodSync(path.join(dir, "gh"), 0o755);
  writeFileSync(
    path.join(dir, "ruleset.json"),
    JSON.stringify({
      rules: [
        { type: "deletion" },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: ["Closing reference check", "Lint", "Tests"].map((context) => ({ context })),
          },
        },
      ],
    }),
  );
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

const pullRequest = {
  path: ".github/workflows/ci.yml",
  conclusion: "success",
  event: "pull_request",
  head_branch: "task/1",
  head_repository: { full_name: OWN },
};
const push = { ...pullRequest, event: "push", head_branch: "main" };
const job = (name: string, conclusion: string | null = "success") => ({ name, conclusion });
const allJobs = [job("Tested tree"), job("Lint"), job("Tests")];
const artifact = (id: number, expired = false) => ({ expired, workflow_run: { id } });
const mainRun = (status: string, conclusion: string | null) => ({ workflow_runs: [{ id: 5, status, conclusion }] });

function run(command: string, files: Record<string, unknown> = {}, object?: string, env: Record<string, string> = {}) {
  const repo = mkdtempSync(path.join(dir, "repo-"));
  const all: Record<string, unknown> = {
    main: { workflow_runs: [] },
    commit: { tree: { sha: TREE } },
    artifacts: { artifacts: [artifact(7)] },
    "run-7": pullRequest,
    "jobs-7": { jobs: allJobs },
    ...files,
  };
  for (const [name, content] of Object.entries(all)) {
    if (content !== null) writeFileSync(path.join(repo, `${name}.json`), JSON.stringify(content));
  }
  const result = spawnSync("bash", [script, command, object ?? (command === "find" ? TREE : COMMIT)], {
    encoding: "utf8",
    timeout: 30_000,
    env: {
      PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`,
      HOME: process.env.HOME ?? dir,
      NODE_ENV: "test",
      REPO: repo,
      R: `repos/${OWN}`,
      RULESET: path.join(dir, "ruleset.json"),
      WAIT_INTERVAL: "0",
      GITHUB_OUTPUT: path.join(repo, "output"),
      ...env,
    },
  });
  assert.doesNotMatch(result.stderr, /unexpected call/);
  const output = path.join(repo, "output");
  return {
    status: result.status,
    out: result.stdout,
    err: result.stderr,
    output: existsSync(output) ? readFileSync(output, "utf8") : "",
  };
}

const tested = (r: ReturnType<typeof run>) => {
  assert.equal(r.status, 0, r.err);
  assert.equal(r.output, "tested=true\n", r.out);
};
const notTested = (r: ReturnType<typeof run>, why: RegExp) => {
  assert.equal(r.status, 0, r.err);
  assert.equal(r.output, "tested=false\n", r.out);
  assert.match(r.out, why);
};

describe("tested-tree.sh find", () => {
  it("takes a green pull request run that ran every suite", () => {
    tested(run("find"));
  });

  it("takes main's own green run", () => {
    tested(run("find", { "run-7": push }));
  });

  it("looks past a run that does not count", () => {
    tested(
      run("find", {
        artifacts: { artifacts: [artifact(7), artifact(9)] },
        "run-9": { ...pullRequest, conclusion: "failure" },
      }),
    );
  });

  for (const [what, about] of Object.entries({
    "a pull request from a fork": { ...pullRequest, head_repository: { full_name: "someone/r" } },
    "a pull request whose fork is gone": { ...pullRequest, head_repository: null },
    "a red run": { ...pullRequest, conclusion: "failure" },
    "a cancelled run": { ...pullRequest, conclusion: "cancelled" },
    "a run still going": { ...pullRequest, conclusion: null },
    "a run of another workflow": { ...pullRequest, path: ".github/workflows/other.yml" },
    "a run started by hand": { ...pullRequest, event: "workflow_dispatch" },
    "a push to another branch": { ...push, head_branch: "task/1" },
    "a run it cannot read": null,
  })) {
    it(`does not take ${what}`, () => {
      notTested(run("find", { "run-7": about }), /run 7 does not count/);
    });
  }

  for (const [what, jobs] of Object.entries({
    "skipped a suite": [job("Tested tree"), job("Lint"), job("Tests", "skipped")],
    "has no such suite": [job("Tested tree"), job("Lint")],
  })) {
    it(`does not take a green run that ${what}`, () => {
      notTested(run("find", { "jobs-7": { jobs } }), /did not run every suite \(Tests\)/);
    });
  }

  it("does not take a run whose jobs it cannot read", () => {
    notTested(run("find", { "jobs-7": null }), /could not be read/);
  });

  it("knows nothing of a tree without a run, or with an expired one", () => {
    notTested(run("find", { artifacts: { artifacts: [] } }), /no run has had this tree/);
    notTested(run("find", { artifacts: { artifacts: [artifact(7, true)] } }), /no run has had this tree/);
  });

  it("has the suites run when it cannot look", () => {
    notTested(run("find", { artifacts: null }), /could not look/);
  });

  it("refuses anything but a full name", () => {
    assert.equal(run("find", {}, "abc1234").status, 1);
    assert.equal(run("look", {}, TREE).status, 1);
  });
});

describe("tested-tree.sh gate", () => {
  it("takes the pull request's run when main skipped the suites or has no run", () => {
    tested(run("gate"));
    tested(run("gate", { main: mainRun("completed", "success") }));
  });

  it("goes by the tree when main's run was cancelled", () => {
    tested(run("gate", { main: mainRun("completed", "cancelled") }));
    notTested(
      run("gate", { main: mainRun("completed", "cancelled"), artifacts: { artifacts: [] } }),
      /no run has had this tree/,
    );
  });

  for (const conclusion of ["failure", "timed_out", "startup_failure"]) {
    it(`refuses a commit whose run on main is ${conclusion}, whatever its pull request says`, () => {
      const r = run("gate", { main: mainRun("completed", conclusion) });
      assert.equal(r.status, 1);
      assert.equal(r.output, "");
      assert.match(r.err, /nothing is released/);
    });
  }

  it("refuses at once while main's run is going", () => {
    const r = run("gate", { main: mainRun("in_progress", null), "main-later": mainRun("completed", "success") });
    assert.equal(r.status, 1);
    assert.equal(r.output, "");
    assert.match(r.err, /still in_progress.*wait for it/);
  });

  it("refuses when it cannot read main's run or the commit", () => {
    assert.equal(run("gate", { main: null }).status, 1);
    assert.equal(run("gate", { commit: null }).status, 1);
  });
});

describe("tested-tree.sh wait", () => {
  it("waits for main's run and then answers as the gate does", () => {
    const going = mainRun("in_progress", null);
    tested(run("wait", { main: going, "main-later": mainRun("completed", "success") }));
    assert.equal(run("wait", { main: going, "main-later": mainRun("completed", "failure") }).status, 1);
  });

  it("gives up after its time", () => {
    const r = run("wait", { main: mainRun("queued", null) }, undefined, { WAIT_TIMEOUT: "0" });
    assert.equal(r.status, 2);
    assert.match(r.out, /^timeout /);
  });
});
