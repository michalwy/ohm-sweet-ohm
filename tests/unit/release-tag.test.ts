import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// `scripts/ci/release-tag.sh` decides whether a commit may carry a version, and whether the tag's own
// CI run was green enough to release. A release cannot be rehearsed, so the script runs here with
// `gh` replaced by a stub that keeps a tiny repository in a directory: the tag, the Release and the
// CI runs. The stub applies the script's real `--jq` filters.
//
// The stub knows no way to move or delete a tag: a call it does not know fails the test.

const script = fileURLToPath(new URL("../../scripts/ci/release-tag.sh", import.meta.url));
const COMMIT = "a".repeat(40);
const OTHER = "b".repeat(40);
const TAG_OBJECT = "c".repeat(40);

const STUB = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "$REPO/calls"
filter=.
args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) filter=$2; shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
answer() { jq -r "$filter"; }
missing() { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
case "\${args[*]}" in
  "api R/git/ref/tags/v1.2.3")
    [ ! -e "$REPO/unreachable" ] || { echo "gh: Bad gateway (HTTP 502)" >&2; exit 1; }
    [ -e "$REPO/tag" ] || missing
    echo '{"object":{"type":"tag","sha":"${TAG_OBJECT}"}}' | answer ;;
  "api R/git/tags/${TAG_OBJECT}")
    jq -n --arg sha "$(cat "$REPO/tag")" '{object: {sha: $sha}}' | answer ;;
  "api R/releases/tags/v1.2.3")
    [ -e "$REPO/release" ] || missing
    echo '{"tag_name":"v1.2.3"}' | answer ;;
  "api -X POST R/git/tags -f tag=v1.2.3 -f message=v1.2.3 -f object="*" -f type=commit")
    echo '{"sha":"${TAG_OBJECT}"}' | answer ;;
  "api -X POST R/git/refs -f ref=refs/tags/v1.2.3 -f sha=${TAG_OBJECT}")
    echo ${COMMIT} > "$REPO/tag"
    echo '{"ref":"refs/tags/v1.2.3"}' | answer ;;
  "api R/actions/workflows/ci.yml/runs?branch=v1.2.3&event=workflow_dispatch&head_sha=${COMMIT}")
    jq -n --slurpfile ids "$REPO/runs" '{workflow_runs: ($ids | map({id: .}))}' | answer ;;
  "api -X POST R/actions/workflows/ci.yml/dispatches -f ref=v1.2.3 -f inputs[publish]=true")
    [ -e "$REPO/lost" ] || echo 200 >> "$REPO/runs" ;;
  "api R/actions/runs/200")
    looks=$(cat "$REPO/looks" 2>/dev/null || echo 0)
    echo $((looks + 1)) > "$REPO/looks"
    case $looks in
      0) echo '{"status":"in_progress","conclusion":null}' | answer ;;
      1) echo "gh: Bad gateway (HTTP 502)" >&2; exit 1 ;;
      *) jq -n --arg c "$(cat "$REPO/conclusion")" '{status: "completed", conclusion: $c}' | answer ;;
    esac ;;
  "api --paginate R/actions/runs/200/jobs?per_page=100")
    echo '{"jobs":[{"name":"Unit tests","conclusion":"success"}]}'
    cat "$REPO/jobs" ;;
  *) echo "stub: unexpected call: \${args[*]}" >&2; exit 97 ;;
esac
`;

let dir: string;

before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "release-tag-"));
  writeFileSync(path.join(dir, "gh"), STUB);
  chmodSync(path.join(dir, "gh"), 0o755);
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

type Repo = {
  tag?: string;
  release?: string;
  unreachable?: string;
  /** The dispatch is accepted and no run follows. */
  lost?: string;
  runs?: string;
  conclusion?: string;
  jobs?: string;
};

const published = (conclusion: string) => JSON.stringify({ jobs: [{ name: "Publish", conclusion }] });

function repository(files: Repo = {}) {
  const repo = mkdtempSync(path.join(dir, "repo-"));
  const all: Repo = { runs: "", conclusion: "success", jobs: published("success"), ...files };
  for (const [name, content] of Object.entries(all)) writeFileSync(path.join(repo, name), content);
  return repo;
}

function run(repo: string, command: string, version = "1.2.3", commit = COMMIT) {
  const result = spawnSync("bash", [script, command, version, commit], {
    encoding: "utf8",
    timeout: 30_000,
    env: {
      PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`,
      HOME: process.env.HOME ?? dir,
      NODE_ENV: "test",
      REPO: repo,
      R: "R",
      PUBLISH_INPUT: "publish",
      PUBLISH_JOB: "Publish",
      POLL_SECONDS: "0",
      GITHUB_OUTPUT: path.join(repo, "output"),
    },
  });
  const read = (name: string) =>
    existsSync(path.join(repo, name)) ? readFileSync(path.join(repo, name), "utf8") : "";
  assert.doesNotMatch(result.stderr, /unexpected call/);
  return { status: result.status, out: result.stdout, err: result.stderr, output: read("output"), calls: read("calls") };
}

describe("release-tag.sh check", () => {
  it("lets a new version through", () => {
    const r = run(repository(), "check");
    assert.equal(r.status, 0, r.err);
    assert.match(r.out, /is new/);
  });

  it("goes on with a tag that is on this commit and was not released", () => {
    const r = run(repository({ tag: COMMIT }), "check");
    assert.equal(r.status, 0, r.err);
    assert.match(r.out, /goes on with it/);
  });

  it("refuses a tag that is on another commit, and says to take the next version", () => {
    const r = run(repository({ tag: OTHER }), "check");
    assert.equal(r.status, 1);
    assert.match(r.err, /never moves.*next version/);
  });

  it("refuses a version that is released", () => {
    const r = run(repository({ tag: COMMIT, release: "" }), "check");
    assert.equal(r.status, 1);
    assert.match(r.err, /released already/);
  });

  it("takes a failed read for a failure, not for a free version", () => {
    const r = run(repository({ unreachable: "" }), "check");
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.out, /is new/);
    assert.match(r.err, /could not read/);
  });

  it("refuses a version or a commit of another shape", () => {
    assert.equal(run(repository(), "check", "v1.2.3").status, 1);
    assert.equal(run(repository(), "check", "1.2").status, 1);
    assert.equal(run(repository(), "check", "1.2.3", "abc1234").status, 1);
  });
});

describe("release-tag.sh create", () => {
  it("makes the tag", () => {
    const repo = repository();
    const r = run(repo, "create");
    assert.equal(r.status, 0, r.err);
    assert.equal(readFileSync(path.join(repo, "tag"), "utf8").trim(), COMMIT);
  });

  it("makes nothing when the tag is there", () => {
    const r = run(repository({ tag: COMMIT }), "create");
    assert.equal(r.status, 0, r.err);
    assert.doesNotMatch(r.calls, /POST/);
  });

  it("refuses when the tag is on another commit", () => {
    const r = run(repository({ tag: OTHER }), "create");
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.calls, /POST/);
  });
});

describe("release-tag.sh ci", () => {
  it("waits for the run it started, past a failed look, and names it", () => {
    const r = run(repository({ tag: COMMIT }), "ci");
    assert.equal(r.status, 0, r.err);
    assert.equal(r.output, "tag_run=200\n");
  });

  it("does not take an earlier run on the tag for its own", () => {
    const again = run(repository({ tag: COMMIT, runs: "100\n" }), "ci");
    assert.equal(again.status, 0, again.err);
    assert.equal(again.output, "tag_run=200\n");

    const lost = run(repository({ tag: COMMIT, runs: "100\n", lost: "" }), "ci");
    assert.equal(lost.status, 1);
    assert.match(lost.err, /no CI run appeared/);
    assert.equal(lost.output, "");
  });

  for (const [what, files] of Object.entries({
    "a red run": { conclusion: "failure" },
    "a cancelled run": { conclusion: "cancelled" },
    "a run whose publish job was skipped": { jobs: published("skipped") },
    "a run without the publish job": { jobs: JSON.stringify({ jobs: [] }) },
  })) {
    it(`fails on ${what} and leaves the tag`, () => {
      const repo = repository({ tag: COMMIT, ...files });
      const r = run(repo, "ci");
      assert.equal(r.status, 1);
      assert.match(r.err, /nothing is released\. v1\.2\.3 stays/);
      assert.equal(r.output, "");
      assert.ok(existsSync(path.join(repo, "tag")));
      assert.doesNotMatch(r.calls, /DELETE|PATCH/);
    });
  }
});
