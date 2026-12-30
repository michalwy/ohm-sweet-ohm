import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { z } from "zod";

import { describeError, heldToForm } from "../../src/server/telemetry/errorReport";

/** What a report says of an error, and that nothing somebody typed is in it (#657, ADR 0054). */

const ROOT = "/app";
const TYPED = "Jan Kowalski 100n";

function withStack(error: Error, calls: string[], head = `${error.name}: ${error.message}`) {
  error.stack = [head, ...calls.map((call) => `    at ${call}`)].join("\n");
  return error;
}

function thrownBy(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }

  return assert.fail("it should have thrown");
}

describe("the description of an error", () => {
  test("type and code are held to a form", () => {
    assert.equal(heldToForm("PrismaClientKnownRequestError"), "PrismaClientKnownRequestError");
    assert.equal(heldToForm("P2002"), "P2002");
    for (const text of [TYPED, "a@b", "ż", "", "x".repeat(61), 12, null, undefined, { toString: () => "x" }]) {
      assert.equal(heldToForm(text), "other");
    }

    const error = Object.assign(new Error("x"), { name: TYPED, code: `/w/${TYPED}` });
    const [described] = describeError(error, ROOT);

    assert.equal(described.type, "other");
    assert.equal(described.code, "other");
    assert.ok(!JSON.stringify(described).includes("Kowalski"));
  });

  test("a message goes only when the whole of it is on the list", () => {
    assert.equal(describeError(new TypeError("fetch failed"), ROOT)[0].message, "fetch failed");
    assert.equal(describeError(new TypeError(`fetch failed ${TYPED}`), ROOT)[0].message, null);
  });

  test("real errors of input validation and of a parser that quotes its input give nothing away", () => {
    const parser = thrownBy(() => JSON.parse(`${TYPED} {`));
    const validation = thrownBy(() => z.strictObject({ name: z.enum(["a"]) }).parse({ name: "b", [TYPED]: 1 }));
    const number = thrownBy(() => BigInt(TYPED));

    assert.ok(parser.message.includes("Kowalski") || parser.message.includes("Jan"), "the parser quotes its input");
    assert.ok(validation.message.includes("Kowalski"), "the validation quotes its input");

    for (const error of [parser, validation, number, new Error("outer", { cause: parser })]) {
      const report = JSON.stringify(describeError(error, process.cwd()));

      assert.ok(!/Jan|Kowalski|100n/.test(report), report);
    }

    assert.equal(describeError(parser, ROOT)[0].type, "SyntaxError");
  });

  test("the places are the calls in our own code, from the innermost", () => {
    const error = withStack(new TypeError("x"), [
      "readPart (/app/src/server/parts/getParts.ts:10:5)",
      "Object.parse (/app/node_modules/.pnpm/zod/index.js:1:2)",
      "async Module.POST (/app/.next/server/chunks/[root-of-the-server]__a1._.js:2:300)",
      "file:///app/scripts/worker.ts:7:1",
      "/app/src/generated/prisma/client.ts:1:1",
      "process.processTicksAndRejections (node:internal/process/task_queues:104:5)",
      "secret (/home/jan/src/secret.ts:1:1)",
      `Object.${TYPED} (/app/src/a.ts:3:4)`
    ]);

    assert.deepEqual(describeError(error, ROOT)[0].places, [
      { file: "src/server/parts/getParts.ts", line: 10, column: 5, function: "readPart" },
      { file: ".next/server/chunks/[root-of-the-server]__a1._.js", line: 2, column: 300, function: "async Module.POST" },
      { file: "scripts/worker.ts", line: 7, column: 1 },
      { file: "src/a.ts", line: 3, column: 4 }
    ]);
  });

  test("lines of the message that look like calls are never taken for places", () => {
    const typed = "x\n    at Kowalski (/app/src/kowalski.ts:1:1)";
    const real = "run (/app/src/real.ts:1:1)";

    const plain = withStack(new Error(typed), [real]);
    assert.deepEqual(describeError(plain, ROOT)[0].places.map((place) => place.file), ["src/real.ts"]);

    // The message was changed after the stack was made: the old one is still in it.
    const changed = withStack(new Error(typed), [real]);
    changed.message = "something else";
    assert.deepEqual(describeError(changed, ROOT)[0].places, []);

    // A name set by hand does not change the head of the stack.
    const renamed = withStack(new Error("y"), [real]);
    renamed.name = TYPED;
    assert.deepEqual(describeError(renamed, ROOT)[0].places.map((place) => place.file), ["src/real.ts"]);
    assert.equal(describeError(renamed, ROOT)[0].type, "other");

    const empty = withStack(new Error(""), [real], "Error");
    assert.equal(describeError(empty, ROOT)[0].places.length, 1);

    const inName = Object.assign(new Error(""), { name: typed });
    withStack(inName, [real], typed);
    assert.deepEqual(describeError(inName, ROOT)[0].places, []);
  });

  test("the causes follow, three at most, also when they go round", () => {
    const chain = [1, 2, 3, 4, 5].reduce<Error | undefined>((cause) => new Error("x", { cause }), undefined);
    assert.equal(describeError(chain, ROOT).length, 4);

    const round = new Error("a");
    round.cause = new RangeError("b", { cause: round });
    assert.deepEqual(describeError(round, ROOT).map((one) => one.type), ["Error", "RangeError"]);
  });

  test("something thrown that is no error says only that", () => {
    assert.deepEqual(describeError(TYPED, ROOT), [{ type: "other", code: null, message: null, places: [] }]);
    assert.deepEqual(describeError(new Error("x", { cause: TYPED }), ROOT).length, 1);
  });
});
