import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// `scripts/ci/release-tag.sh` decides whether a commit may carry a version, and makes its tag. A
// release cannot be rehearsed, so the script runs here with `gh` replaced by a stub that keeps a tiny
// repository in a directory: the tag and the Release. The stub applies the script's real `--jq`
// filters.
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
  "api R/releases?per_page=100")
    [ ! -e "$REPO/list-unreachable" ] || { echo "gh: Bad gateway (HTTP 502)" >&2; exit 1; }
    { cat "$REPO/published" 2>/dev/null || true; } | jq -Rn '[inputs | split(" ") | {tag_name: .[0], draft: (.[1] == "draft")}]' | answer ;;
  "api -X POST R/git/tags -f tag=v1.2.3 -f message=v1.2.3 -f object="*" -f type=commit")
    echo '{"sha":"${TAG_OBJECT}"}' | answer ;;
  "api -X POST R/git/refs -f ref=refs/tags/v1.2.3 -f sha=${TAG_OBJECT}")
    echo ${COMMIT} > "$REPO/tag"
    echo '{"ref":"refs/tags/v1.2.3"}' | answer ;;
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
  /** The list of releases, a line for each: `v1.2.4`, or `v1.2.4 draft`. */
  published?: string;
  "list-unreachable"?: string;
  unreachable?: string;
};

function repository(files: Repo = {}) {
  const repo = mkdtempSync(path.join(dir, "repo-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(repo, name), content);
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
    },
  });
  const read = (name: string) =>
    existsSync(path.join(repo, name)) ? readFileSync(path.join(repo, name), "utf8") : "";
  assert.doesNotMatch(result.stderr, /unexpected call/);
  return { status: result.status, out: result.stdout, err: result.stderr, calls: read("calls") };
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

// A job of an old run can be repeated long after the first one compared the versions.
describe("release-tag.sh, once a higher version is published", () => {
  for (const command of ["check", "create"]) {
    it(`${command} refuses, and makes nothing`, () => {
      for (const files of [{}, { tag: COMMIT }]) {
        const r = run(repository({ ...files, published: "v1.2.2\nv1.10.0\nv1.9.0\n" }), command);
        assert.equal(r.status, 1);
        assert.match(r.err, /v1\.10\.0 is published, and v1\.2\.3 is older/);
        assert.doesNotMatch(r.calls, /POST/);
      }
    });

    it(`${command} goes on when what is published is older, a draft or no version`, () => {
      const r = run(repository({ published: "v1.2.2\nv1.2.4 draft\nnightly\n" }), command);
      assert.equal(r.status, 0, r.err);
    });

    it(`${command} takes a list it cannot read for a failure`, () => {
      const r = run(repository({ "list-unreachable": "" }), command);
      assert.equal(r.status, 1);
      assert.match(r.err, /could not read the releases/);
      assert.doesNotMatch(r.calls, /POST/);
    });
  }

  it("create takes a Release that is public already for done", () => {
    const r = run(repository({ tag: COMMIT, release: "", published: "v1.2.3\nv1.2.4\n" }), "create");
    assert.equal(r.status, 0, r.err);
    assert.doesNotMatch(r.calls, /POST/);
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
