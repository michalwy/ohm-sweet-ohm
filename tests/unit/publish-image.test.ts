import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// `scripts/ci/publish-image.sh` gives the images a release has checked their version (#606). It runs
// here with `docker` replaced by a stub that knows two built images and what the registry says after
// they are joined.

const script = fileURLToPath(new URL("../../scripts/ci/publish-image.sh", import.meta.url));
const AMD = "a".repeat(64);
const ARM = "b".repeat(64);

const STUB = `#!/usr/bin/env bash
echo "$*" >> "$REPO/calls"
case "$*" in
  "buildx imagetools create "*) ;;
  "buildx imagetools inspect --raw img@sha256:"*) cat "$REPO/\${5#img@sha256:}" ;;
  "buildx imagetools inspect --raw img:1.2.3") cat "$REPO/list" ;;
  "buildx imagetools inspect --format {{.Manifest.Digest}} img:latest") cat "$REPO/latest" ;;
  "buildx imagetools inspect --format {{.Manifest.Digest}} img:"*) echo sha256:list ;;
  *) echo "stub: unexpected call: $*" >&2; exit 97 ;;
esac
`;

let dir: string;

before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "publish-image-"));
  writeFileSync(path.join(dir, "docker"), STUB);
  chmodSync(path.join(dir, "docker"), 0o755);
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

const image = (architecture: string, digest: string) => ({ digest, platform: { os: "linux", architecture } });
const attestation = { digest: "sha256:note", platform: { os: "unknown", architecture: "unknown" } };
const index = (...manifests: object[]) => JSON.stringify({ manifests: [...manifests, attestation] });
const amd = image("amd64", "sha256:amd");
const arm = image("arm64", "sha256:arm");

function run(files: Record<string, string> = {}, digests = [AMD, ARM]) {
  const repo = mkdtempSync(path.join(dir, "repo-"));
  mkdirSync(path.join(repo, "digests"));
  for (const digest of digests) writeFileSync(path.join(repo, "digests", digest), "");
  const all = { [AMD]: index(amd), [ARM]: index(arm), list: index(arm, amd), latest: "sha256:list", ...files };
  for (const [name, content] of Object.entries(all)) writeFileSync(path.join(repo, name), content);
  const result = spawnSync("bash", [script, "img", path.join(repo, "digests"), "1.2.3", "latest"], {
    encoding: "utf8",
    timeout: 30_000,
    env: { PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`, HOME: dir, NODE_ENV: "test", REPO: repo },
  });
  assert.doesNotMatch(result.stderr, /unexpected call/);
  const calls = existsSync(path.join(repo, "calls")) ? readFileSync(path.join(repo, "calls"), "utf8") : "";
  return { status: result.status, out: result.stdout, err: result.stderr, created: /imagetools create/.test(calls), calls };
}

describe("publish-image.sh", () => {
  it("joins the two images under every tag", () => {
    const r = run();
    assert.equal(r.status, 0, r.err);
    assert.ok(r.calls.includes(`imagetools create --tag img:1.2.3 --tag img:latest img@sha256:${AMD} img@sha256:${ARM}\n`));
  });

  for (const [what, r] of Object.entries({
    "one architecture is missing": () => run({}, [AMD]),
    "a file is not named by a digest": () => run({}, [AMD, "notes.txt"]),
    "both are of the same architecture": () => run({ [ARM]: index(image("amd64", "sha256:other")) }),
  })) {
    it(`publishes nothing when ${what}`, () => {
      const result = r();
      assert.equal(result.status, 1);
      assert.equal(result.created, false);
    });
  }

  it("fails when the published list holds another image than the checked one", () => {
    const r = run({ list: index(arm, image("amd64", "sha256:other")) });
    assert.equal(r.status, 1);
    assert.match(r.err, /not made of the images that were checked/);
  });

  it("fails when a tag names another list", () => {
    const r = run({ latest: "sha256:older" });
    assert.equal(r.status, 1);
    assert.match(r.err, /img:latest is sha256:older/);
  });
});
