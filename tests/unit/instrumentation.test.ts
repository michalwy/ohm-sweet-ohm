import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";

/**
 * Next.js runs one instrumentation file, and takes the one at the root over `src/instrumentation.ts`
 * without a word. There were both until #657, so a production build never checked its settings as it started.
 */
test("the only instrumentation file is src/instrumentation.ts", () => {
  const found = [".", "src"].flatMap((folder) =>
    readdirSync(folder)
      .filter((file) => file.startsWith("instrumentation."))
      .map((file) => `${folder}/${file}`)
  );

  assert.deepEqual(found, ["src/instrumentation.ts"]);
});
