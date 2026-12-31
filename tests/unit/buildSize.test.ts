import assert from "node:assert/strict";
import { test } from "node:test";

import { isBuildTooLarge } from "../../src/lib/buildSize";

test("a unit has at most 10,000 designators, all units of a build together 50,000", () => {
  assert.equal(isBuildTooLarge([4_096, 4_096, 1_808], 5), false);
  assert.equal(isBuildTooLarge([4_096, 4_096, 1_808], 6), true);
  assert.equal(isBuildTooLarge([5_000, 5_000, 1], 1), true);

  assert.equal(isBuildTooLarge([200], 250), false);
  assert.equal(isBuildTooLarge([200], 251), true);
  assert.equal(isBuildTooLarge([1], 50_000), false);
  assert.equal(isBuildTooLarge([1], 50_001), true);
});
