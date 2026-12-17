import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  ACCOUNT_RESTORE_DAYS,
  accountPurgeCutoff,
  accountPurgeDate,
  accountState,
  matchesAccountFilter
} from "../../src/server/admin/accountDeletionPolicy";

/** The rules of an account's soft deletion (#513). */
describe("account deletion policy (#513)", () => {
  test("a deleted account is purged 30 days after its deletion", () => {
    const deletedAt = new Date("2026-12-17T10:00:00Z");

    assert.equal(ACCOUNT_RESTORE_DAYS, 30);
    assert.equal(accountPurgeDate(deletedAt).toISOString(), "2027-01-16T10:00:00.000Z");
    assert.equal(accountPurgeCutoff(new Date("2027-01-16T10:00:00Z")).toISOString(), deletedAt.toISOString());
  });

  test("the state follows the two marks", () => {
    const at = new Date();

    assert.equal(accountState({ deletedAt: null, purgeStartedAt: null }), "active");
    assert.equal(accountState({ deletedAt: at, purgeStartedAt: null }), "deleted");
    assert.equal(accountState({ deletedAt: at, purgeStartedAt: at }), "purging");
  });

  test("the deleted filter covers purging accounts", () => {
    assert.equal(matchesAccountFilter("active", "active"), true);
    assert.equal(matchesAccountFilter("deleted", "active"), false);
    assert.equal(matchesAccountFilter("purging", "deleted"), true);
    assert.equal(matchesAccountFilter("active", "deleted"), false);
    assert.equal(matchesAccountFilter("purging", "all"), true);
  });
});
