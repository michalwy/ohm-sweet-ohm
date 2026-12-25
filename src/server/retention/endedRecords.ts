import "server-only";

import { endedSignUpInvitationWhere } from "@/server/auth/registrationPolicy";
import { instanceTaskDb, prisma, workspaceDb } from "@/server/db/prisma";
import type { JobKind } from "@/server/jobs/jobClasses";
import { endedInvitationWhere, invitationRemovalCutoff } from "@/server/members/invitationPolicy";

/** The worker's daily job that removes records about people that have outlived their use (#667). */
export const ENDED_RECORDS_JOB = "ended-records-removal" satisfies JobKind;
/** Daily at 03:00 UTC, after the other nightly jobs. */
export const ENDED_RECORDS_CRON = "0 3 * * *";

/**
 * Removes the sessions that have ended: such a row signs nobody in any more, but still holds the
 * person's network address and browser. Signing out removes a session at once; this is for those
 * that ran out. Returns how many went.
 */
export async function removeEndedSessions(now: Date = new Date()): Promise<number> {
  const { count } = await prisma.session.deleteMany({ where: { expiresAt: { lte: now } } });

  return count;
}

/**
 * Removes workspace invitations `INVITATION_KEPT_DAYS` after they were accepted, declined or
 * cancelled, or ran out. A membership does not point at its invitation, so nothing changes for the
 * member. Returns how many went.
 *
 * Which workspaces have one is read through `workspace-invitation`; the removal acts for one
 * workspace at a time (ADR 0047) and decides again itself what is due.
 */
export async function removeOldInvitations(now: Date = new Date()): Promise<number> {
  const due = endedInvitationWhere(invitationRemovalCutoff(now));
  const workspaces = await instanceTaskDb("workspace-invitation").workspaceInvitation.findMany({
    where: due,
    distinct: ["workspaceId"],
    select: { workspaceId: true }
  });
  let removed = 0;

  for (const { workspaceId } of workspaces) {
    const { count } = await workspaceDb(workspaceId).workspaceInvitation.deleteMany({ where: { workspaceId, ...due } });

    removed += count;
  }

  return removed;
}

/**
 * Removes sign-up invitations `INVITATION_KEPT_DAYS` after they were used or revoked, or ran out
 * (#671): their note says who they were for. The account an invitation let in does not point at it
 * and stays as it is. Returns how many went.
 */
export async function removeOldSignUpInvitations(now: Date = new Date()): Promise<number> {
  const { count } = await prisma.signUpInvitation.deleteMany({
    where: endedSignUpInvitationWhere(invitationRemovalCutoff(now))
  });

  return count;
}
