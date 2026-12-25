import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  invitationRemovalCutoff,
  invitationState,
  isInvitationToken,
  joinPath,
  normalizeInvitationEmail,
  safeJoinPath,
  WORKSPACE_INVITATION_LIFETIME_DAYS
} from "../../src/server/members/invitationPolicy";

/** Workspace invitations (#58): the pure rules. */

const now = new Date("2026-12-18T12:00:00Z");
const later = new Date("2026-12-25T12:00:00Z");
const earlier = new Date("2026-12-11T12:00:00Z");
const token = "A".repeat(40) + "b-_";

describe("invitation state", () => {
  test("pending until it expires, unless answered or cancelled", () => {
    const base = { expiresAt: later, acceptedAt: null, declinedAt: null, cancelledAt: null };

    assert.equal(invitationState(base, now), "pending");
    assert.equal(invitationState({ ...base, expiresAt: now }, now), "expired");
    assert.equal(invitationState({ ...base, expiresAt: earlier }, now), "expired");
    assert.equal(invitationState({ ...base, acceptedAt: earlier }, now), "accepted");
    assert.equal(invitationState({ ...base, declinedAt: earlier }, now), "declined");
    assert.equal(invitationState({ ...base, cancelledAt: earlier }, now), "cancelled");
    // Used once: an accepted one is accepted even after it would have expired.
    assert.equal(invitationState({ ...base, expiresAt: earlier, acceptedAt: earlier }, now), "accepted");
  });

  test("lives 7 days, as a sign-up invitation", () => {
    assert.equal(WORKSPACE_INVITATION_LIFETIME_DAYS, 7);
  });

  test("goes 90 days after it ended (#667)", () => {
    assert.equal(invitationRemovalCutoff(new Date("2027-03-25T12:00:00Z")).toISOString(), later.toISOString());
  });
});

describe("invited address", () => {
  test("trimmed and lower-cased", () => {
    assert.equal(normalizeInvitationEmail("  Ada.Lovelace@Example.COM "), "ada.lovelace@example.com");
  });

  test("refuses what is not an address", () => {
    for (const value of ["", "   ", "ada", "ada@", "@example.com", "a b@example.com", "a@b@c", 42, null, undefined]) {
      assert.equal(normalizeInvitationEmail(value), null, String(value));
    }

    assert.equal(normalizeInvitationEmail(`${"a".repeat(250)}@b.cd`), null);
  });
});

describe("join links", () => {
  test("a token is 43 base64url characters", () => {
    assert.equal(isInvitationToken(token), true);
    assert.equal(isInvitationToken(token.slice(1)), false);
    assert.equal(isInvitationToken(`${token.slice(1)}=`), false);
    assert.equal(isInvitationToken(`${token.slice(1)}/`), false);
  });

  test("only /join/<token> is a place to return to after signing in", () => {
    assert.equal(safeJoinPath(joinPath(token)), `/join/${token}`);

    for (const value of [
      `/join/${token}?next=//evil.example`,
      `/join/${token}/x`,
      `//join/${token}`,
      `https://evil.example/join/${token}`,
      "/join/short",
      "/workspaces",
      undefined
    ]) {
      assert.equal(safeJoinPath(value), null, String(value));
    }
  });
});
