import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { inspect } from "node:util";

import type { Prisma } from "../../src/generated/prisma/client";
import { prisma as app, readWorkspace, workspaceDb } from "../../src/server/db/prisma";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/**
 * What the app's handles throw when a query fails unexpectedly carries no value of the call or of a
 * row (#646), whoever logs it; `tests/unit/valueFreeErrors.test.ts` has the shapes. Here the errors
 * are the real ones of the installed Prisma and PostgreSQL, so an update that changes their form
 * and lets a value through fails.
 */

const VALUE = "VALUE-OF-THE-CALL";

async function failure(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }

  return assert.fail("the query should have failed");
}

function assertValueFree(error: Error, kept: RegExp[]) {
  // Deeper than any log prints it.
  const printed = inspect(error, { depth: null, showHidden: true });

  assert.ok(!printed.includes(VALUE), printed);
  assert.match(error.stack ?? "", /\n\s+at /, "the frames of the stack stay");
  for (const part of kept) {
    assert.match(printed, part);
  }
}

/** Failing calls on one client, each with the value somewhere in it, and what must still be said. */
function failingCalls(workspaceId: string) {
  const unit = { workspaceId, name: VALUE, normalizedName: VALUE, symbol: VALUE, allowsFraction: false };

  return {
    "a call Prisma refuses": {
      run: (db: Prisma.TransactionClient) => db.unit.create({ data: { ...unit, bogus: 1 } as never }),
      kept: [/PrismaClientValidationError/, /unit\.create\(\)/, /Unknown argument `bogus`/]
    },
    "a value of the wrong type": {
      run: (db: Prisma.TransactionClient) => db.unit.create({ data: { ...unit, allowsFraction: VALUE } as never }),
      kept: [/PrismaClientValidationError/, /Argument `allowsFraction`/]
    },
    "a value the database cannot read": {
      run: (db: Prisma.TransactionClient) => db.$queryRaw`SELECT ${VALUE}::uuid`,
      kept: [/P2010/, /22P02/]
    }
  };
}

describe("a failed query's error without the values of the call (#646)", () => {
  test("straight on a handle, in a transaction and in a shared read", async () => {
    const { workspace } = await createApiTestWorkspace("value-free");

    for (const [name, { run, kept }] of Object.entries(failingCalls(workspace.id))) {
      const db = workspaceDb(workspace.id);

      for (const [where, error] of [
        ["on the handle", await failure(() => run(db))],
        ["in a transaction", await failure(() => db.$transaction((tx) => run(tx)))],
        ["in a shared read", await failure(() => readWorkspace(workspace.id, (tx) => run(tx)))]
      ] as const) {
        try {
          assertValueFree(error, kept);
        } catch (problem) {
          throw new Error(`${name}, ${where}`, { cause: problem });
        }
      }
    }
  });

  test("the instance's own tables: a taken address keeps its code and constraint", async () => {
    const email = `${VALUE}-${uniqueSuffix()}@example.test`;
    await prisma.user.create({ data: { name: VALUE, email } });
    const error = await failure(() => app.user.create({ data: { name: VALUE, email } }));

    assertValueFree(error, [/P2002/, /User_email_key/]);
  });

  test("a rule of the database without a code of its own: the constraint stays, the row goes", async () => {
    const table = `value_free_${uniqueSuffix().replace(/\W/g, "_")}`;
    await prisma.$executeRawUnsafe(`CREATE TABLE "${table}" (name text CONSTRAINT "${table}_rule" CHECK (name = ''))`);

    try {
      const error = await failure(() => prisma.$executeRawUnsafe(`INSERT INTO "${table}" VALUES ($1)`, VALUE));

      assertValueFree(error, [/23514/, new RegExp(`${table}_rule`)]);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TABLE "${table}"`);
    }
  });
});
