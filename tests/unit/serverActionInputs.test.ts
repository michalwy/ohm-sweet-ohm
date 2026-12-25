import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  findInputBreaks,
  formatInputRecord,
  readFormFields,
  readServerActionInputs,
  type InputRecord
} from "../support/serverActionInputs";

/**
 * A page opened before an update goes on calling the same actions (#676, ADR 0051), so an action's input
 * may only change in a way such a call can follow. The record is what `main` takes now.
 *
 * `OSO_UPDATE_ACTION_INPUTS=1 pnpm exec tsx --test tests/unit/serverActionInputs.test.ts` writes it
 * again. It refuses while an action has changed in another way.
 */

const RECORD = new URL("./records/server-action-inputs.json", import.meta.url);

const HOW_TO_CHANGE_AN_INPUT = `
A page opened before the update still calls these actions with the old input. Either
- make a new field optional, and leave what it stands for as it is when it is missing, or
- give the changed action a new name: the old call is then refused before anything runs.
docs/agents/architecture.md § "An open page outlives a release".`;

describe("server action inputs (#676)", () => {
  test("a call from a page of the release before can be followed", () => {
    const recorded = existsSync(RECORD) ? (JSON.parse(readFileSync(RECORD, "utf8")) as InputRecord) : {};
    const current = readServerActionInputs();

    assert.ok(Object.keys(current).length > 100, "the scan found too few actions");

    const breaks = Object.entries(recorded).flatMap(([key, shape]) =>
      key in current ? findInputBreaks(shape, current[key]).map((problem) => `${key} ${problem}`) : []
    );

    assert.deepEqual(breaks, [], HOW_TO_CHANGE_AN_INPUT);

    if (process.env.OSO_UPDATE_ACTION_INPUTS === "1") {
      writeFileSync(RECORD, formatInputRecord(current));
      return;
    }

    assert.equal(
      formatInputRecord(current),
      formatInputRecord(recorded),
      "The change is one an open page can follow. Write the record again with OSO_UPDATE_ACTION_INPUTS=1."
    );
  });

  test("what an open page can follow, and what it cannot", () => {
    const before = { "0": { id: "string", "note?": "string", state: ["|", '"A"', '"B"'] } };
    const breaks = (after: Record<string, unknown>) => findInputBreaks(before, { "0": after } as InputRecord);

    assert.deepEqual(breaks({ id: "string", "note?": "string", state: ["|", '"A"', '"B"', '"C"'], "extra?": "number" }), []);
    assert.deepEqual(breaks({ "id?": "string", "note?": ["|", "null", "string"], state: "string" }), []);
    assert.match(breaks({ ...before["0"], extra: "number" }).join(), /0\.extra: is new/);
    assert.match(breaks({ id: "string", state: "string" }).join(), /0\.note: is gone/);
    assert.match(breaks({ id: "number", "note?": "string", state: "string" }).join(), /0\.id: was string, is number/);
    assert.match(breaks({ id: "string", note: "string", state: "string" }).join(), /0\.note: could be left out/);
    assert.match(breaks({ id: "string", "note?": "string", state: '"A"' }).join(), /0\.state: was "B", is "A"/);
    assert.deepEqual(findInputBreaks({ "0": ["[]", { a: "string" }] }, { "0": ["[]", { a: "string", "b?": "string" }] }), []);
    assert.equal(findInputBreaks({ "0": ["[]", "string"] }, { "0": "string" }).length, 1);
  });

  test("a form's fields are read from the module; one it asks about first may be left out", () => {
    const source = `
      const id = getRequiredFormValue(formData, "id");
      const status = formData.has("status") ? getOptionalFormValue(formData, "status") : undefined;
      const all = formData.getAll("tag");`;

    assert.deepEqual(readFormFields(source), { id: "field", "status?": "field", tag: "field" });
  });
});
