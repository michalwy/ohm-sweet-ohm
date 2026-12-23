import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// `scripts/check-ruleset-drift.sh` compares the live rulesets with the ones recorded in
// `.github/rulesets/`. It runs here on the real records, with `gh` replaced by a stub that answers
// with the rulesets of a test. The stub applies the script's real `--jq` filters.

const root = fileURLToPath(new URL("../..", import.meta.url));

type Ruleset = Record<string, unknown> & { id: number };

function recorded(gate: string, id: number): Ruleset {
  const artifact = JSON.parse(
    readFileSync(path.join(root, `.github/rulesets/${gate}.json`), "utf8"),
  ) as Record<string, unknown>;
  return { ...artifact, id, source: "owner/repo", updated_at: "2026-01-01T00:00:00Z" };
}

const STUB = `#!/usr/bin/env bash
set -euo pipefail
filter=.
[ "\${3:-}" != --jq ] || filter=$4
case "$1 $2" in
  "api repos/owner/repo") echo '{"default_branch":"main"}' | jq -r "$filter" ;;
  "api repos/owner/repo/rulesets") jq -r "$filter" "$LIVE" ;;
  "api repos/owner/repo/rulesets/"*) jq --argjson id "\${2##*/}" '.[] | select(.id == $id)' "$LIVE" ;;
  "api -i") ;;
  *) echo "unexpected call: $*" >&2; exit 1 ;;
esac
`;

describe("check-ruleset-drift.sh", () => {
  let dir: string;
  let main: Ruleset;
  let tags: Ruleset;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ruleset-drift-"));
    writeFileSync(path.join(dir, "gh"), STUB);
    chmodSync(path.join(dir, "gh"), 0o755);
  });
  after(() => rmSync(dir, { recursive: true, force: true }));
  beforeEach(() => {
    main = recorded("main", 1);
    tags = recorded("version-tags", 2);
  });

  function check(live: Ruleset[], ...args: string[]) {
    const file = path.join(dir, "live.json");
    writeFileSync(file, JSON.stringify(live));
    const run = spawnSync("bash", ["scripts/check-ruleset-drift.sh", ...args], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, REPO: "owner/repo", LIVE: file },
    });
    return { status: run.status, output: run.stdout + run.stderr };
  }

  it("passes when both rulesets are as recorded", () => {
    const { status, output } = check([main, tags]);
    assert.equal(status, 0, output);
    assert.match(output, /OK: .github\/rulesets\/main\.json/);
    assert.match(output, /OK: .github\/rulesets\/version-tags\.json/);
  });

  it("fails when nothing protects the version tags", () => {
    const { status, output } = check([main]);
    assert.equal(status, 1, output);
    assert.match(output, /no tag ruleset on owner\/repo covers the version tags/);
  });

  it("fails when the tag ruleset is switched off or loses a rule", () => {
    assert.equal(check([main, { ...tags, enforcement: "disabled" }]).status, 1);
    assert.equal(check([main, { ...tags, rules: [{ type: "deletion" }] }]).status, 1);
  });

  it("fails on a second tag ruleset, whatever its pattern", () => {
    const second = {
      ...tags,
      id: 3,
      conditions: { ref_name: { include: ["refs/tags/x*"], exclude: [] } },
    };
    const { status, output } = check([main, tags, second]);
    assert.equal(status, 1, output);
    assert.match(output, /2 rulesets gate the version tags/);
  });

  it("fails when somebody may bypass a ruleset, or when it cannot see who may", () => {
    assert.equal(check([main, { ...tags, bypass_actors: [{ actor_id: 5 }] }]).status, 1);
    const { status, output } = check([main, { ...tags, bypass_actors: null }]);
    assert.equal(status, 1, output);
    assert.match(output, /NOT COMPARABLE/);
  });

  it("still checks the tags when the branch ruleset is red", () => {
    const { status, output } = check([{ ...main, enforcement: "disabled" }, tags]);
    assert.equal(status, 1, output);
    assert.match(output, /OK: .github\/rulesets\/version-tags\.json/);
  });

  it("writes one record at a time", () => {
    const { status, output } = check([main, tags], "--write");
    assert.equal(status, 1, output);
    assert.match(output, /--write takes one gate/);
  });
});
