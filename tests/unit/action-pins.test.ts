import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Every action is pinned to a full commit (#588): a tag can be moved by whoever publishes the
// action, a commit cannot. The version in the comment is what Renovate and a reader go by
// (docs/agents/dependency-review.md).

const workflows = fileURLToPath(new URL("../../.github/workflows", import.meta.url));

describe("GitHub Actions pins", () => {
  for (const file of readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name))) {
    it(`${file} uses every action by commit, with its version behind it`, () => {
      const loose = readFileSync(path.join(workflows, file), "utf8")
        .split("\n")
        .filter((line) => /^\s*(- )?uses:/.test(line))
        .filter((line) => !/uses: (\.\/\S+|[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+)$/.test(line));
      assert.deepEqual(loose, []);
    });
  }
});
