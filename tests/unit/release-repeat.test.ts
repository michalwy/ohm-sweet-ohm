import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// A job of a release can die at any step, and repeating the failed jobs has to finish the release
// (docs/agents/release-versioning.md § When a release fails). A release cannot be rehearsed, so the steps of
// `release.yml` that write something run here as they stand there, against a stand-in for GitHub and
// the registry that remembers (`release-stand-in/`). The machine is lost before or after each write,
// and the jobs are repeated from the one that failed, on their own or after a newer release.

const root = fileURLToPath(new URL("../..", import.meta.url));
const standIn = fileURLToPath(new URL("release-stand-in", import.meta.url));
// The jobs that write something, in their order. What the jobs before them hand over is the digests.
const JOBS = ["publish-image", "release"];
// Four image tags, the tag's object, the tag, the Release.
const WRITES = 7;

type Release = { version: string; commit: string; built: string[] };
const OLD: Release = { version: "1.2.3", commit: "a".repeat(40), built: ["1".repeat(64), "2".repeat(64)] };
const NEW: Release = { version: "1.2.4", commit: "b".repeat(40), built: ["3".repeat(64), "4".repeat(64)] };
const WHOLE = {
  tags: { "v1.2.3": OLD.commit },
  releases: ["v1.2.3"],
  latest: "v1.2.3",
  images: { "1.2": "sha256:amd1-arm1", "1.2.3": "sha256:amd1-arm1", latest: "sha256:amd1-arm1", "sha-aaaaaaa": "sha256:amd1-arm1" },
};

/** The steps of a job, as bash gets them. There is no YAML parser among the dependencies. */
function stepsOf(key: string) {
  const lines = readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8").split("\n");
  const start = lines.indexOf(`  ${key}:`);
  assert.notEqual(start, -1, `no job ${key}`);
  const length = lines.slice(start + 1).findIndex((line) => /^ {0,2}\S/.test(line));
  const job = lines.slice(start + 1, length === -1 ? undefined : start + 1 + length).join("\n");
  const steps = job.split(/^ {6}- /m).slice(1);
  return steps.flatMap((step) => {
    const [, folded, block, line] = /^ {8}run: (?:(?:\||(>-))\n((?: {10}.*\n|\n)+)|(.+))/m.exec(`${step}\n`) ?? [];
    const script = line ?? block?.replace(/^ {10}/gm, "");
    if (script === undefined) return [];
    return [folded ? script.trim().replace(/\n/g, " ") : script];
  });
}

const steps = new Map(JOBS.map((key) => [key, stepsOf(key)]));
let dir: string;

before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "release-repeat-"));
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** GitHub and the registry once both releases are built and checked: images without a name. */
function newWorld() {
  const world = mkdtempSync(path.join(dir, "world-"));
  for (const name of ["tags", "objects", "releases", "images", "blobs"]) mkdirSync(path.join(world, name));
  [OLD, NEW].forEach(({ built }, release) => {
    ["amd", "arm"].forEach((architecture, index) => {
      const image = {
        digest: `sha256:${architecture}${release + 1}`,
        platform: { os: "linux", architecture: `${architecture}64` },
      };
      writeFileSync(path.join(world, "blobs", built[index]), JSON.stringify({ manifests: [image] }));
    });
  });
  return world;
}

const contents = (directory: string) =>
  Object.fromEntries(
    readdirSync(directory).map((name) => [name, readFileSync(path.join(directory, name), "utf8").trim()]),
  );

/** What anybody sees of it. An object that no tag names is seen by nobody. */
function state(world: string) {
  const objects = contents(path.join(world, "objects"));
  const tags = Object.entries(contents(path.join(world, "tags"))).map(([tag, object]) => [tag, objects[object]]);
  const read = (name: string) =>
    existsSync(path.join(world, name)) ? readFileSync(path.join(world, name), "utf8").trim() : undefined;
  return {
    tags: Object.fromEntries(tags),
    releases: Object.keys(contents(path.join(world, "releases"))),
    latest: read("latest"),
    images: contents(path.join(world, "images")),
  };
}

const bash = (script: string, env: NodeJS.ProcessEnv) =>
  new Promise<{ ok: boolean; err: string }>((resolve) => {
    execFile("bash", ["-e", "-c", script], { cwd: root, timeout: 30_000, env }, (error, _, err) =>
      resolve({ ok: error === null, err }),
    );
  });

/** Runs the jobs from `first` on, and says which one failed and why. */
async function attempt(world: string, release: Release, first?: string, lose = "") {
  writeFileSync(path.join(world, "writes"), "0");
  rmSync(path.join(world, "lost"), { force: true });
  for (const key of JOBS.slice(first ? JOBS.indexOf(first) : 0)) {
    const temp = mkdtempSync(path.join(dir, "machine-"));
    mkdirSync(path.join(temp, "digests"));
    for (const digest of release.built) writeFileSync(path.join(temp, "digests", digest), "");
    for (const script of steps.get(key) ?? []) {
      const { ok, err } = await bash(script, {
        PATH: `${standIn}${path.delimiter}${process.env.PATH ?? ""}`,
        HOME: temp,
        NODE_ENV: "test",
        WORLD: world,
        LOSE: lose,
        R: "R",
        RUNNER_TEMP: temp,
        GITHUB_SHA: release.commit,
        VERSION: release.version,
        NOTES: "What changed",
        PREVIOUS: "v1.2.2",
        IMAGE_NAME: "ghcr.io/owner/app",
      });
      assert.doesNotMatch(err, /stand-in: unexpected/);
      if (!ok) return { failed: key, err };
    }
  }
  return { failed: undefined, err: "" };
}

// Each has a world of its own, so several run at once.
describe("a release", { concurrency: 4 }, () => {
  it("runs through, and writes as often as this file thinks", async () => {
    const world = newWorld();
    const r = await attempt(world, OLD);
    assert.equal(r.failed, undefined, r.err);
    assert.equal(readFileSync(path.join(world, "writes"), "utf8").trim(), String(WRITES));
    assert.deepEqual(state(world), WHOLE);
  });

  for (const lost of Array.from({ length: WRITES }, (_, n) => [`before ${n + 1}`, `after ${n + 1}`]).flat()) {
    it(`ends the same when the machine is lost ${lost} and the failed jobs are repeated`, async () => {
      const world = newWorld();
      const { failed } = await attempt(world, OLD, undefined, lost);
      assert.ok(failed);
      const r = await attempt(world, OLD, failed);
      assert.equal(r.failed, undefined, r.err);
      assert.deepEqual(state(world), WHOLE);
    });

    it(`moves nothing back when it is lost ${lost} and repeated after a newer release`, async () => {
      const world = newWorld();
      const { failed } = await attempt(world, OLD, undefined, lost);
      assert.ok(failed);
      const newer = await attempt(world, NEW);
      assert.equal(newer.failed, undefined, newer.err);
      const before = state(world);
      assert.equal(before.latest, "v1.2.4");
      const r = await attempt(world, OLD, failed);
      if (before.releases.includes("v1.2.3")) {
        // It was finished and only the machine did not live to say so.
        assert.equal(r.failed, undefined, r.err);
      } else {
        assert.equal(r.failed, failed);
        assert.match(r.err, /v1\.2\.4 is published, and v1\.2\.3 is older/);
      }
      assert.deepEqual(state(world), before);
    });
  }
});

// GitHub allows a repeat for 30 days (docs/agents/release-versioning.md § When a release fails).
it("the digests are kept as long as a job can be repeated", () => {
  const workflow = readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
  const kept = [...workflow.matchAll(/^ *retention-days: (\d+)$/gm)].map((match) => Number(match[1]));
  assert.deepEqual(kept, [30]);
});
