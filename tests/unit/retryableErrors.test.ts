import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { toActionErrorCode } from "../../src/server/actionErrors";
import { errorStatusForCode } from "../../src/server/api/errorStatus";
import {
  CONCURRENT_CHANGE_TRY_AGAIN,
  retryableErrorCode,
  toRetryableError
} from "../../src/server/db/retryableErrors";

/** A request the database aborted as overlapping another answers a "try again" code (#463). */

describe("retryable database errors", () => {
  test("a deadlock or serialization failure, however Prisma wraps it, is the try-again code", () => {
    const shapes: unknown[] = [
      { name: "DriverAdapterError", message: "deadlock detected", cause: { kind: "postgres", code: "40P01" } },
      { name: "DriverAdapterError", cause: { originalCode: "40001", originalMessage: "could not serialize access due to concurrent update" } },
      { code: "P2010", meta: { driverAdapterError: { cause: { code: "40P01" } } } },
      { code: "P2034", message: "Transaction failed due to a write conflict or a deadlock. Please retry your transaction" },
      new Error("ERROR: deadlock detected")
    ];
    for (const shape of shapes) {
      assert.equal(retryableErrorCode(shape), CONCURRENT_CHANGE_TRY_AGAIN, JSON.stringify(shape));
      assert.equal((toRetryableError(shape) as Error).message, CONCURRENT_CHANGE_TRY_AGAIN);
      assert.equal(toActionErrorCode(shape, "fallback"), CONCURRENT_CHANGE_TRY_AGAIN);
    }
  });

  test("other errors pass through unchanged", () => {
    const other = new Error("order-not-in-draft");
    assert.equal(retryableErrorCode(other), null);
    assert.equal(toRetryableError(other), other);
    assert.equal(retryableErrorCode({ cause: { code: "23505" } }), null);
    assert.equal(retryableErrorCode("deadlock detected"), null);
  });

  test("it is a conflict over REST", () => {
    assert.equal(errorStatusForCode(CONCURRENT_CHANGE_TRY_AGAIN), 409);
  });
});
