import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { inspect } from "node:util";

import { TEXT_LEFT_OUT, withoutCallValues } from "../../src/server/db/valueFreeErrors";

/**
 * A failed query's error is logged as it is, so it carries no value of the call or of a row (#646),
 * and still says what failed and where. The shapes are those of Prisma 7 with `@prisma/adapter-pg`;
 * `tests/integration/value-free-errors.test.ts` makes the real ones.
 */

const VALUE = "a value nobody should read";

function named(name: string, message: string, fields: object = {}) {
  const error = new Error(message);
  error.name = name;
  // As in the libraries: the name is there when the stack is written.
  error.stack = `${name}: ${message}\n    at place (/app/src/server/place.ts:1:2)\n    at caller (/app/src/server/caller.ts:3:4)`;
  return Object.assign(error, fields);
}

const databaseError = (sqlState: string, message: string, fields: object = {}) =>
  named("DriverAdapterError", message, {
    cause: { originalCode: sqlState, originalMessage: message, kind: "postgres", code: sqlState, message, ...fields }
  });

/** Everything a log can print of an error, however deep. */
const printed = (error: unknown) => inspect(error, { depth: null, showHidden: true });

function assertCleaned(error: Error, kept: string[]) {
  const before = error;
  assert.ok(printed(error).includes(VALUE), "the case holds the value to begin with");

  const cleaned = withoutCallValues(error);

  assert.equal(cleaned, before, "the same object, so instanceof and code still work");
  const text = printed(cleaned);
  assert.ok(!text.includes(VALUE), text);
  assert.ok(!String(cleaned).includes(VALUE));
  for (const part of [...kept, "at place (/app/src/server/place.ts:1:2)", "at caller (/app/src/server/caller.ts:3:4)"]) {
    assert.ok(text.includes(part), `${part} is missing in ${text}`);
  }
}

describe("a failed query's error without the values of the call (#646)", () => {
  test("a call Prisma refuses: the operation and the argument stay", () => {
    for (const [line, kept] of [
      ["Unknown argument `bogus`. Available options are marked with ?.", "Unknown argument `bogus`"],
      [`Invalid value for argument \`name\`: ${VALUE}. Expected String.`, "Invalid value for argument `name`"],
      ["Argument `slug` is missing.", "Argument `slug`"]
    ]) {
      assertCleaned(
        named(
          "PrismaClientValidationError",
          `\nInvalid \`prisma.part.create()\` invocation:\n\n{\n  data: {\n    name: "${VALUE}"\n  }\n}\n\n${line}`,
          { clientVersion: "7" }
        ),
        ["PrismaClientValidationError", "Invalid `prisma.part.create()` invocation", kept]
      );
    }
  });

  test("a last line of another form is left out", () => {
    assertCleaned(
      named("PrismaClientValidationError", `\nInvalid \`prisma.part.create()\` invocation:\n\n{ name: "x" }\n\nSomething about ${VALUE}`),
      ["Invalid `prisma.part.create()` invocation", TEXT_LEFT_OUT]
    );
  });

  test("a raw query's failure: both codes stay", () => {
    const text = `invalid input syntax for type uuid: "${VALUE}"`;

    assertCleaned(
      named(
        "PrismaClientKnownRequestError",
        `\nInvalid \`prisma.$queryRaw()\` invocation:\n\n\nRaw query failed. Code: \`22P02\`. Message: \`${text}\``,
        {
          code: "P2010",
          meta: { code: "22P02", message: text, driverAdapterError: databaseError("22P02", text, { kind: "InvalidInputValue" }) }
        }
      ),
      ["Invalid `prisma.$queryRaw()` invocation", "P2010", "SQLSTATE 22P02", "InvalidInputValue"]
    );
  });

  test("a database error Prisma wraps: a message that names only objects stays, Prisma's text around it goes", () => {
    const text = 'new row violates row-level security policy for table "Unit"';

    assertCleaned(
      named("PrismaClientKnownRequestError", `\nInvalid \`prisma.unit.create()\` invocation:\n\n\n${text} ${VALUE}`, {
        code: "P2039",
        meta: { modelName: "Unit", driverAdapterError: databaseError("42501", text, { detail: VALUE }) }
      }),
      ["Invalid `prisma.unit.create()` invocation", "P2039", "SQLSTATE 42501", text]
    );
  });

  test("a code that is not known to be free of values loses its text", () => {
    assertCleaned(
      named("PrismaClientKnownRequestError", `\nInvalid \`prisma.part.update()\` invocation:\n\n\n${VALUE}`, {
        code: "P2999",
        meta: { modelName: "Part", field_value: VALUE, later: { nested: VALUE } }
      }),
      ["Invalid `prisma.part.update()` invocation", "P2999", "modelName: 'Part'"]
    );
  });

  test("an error Prisma does not know loses its text", () => {
    assertCleaned(named("PrismaClientUnknownRequestError", `\nInvalid \`prisma.part.update()\` invocation:\n\n\n${VALUE}`), [
      "PrismaClientUnknownRequestError",
      "Invalid `prisma.part.update()` invocation"
    ]);
  });

  test("the database's own error: the row in its detail and hint goes, the constraint stays", () => {
    assertCleaned(
      databaseError("23514", 'new row for relation "Part" violates check constraint "Part_rule"', {
        detail: `Failing row contains (${VALUE}).`,
        hint: VALUE,
        severity: "ERROR"
      }),
      ["DriverAdapterError", "23514", 'violates check constraint "Part_rule"']
    );
    assertCleaned(databaseError("22001", `value too long: ${VALUE}`), ["DriverAdapterError", "SQLSTATE 22001"]);
    assertCleaned(databaseError("P0001", VALUE), ["SQLSTATE P0001"]);
  });

  test("a value that looks like a frame of the stack goes with the text", () => {
    const text = `invalid input: "x\n    at ${VALUE}"`;

    assertCleaned(databaseError("22P02", text), ["SQLSTATE 22P02"]);
  });

  test("a unique or foreign-key violation keeps what the callers read", () => {
    for (const code of ["P2002", "P2003"]) {
      const message = "\nInvalid `prisma.user.create()` invocation:\n\n\nConstraint failed on the constraint: `User_email_key`";
      const meta = {
        modelName: "User",
        target: ["email"],
        driverAdapterError: databaseError("23505", 'duplicate key value violates unique constraint "User_email_key"', {
          detail: `Key (email)=(${VALUE}) already exists.`,
          constraint: { index: "User_email_key" }
        })
      };
      const error = named("PrismaClientKnownRequestError", message, { code, meta });

      assertCleaned(error, [code, "User_email_key", "23505"]);
      assert.equal(error.message, message);
      assert.deepEqual(meta.target, ["email"]);
    }
  });

  test("anything else is left as it is", () => {
    for (const error of [
      new Error("part-not-found"),
      named("DriverAdapterError", "Can't reach database server", { cause: { kind: "DatabaseNotReachable", host: "db", port: 5432 } }),
      named("PrismaClientInitializationError", "Can't reach database server at `db:5432`")
    ]) {
      const before = printed(error);
      assert.equal(printed(withoutCallValues(error)), before);
    }
    assert.equal(withoutCallValues("text"), "text");
    assert.equal(withoutCallValues(null), null);
  });
});
