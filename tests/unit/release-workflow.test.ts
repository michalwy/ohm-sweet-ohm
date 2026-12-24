import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// What the workflows must keep (#249, #403, #588, #606), read as text: there is no YAML parser among
// this repository's dependencies. A release starts only by a manual dispatch from `main`, tests what
// nobody has tested, checks the very images it publishes before they get a version, and makes the
// permanent tag last. CI builds and publishes nothing, and never skips a required check on a pull
// request. What the scripts decide is in `tested-tree.test.ts`, `release-tag.test.ts` and
// `publish-image.test.ts`.

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const workflows = path.join(repoRoot, ".github", "workflows");
const code = (source: string) => source.split("\n").filter((line) => !/^\s*#/.test(line));
const read = (file: string) => code(readFileSync(path.join(workflows, file), "utf8"));
const release = read("release.yml");
const tagScript = code(readFileSync(path.join(repoRoot, "scripts", "ci", "release-tag.sh"), "utf8"));

/** The keys right under a top-level key. */
function childrenOf(lines: string[], key: string) {
  const start = lines.indexOf(`${key}:`);
  assert.notEqual(start, -1, `no top-level "${key}:"`);
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const match = line.match(/^ {2}([A-Za-z_-]+):/);
    if (match) out.push(match[1]);
  }
  return out;
}

/** One job by its key, as one line of text. */
function job(lines: string[], key: string) {
  const start = lines.indexOf(`  ${key}:`);
  assert.notEqual(start, -1, `no job ${key}`);
  const length = lines.slice(start + 1).findIndex((line) => /^ {0,2}\S/.test(line));
  return lines.slice(start, length === -1 ? undefined : start + 1 + length).join(" ").replace(/\s+/g, " ");
}

describe("release workflow", () => {
  it("starts only by a manual dispatch, in michalwy/ohm-sweet-ohm, from main", () => {
    assert.deepEqual(childrenOf(release, "on"), ["workflow_dispatch"]);
    assert.ok(
      job(release, "check").includes(
        "if: github.repository == 'michalwy/ohm-sweet-ohm' && github.ref == 'refs/heads/main'",
      ),
    );
  });

  it("is never cancelled halfway", () => {
    assert.ok(release.includes("  cancel-in-progress: false"));
  });

  it("tests, builds, checks, gives the version and only then tags, each job after the one before", () => {
    assert.deepEqual(childrenOf(release, "jobs"), [
      "check",
      "suites",
      "build",
      "check-image",
      "publish-image",
      "release",
    ]);
    const build = job(release, "build");
    assert.ok(build.includes("needs: [check, suites]"));
    assert.ok(
      build.includes(
        "if: >- !cancelled() && needs.check.result == 'success' " +
          "&& ((needs.check.outputs.tested == 'true' && needs.suites.result == 'skipped') " +
          "|| (needs.check.outputs.tested == 'false' && needs.suites.result == 'success'))",
      ),
    );
    for (const [key, needs, before] of [
      ["check-image", "[build]", "build"],
      ["publish-image", "[check-image]", "check-image"],
      ["release", "[check, publish-image]", "publish-image"],
    ]) {
      const text = job(release, key);
      assert.ok(text.includes(`needs: ${needs}`), key);
      assert.ok(text.includes(`if: "!cancelled() && needs.${before}.result == 'success'"`), key);
    }
    const last = job(release, "release");
    assert.ok(last.indexOf("release-tag.sh create") < last.indexOf('gh api -X POST "$R/releases"'));
  });

  it("asks the gate, and runs every suite when nobody has tested the tree", () => {
    assert.ok(job(release, "check").includes('scripts/ci/tested-tree.sh gate "$GITHUB_SHA"'));
    const suites = job(release, "suites");
    assert.ok(suites.includes("if: needs.check.outputs.tested == 'false'"));
    assert.ok(suites.includes("uses: ./.github/workflows/ci.yml"));
  });

  it("builds without a version and names none before the images are checked", () => {
    const build = job(release, "build");
    assert.ok(build.includes("push-by-digest=true"));
    assert.doesNotMatch(build, /steps\.meta\.outputs\.tags/);
    for (const key of ["check", "build", "check-image"]) {
      assert.doesNotMatch(job(release, key), /publish-image\.sh|release-tag\.sh create/, key);
    }
  });

  it("checks the images it built, by digest, in a job that cannot write", () => {
    const check = job(release, "check-image");
    assert.ok(check.includes("permissions: contents: read packages: read env:"));
    assert.ok(check.includes('scripts/ci/smoke-image.sh "$IMAGE_NAME@sha256:$digest" "$VERSION"'));
    assert.doesNotMatch(check, /build-push-action/);
  });

  it("starts no other workflow and waits for none (#403, #606)", () => {
    assert.doesNotMatch([...release, ...tagScript].join("\n"), /\/dispatches|\bsleep\b|tested-tree\.sh wait/);
  });

  it("never moves or deletes a tag (#588)", () => {
    assert.deepEqual(
      [...release, ...tagScript].filter((line) => /DELETE|PATCH|--force/.test(line)),
      [],
    );
  });

  it("puts no expression inside a run: script, where free-text notes could become shell", () => {
    let indent = -1;
    for (const line of release) {
      if (indent >= 0) {
        if (line.trim() !== "" && line.search(/\S/) <= indent) indent = -1;
        else assert.ok(!line.includes("${{"), `expression inside run: ${line.trim()}`);
      }
      assert.doesNotMatch(line, /^\s*(- )?run:.*\$\{\{/);
      if (/^\s*run: [|>]-?$/.test(line)) indent = line.search(/\S/);
    }
  });
});

describe("CI workflow", () => {
  const ci = read("ci.yml");
  const required: string[] = JSON.parse(
    readFileSync(path.join(repoRoot, ".github", "rulesets", "main.json"), "utf8"),
  )
    .rules.filter((r: { type: string }) => r.type === "required_status_checks")
    .flatMap((r: { parameters: { required_status_checks: { context: string }[] } }) =>
      r.parameters.required_status_checks.map((c) => c.context),
    );
  const jobsOf = (lines: string[]) =>
    new Map(
      childrenOf(lines, "jobs").map((key) => [
        lines[lines.indexOf(`  ${key}:`) + 1].replace(/^ {4}name: /, ""),
        job(lines, key),
      ]),
    );
  const jobs = jobsOf(ci);
  const closing = read("closing-references.yml");

  it("has one job for every check a pull request needs", () => {
    assert.ok(required.length > 1);
    const names = readdirSync(workflows).flatMap((file) => [...jobsOf(read(file)).keys()]);
    for (const name of required) assert.equal(names.filter((other) => other === name).length, 1, name);
  });

  // GitHub takes a skipped required check for a green one, and the newest result on a commit counts. So
  // a run started by hand on a pull request's branch must run every required check it has a job for.
  it("skips a required check only when main's look for a tested tree says so, never in a run by hand", () => {
    assert.ok(childrenOf(ci, "on").includes("workflow_dispatch"));
    const here = required.filter((name) => jobs.has(name));
    assert.deepEqual(
      required.filter((name) => !jobs.has(name)),
      ["Closing reference check"],
    );
    for (const name of here) {
      assert.ok(
        jobs.get(name)?.includes("needs: [tree] if: ${{ !cancelled() && needs.tree.outputs.tested != 'true' }} runs-on:"),
        name,
      );
    }
    const tree = jobs.get("Tested tree") ?? "";
    assert.ok(tree.includes("tested: ${{ steps.find.outputs.tested }}"));
    assert.ok(tree.includes("id: find if: github.event_name == 'push' && github.ref == 'refs/heads/main' env:"));
  });

  it("checks closing references on every pull request and in no other run (#612)", () => {
    const start = closing.indexOf("on:");
    assert.deepEqual(
      closing.slice(start, closing.indexOf("permissions:")).filter((line) => line.trim() !== ""),
      ["on:", "  pull_request:"],
    );
    const check = jobsOf(closing).get("Closing reference check") ?? "";
    assert.ok(check.includes("run: ./scripts/check-closing-references.sh"));
    assert.doesNotMatch(check, /\b(if|needs|continue-on-error):/);
  });

  it("does not run for a tag", () => {
    assert.ok(!ci.some((line) => /^\s*tags:/.test(line)));
  });

  it("only the release workflow may write a package, a tag or a Release", () => {
    for (const file of readdirSync(workflows).filter((name) => name !== "release.yml")) {
      assert.doesNotMatch(read(file).join("\n"), /packages: write|contents: write|push: true|push=true/, file);
    }
  });
});
