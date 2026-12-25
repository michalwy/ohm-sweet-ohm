import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";

import {
  SIDEBAR_COLLAPSE_SCRIPT,
  SIDEBAR_COLLAPSED_CLASS,
  SIDEBAR_COLLAPSED_VALUE,
  SIDEBAR_STORAGE_KEY
} from "../../src/app/sidebar-collapse";

/** The script in <head> that puts the remembered state on the page before it is painted (#76). */
function classesAfterScript(getItem: (key: string) => string | null) {
  const classes: string[] = [];

  runInNewContext(SIDEBAR_COLLAPSE_SCRIPT, {
    document: { documentElement: { classList: { add: (name: string) => classes.push(name) } } },
    localStorage: { getItem }
  });

  return classes;
}

describe("the remembered state of the sidebar", () => {
  test("a sidebar that was collapsed opens collapsed", () => {
    assert.deepEqual(
      classesAfterScript((key) => (key === SIDEBAR_STORAGE_KEY ? SIDEBAR_COLLAPSED_VALUE : null)),
      [SIDEBAR_COLLAPSED_CLASS]
    );
  });

  test("anything else opens expanded", () => {
    assert.deepEqual(classesAfterScript(() => null), []);
    assert.deepEqual(classesAfterScript(() => "expanded"), []);
  });

  test("a browser that refuses the storage opens expanded, without an error", () => {
    assert.deepEqual(
      classesAfterScript(() => {
        throw new Error("SecurityError");
      }),
      []
    );
  });
});
