import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import {
  removeEndedSessions,
  removeOldInvitations,
  removeOldSignUpInvitations
} from "../../src/server/retention/endedRecords";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/**
 * The removal of ended sessions, old workspace invitations (#667) and old sign-up invitations (#671). It works on the whole
 * database, which other suites use at the same time, so the counts are only lower bounds here and
 * every assertion is about this suite's own rows.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const now = new Date();
const daysAgo = (days: number, extraMs = 0) => new Date(now.getTime() - days * DAY_MS - extraMs);

after(async () => {
  await prisma.$disconnect();
});

function createSession(userId: string, expiresAt: Date) {
  return prisma.session.create({
    data: {
      userId,
      token: `ended-records-${uniqueSuffix()}`,
      expiresAt,
      ipAddress: "192.0.2.1",
      userAgent: "Test browser"
    },
    select: { id: true }
  });
}

type InvitationTimes = {
  createdAt?: Date;
  expiresAt: Date;
  acceptedAt?: Date;
  acceptedByUserId?: string;
  declinedAt?: Date;
  cancelledAt?: Date;
};

async function createInvitation(workspaceId: string, times: InvitationTimes) {
  const role = await prisma.role.findFirstOrThrow({ where: { workspaceId, name: "reader" }, select: { id: true } });

  return prisma.workspaceInvitation.create({
    data: {
      workspaceId,
      email: `ended-records-${uniqueSuffix()}@example.test`,
      createdAt: daysAgo(200),
      ...times,
      roles: { create: { roleId: role.id } }
    },
    select: { id: true }
  });
}

async function invitationsLeft(workspaceId: string) {
  const rows = await prisma.workspaceInvitation.findMany({ where: { workspaceId }, select: { id: true } });

  return rows.map(({ id }) => id).sort();
}

const ids = (rows: { id: string }[]) => rows.map(({ id }) => id).sort();

describe("ended sessions", () => {
  test("those that ran out go, however recently; valid ones stay as they are", async () => {
    const { owner } = await createApiTestWorkspace("ended-sessions");
    await createSession(owner.id, daysAgo(400));
    await createSession(owner.id, new Date(now.getTime() - MINUTE_MS));
    // Exactly at its end a session is over.
    await createSession(owner.id, now);
    const valid = [
      await createSession(owner.id, new Date(now.getTime() + MINUTE_MS)),
      await createSession(owner.id, new Date(now.getTime() + 7 * DAY_MS))
    ];
    const before = await prisma.session.findMany({ where: { id: { in: ids(valid) } }, orderBy: { id: "asc" } });

    assert.ok((await removeEndedSessions(now)) >= 3);

    assert.deepEqual(await prisma.session.findMany({ where: { userId: owner.id }, orderBy: { id: "asc" } }), before);
  });
});

describe("old workspace invitations", () => {
  test("each kind goes 90 days after it ended; younger and open ones stay", async () => {
    const { workspace, owner } = await createApiTestWorkspace("ended-invitations");
    const old = daysAgo(90);
    const young = daysAgo(90, -MINUTE_MS);
    const longExpired = daysAgo(190);

    await createInvitation(workspace.id, { expiresAt: longExpired, acceptedAt: old, acceptedByUserId: owner.id });
    await createInvitation(workspace.id, { expiresAt: longExpired, declinedAt: old });
    await createInvitation(workspace.id, { expiresAt: longExpired, cancelledAt: old });
    await createInvitation(workspace.id, { expiresAt: old });
    // Answered long before the end its link had.
    await createInvitation(workspace.id, { expiresAt: daysAgo(-1), declinedAt: old });

    const kept = [
      // Its time counts from the answer, not from the end its link had.
      await createInvitation(workspace.id, { expiresAt: longExpired, acceptedAt: young, acceptedByUserId: owner.id }),
      await createInvitation(workspace.id, { expiresAt: longExpired, declinedAt: young }),
      await createInvitation(workspace.id, { expiresAt: longExpired, cancelledAt: young }),
      await createInvitation(workspace.id, { expiresAt: young }),
      // Open, however long ago it was made.
      await createInvitation(workspace.id, { expiresAt: new Date(now.getTime() + MINUTE_MS) })
    ];

    assert.ok((await removeOldInvitations(now)) >= 5);

    assert.deepEqual(await invitationsLeft(workspace.id), ids(kept));
    // Their roles went with them, and only theirs.
    assert.equal(await prisma.workspaceInvitationRole.count({ where: { invitation: { workspaceId: workspace.id } } }), 5);
  });

  test("the member who accepted it keeps the membership and its roles", async () => {
    const { workspace } = await createApiTestWorkspace("ended-invitation-member");
    const reader = await prisma.role.findFirstOrThrow({ where: { workspaceId: workspace.id, name: "reader" } });
    const person = await prisma.user.create({
      data: { email: `ended-records-member-${uniqueSuffix()}@example.test`, name: "Invited member" }
    });
    await prisma.workspaceMember.create({
      data: { userId: person.id, workspaceId: workspace.id, roles: { create: { roleId: reader.id } } }
    });
    await createInvitation(workspace.id, {
      expiresAt: daysAgo(100),
      acceptedAt: daysAgo(101),
      acceptedByUserId: person.id
    });
    const membership = () =>
      prisma.workspaceMember.findMany({
        where: { workspaceId: workspace.id },
        orderBy: { id: "asc" },
        include: { roles: true, user: true }
      });
    const before = await membership();

    await removeOldInvitations(now);

    assert.deepEqual(await invitationsLeft(workspace.id), []);
    assert.deepEqual(await membership(), before);
  });

  test("runs at the same time, and one after an unfinished one, leave the same rows", async () => {
    const sides = await Promise.all([
      createApiTestWorkspace("ended-invitations-a"),
      createApiTestWorkspace("ended-invitations-b")
    ]);
    const kept: string[] = [];

    for (const { workspace } of sides) {
      await createInvitation(workspace.id, { expiresAt: daysAgo(91) });
      kept.push((await createInvitation(workspace.id, { expiresAt: daysAgo(89) })).id);
    }

    await Promise.all([removeOldInvitations(now), removeOldInvitations(now)]);

    for (const [index, { workspace }] of sides.entries()) {
      assert.deepEqual(await invitationsLeft(workspace.id), [kept[index]]);
    }

    // What an interrupted run left behind.
    await createInvitation(sides[0].workspace.id, { expiresAt: daysAgo(91) });
    await removeOldInvitations(now);
    assert.deepEqual(await invitationsLeft(sides[0].workspace.id), [kept[0]]);
  });
});

describe("old sign-up invitations (#671)", () => {
  const createSignUpInvitation = (times: { expiresAt: Date; usedAt?: Date; usedByUserId?: string; revokedAt?: Date }) =>
    prisma.signUpInvitation.create({
      data: { tokenHash: `ended-records-${uniqueSuffix()}`, note: "For a test", createdAt: daysAgo(200), ...times },
      select: { id: true }
    });
  const left = async (rows: { id: string }[]) =>
    ids(await prisma.signUpInvitation.findMany({ where: { id: { in: ids(rows) } }, select: { id: true } }));

  test("each kind goes 90 days after it ended; younger and usable ones stay, and so does the account", async () => {
    const account = await prisma.user.create({
      data: { email: `ended-records-account-${uniqueSuffix()}@example.test`, name: "Invited account" }
    });
    const old = daysAgo(90);
    const young = daysAgo(90, -MINUTE_MS);
    const longExpired = daysAgo(190);
    const due = [
      await createSignUpInvitation({ expiresAt: longExpired, usedAt: old, usedByUserId: account.id }),
      await createSignUpInvitation({ expiresAt: longExpired, revokedAt: old }),
      await createSignUpInvitation({ expiresAt: old })
    ];
    const kept = [
      // Its time counts from the use, not from the end its link had.
      await createSignUpInvitation({ expiresAt: longExpired, usedAt: young, usedByUserId: account.id }),
      await createSignUpInvitation({ expiresAt: longExpired, revokedAt: young }),
      await createSignUpInvitation({ expiresAt: young }),
      // Usable, however long ago it was made.
      await createSignUpInvitation({ expiresAt: new Date(now.getTime() + MINUTE_MS) })
    ];

    // Two at once, as with two workers, and once more, as after an interrupted run.
    await Promise.all([removeOldSignUpInvitations(now), removeOldSignUpInvitations(now)]);
    await removeOldSignUpInvitations(now);

    assert.deepEqual(await left([...due, ...kept]), ids(kept));
    assert.deepEqual(await prisma.user.findUnique({ where: { id: account.id } }), account);
  });
});
