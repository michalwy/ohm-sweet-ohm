import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// `.github/workflows/release.yml` cuts a release (#249): tag, the tag's own CI run, GitHub Release.
// What keeps it safe is pinned here: only a manual dispatch from `main` starts it, it runs on a
// GitHub-hosted runner, it never publishes a Release before the tag's own CI run and the image are
// green, it dispatches no workflow but CI (it has no deploy of its own any more, #403), it takes no
// version tag away (#588), and no input reaches a `run:` script except through `env:`. Read as text:
// there is no YAML parser among this repository's dependencies. What it does with the tag is in
// `scripts/ci/release-tag.sh`, so that is read along; `release-tag.test.ts` runs it.

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const text = readFileSync(path.join(repoRoot, ".github", "workflows", "release.yml"), "utf8");
const tagScript = readFileSync(path.join(repoRoot, "scripts", "ci", "release-tag.sh"), "utf8");
const code = (source: string) => source.split("\n").filter((line) => !/^\s*#/.test(line));
const lines = code(text);
const all = [...lines, ...code(tagScript)];
const has = (re: RegExp) => lines.some((line) => re.test(line));

function childrenOf(key: string) {
  const start = lines.findIndex((line) => line === `${key}:`);
  assert.notEqual(start, -1, `no top-level "${key}:"`);
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const match = line.match(/^ {2}([A-Za-z_-]+):/);
    if (match) out.push(match[1]);
  }
  return out;
}

describe("release workflow", () => {
  it("starts only by a manual dispatch", () => {
    assert.deepEqual(childrenOf("on"), ["workflow_dispatch"]);
  });

  it("runs only in michalwy/ohm-sweet-ohm, from main, on a GitHub-hosted runner", () => {
    assert.ok(has(/^ {4}if: github\.repository == 'michalwy\/ohm-sweet-ohm' && github\.ref == 'refs\/heads\/main'$/));
    assert.ok(has(/^ {4}runs-on: ubuntu-latest$/));
  });

  it("is never cancelled halfway", () => {
    assert.ok(has(/^ {2}cancel-in-progress: false$/));
  });

  it("publishes the Release only after the tag run, in that order", () => {
    const at = (name: string) => {
      const index = lines.findIndex((line) => line.trim() === `- name: ${name}`);
      assert.notEqual(index, -1, `no step "${name}"`);
      return index;
    };
    const order = [
      "Check the inputs, main and the version",
      "Read main's CI run for the commit",
      "Create the annotated tag",
      "Run CI on the tag and wait for it",
      "Publish the GitHub Release",
    ].map(at);
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
  });

  it("dispatches no workflow but CI: a release ends at the published GitHub Release (#403)", () => {
    const dispatched = all
      .map((line) => line.match(/actions\/workflows\/([A-Za-z0-9._-]+)\/dispatches/))
      .filter((match) => match !== null)
      .map((match) => match[1]);
    assert.deepEqual(dispatched, ["ci.yml"]);
  });

  it("never moves or deletes a tag (#588)", () => {
    assert.ok(has(/scripts\/ci\/release-tag\.sh create /));
    assert.deepEqual(
      all.filter((line) => /DELETE|PATCH|--force/.test(line)),
      [],
    );
  });

  it("puts no expression inside a run: script, where free-text notes could become shell", () => {
    let indent = -1;
    for (const line of lines) {
      if (indent >= 0) {
        if (line.trim() !== "" && line.search(/\S/) <= indent) indent = -1;
        else assert.ok(!line.includes("${{"), `expression inside run: ${line.trim()}`);
      }
      assert.doesNotMatch(line, /^\s*(- )?run:.*\$\{\{/);
      if (/^\s*run: \|$/.test(line)) indent = line.search(/\S/);
    }
  });
});
