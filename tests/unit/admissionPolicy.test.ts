import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { decideAdmission, refusalPageFor, ADMISSION_ERROR_CODES } from "../../src/server/auth/admissionPolicy";

const none = { hasPendingInvitation: false, hasValidGrant: false };

describe("decideAdmission (ADR 0045 § 4)", () => {
  test("a membership, an invitation or a grant lets a person in", () => {
    assert.deepEqual(decideAdmission({ emailVerified: true, row: { deleted: false, membershipCount: 1 }, ...none }), {
      admitted: true,
      ground: "membership"
    });
    assert.deepEqual(decideAdmission({ emailVerified: true, row: null, hasPendingInvitation: true, hasValidGrant: false }), {
      admitted: true,
      ground: "invitation"
    });
    assert.deepEqual(decideAdmission({ emailVerified: true, row: null, hasPendingInvitation: false, hasValidGrant: true }), {
      admitted: true,
      ground: "grant"
    });
  });

  test("anyone else is refused, a row without a membership included", () => {
    assert.deepEqual(decideAdmission({ emailVerified: true, row: null, ...none }), { admitted: false, reason: "no-access" });
    assert.deepEqual(decideAdmission({ emailVerified: true, row: { deleted: false, membershipCount: 0 }, ...none }), {
      admitted: false,
      reason: "no-access"
    });
  });

  test("an unverified email is refused before the grounds are looked at", () => {
    assert.deepEqual(
      decideAdmission({ emailVerified: false, row: { deleted: false, membershipCount: 3 }, hasPendingInvitation: true, hasValidGrant: true }),
      { admitted: false, reason: "email-not-verified" }
    );
  });

  test("a deleted row is refused whatever its grounds", () => {
    assert.deepEqual(
      decideAdmission({ emailVerified: true, row: { deleted: true, membershipCount: 2 }, hasPendingInvitation: true, hasValidGrant: true }),
      { admitted: false, reason: "no-access" }
    );
  });
});

describe("refusalPageFor", () => {
  test("each refusal has its page and anything else is a failed sign-in", () => {
    assert.equal(refusalPageFor(ADMISSION_ERROR_CODES["no-access"]), "no-access");
    assert.equal(refusalPageFor(ADMISSION_ERROR_CODES["email-not-verified"]), "email-not-verified");
    assert.equal(refusalPageFor("invalid_code"), "failed");
    assert.equal(refusalPageFor(undefined), "failed");
  });
});
