import "server-only";

import type { PAGE_TOO_OLD } from "@/lib/pageBuild";
import { setRegistrationOpen } from "@/server/auth/registration";
import {
  createSignUpInvitation,
  revokeSignUpInvitation,
  type SignUpInvitationSummary
} from "@/server/auth/signUpInvitations";

import type { FeedbackStatus } from "@/server/feedback/feedbackPolicy";
import { addAdminFeedbackComment } from "@/server/feedback/feedbackConversation";
import { updateFeedbackReport, type FeedbackUpdate } from "@/server/feedback/feedbackReports";

import {
  deleteAdminUser,
  deleteAdminUserData,
  deleteAdminUserPermanently,
  getAdminUser,
  restoreAdminUser,
  type AdminDeletionResult,
  type AdminUser
} from "./adminUsers";
import {
  adminArchiveWorkspace,
  adminAttachUser,
  adminDeleteWorkspace,
  adminDetachUser,
  adminRestoreWorkspace,
  adminSetMemberRoles,
  getAdminWorkspace,
  type AdminWorkspace,
  type ScheduleWorkspaceDeletion
} from "./adminWorkspaces";
import { isInstanceAdmin } from "./instanceAdmin";
import { reportError } from "@/server/telemetry/telemetry";

/**
 * The admin panel's actions (#324) for a known signed-in user id (null when signed out): each
 * refuses anyone who is not an instance administrator before doing anything. The server actions in
 * `adminActions.ts` pass the session's user; integration tests call these directly.
 */

export type AdminActionError =
  | "not-instance-admin"
  | "user-not-found"
  | "cannot-delete-self"
  | "cannot-delete-instance-admin"
  | "user-purge-started"
  | "user-not-deleted"
  | "user-already-deleted"
  | "user-deleted"
  | "feedback-not-found"
  | "invalid-issue-url"
  | "invalid-fix-commit"
  | "invalid-comment"
  | "feedback-not-followable"
  | "feedback-disabled"
  | "workspace-not-found"
  | "workspace-already-archived"
  | "workspace-not-archived"
  | "workspace-deletion-scheduled"
  | "workspace-archived"
  | "confirmation-mismatch"
  | "already-member"
  | "not-member"
  | "member-requires-role"
  | "role-not-in-workspace"
  | "workspace-requires-admin"
  | "invitation-not-found"
  | typeof PAGE_TOO_OLD
  | "unavailable";

export type AdminActionResult<T> = { ok: true; data: T } | { ok: false; error: AdminActionError };

const knownErrors = new Set<string>([
  "user-not-found",
  "cannot-delete-self",
  "cannot-delete-instance-admin",
  "user-purge-started",
  "user-not-deleted",
  "user-already-deleted",
  "user-deleted",
  "feedback-not-found",
  "invalid-issue-url",
  "invalid-fix-commit",
  "invalid-comment",
  "feedback-not-followable",
  "feedback-disabled",
  "workspace-not-found",
  "workspace-already-archived",
  "workspace-not-archived",
  "workspace-deletion-scheduled",
  "workspace-archived",
  "confirmation-mismatch",
  "already-member",
  "not-member",
  "member-requires-role",
  "role-not-in-workspace",
  "workspace-requires-admin",
  "invitation-not-found"
]);

async function asInstanceAdmin<T>(
  actingUserId: string | null,
  run: (adminId: string) => Promise<T>
): Promise<AdminActionResult<T>> {
  if (!actingUserId || !(await isInstanceAdmin(actingUserId))) {
    return { ok: false, error: "not-instance-admin" };
  }

  try {
    return { ok: true, data: await run(actingUserId) };
  } catch (error) {
    if (error instanceof Error && knownErrors.has(error.message)) {
      return { ok: false, error: error.message as AdminActionError };
    }

    console.error("Admin action failed", error);
    reportError(error);
    return { ok: false, error: "unavailable" };
  }
}

export function setRegistrationOpenAs(actingUserId: string | null, open: boolean) {
  return asInstanceAdmin(actingUserId, async (adminId) => ({
    open: (await setRegistrationOpen(open, adminId)).open
  }));
}

/** Delete an account softly, restorable for 30 days (#513). */
export function deleteUserAs(actingUserId: string | null, userId: string): Promise<AdminActionResult<AdminUser>> {
  return asInstanceAdmin(actingUserId, (adminId) => deleteAdminUser(adminId, userId));
}

/** Restore a deleted account before its purge (#513). */
export function restoreUserAs(actingUserId: string | null, userId: string): Promise<AdminActionResult<AdminUser>> {
  return asInstanceAdmin(actingUserId, (adminId) => restoreAdminUser(adminId, userId));
}

/**
 * Delete an account permanently, at once (#324, #513), once `confirmEmail` repeats its email
 * (case-insensitive); anything else is `confirmation-mismatch` and changes nothing.
 */
export function deleteUserPermanentlyAs(
  actingUserId: string | null,
  userId: string,
  confirmEmail: string
): Promise<AdminActionResult<AdminDeletionResult>> {
  return asInstanceAdmin(actingUserId, async (adminId) => {
    const user = await getAdminUser(userId);

    if (confirmEmail.trim().toLowerCase() !== user.email.toLowerCase()) {
      throw new Error("confirmation-mismatch");
    }

    return deleteAdminUserPermanently(adminId, userId);
  });
}

export function deleteUserDataAs(
  actingUserId: string | null,
  userId: string
): Promise<AdminActionResult<AdminDeletionResult>> {
  return asInstanceAdmin(actingUserId, (adminId) => deleteAdminUserData(adminId, userId));
}

/** Triage a feedback report (#325, #514): its status, issue, note and fix. */
export function updateFeedbackAs(
  actingUserId: string | null,
  feedbackId: string,
  input: FeedbackUpdate
): Promise<AdminActionResult<{ status: FeedbackStatus; issueUrl: string | null }>> {
  return asInstanceAdmin(actingUserId, async () => {
    const report = await updateFeedbackReport(feedbackId, input);

    return { status: report.status, issueUrl: report.issueUrl };
  });
}

/** Comment on a feedback report as the administrator (#514). */
export function commentFeedbackAs(
  actingUserId: string | null,
  feedbackId: string,
  input: { body: string; status?: FeedbackStatus }
): Promise<AdminActionResult<{ status: FeedbackStatus }>> {
  return asInstanceAdmin(actingUserId, async (adminId) => {
    const report = await addAdminFeedbackComment(feedbackId, adminId, input);

    return { status: report.status };
  });
}

/** Archive any workspace (#437). */
export function archiveWorkspaceAs(
  actingUserId: string | null,
  workspaceId: string
): Promise<AdminActionResult<AdminWorkspace>> {
  return asInstanceAdmin(actingUserId, (adminId) => adminArchiveWorkspace(adminId, workspaceId));
}

/** Restore an archived workspace whose deletion is not scheduled (#437). */
export function restoreWorkspaceAs(
  actingUserId: string | null,
  workspaceId: string
): Promise<AdminActionResult<AdminWorkspace>> {
  return asInstanceAdmin(actingUserId, (adminId) => adminRestoreWorkspace(adminId, workspaceId));
}

/**
 * Schedule the permanent deletion of an archived workspace (#437), once `confirmSlug` repeats its
 * slug; anything else is `confirmation-mismatch` and changes nothing.
 */
export function deleteWorkspaceAs(
  actingUserId: string | null,
  workspaceId: string,
  confirmSlug: string,
  schedule?: ScheduleWorkspaceDeletion
): Promise<AdminActionResult<AdminWorkspace>> {
  return asInstanceAdmin(actingUserId, async (adminId) => {
    await assertSlugConfirmed(workspaceId, confirmSlug);

    return adminDeleteWorkspace(adminId, workspaceId, schedule);
  });
}

/** Throws `confirmation-mismatch` unless `confirmSlug` is the workspace's slug. */
export async function assertSlugConfirmed(workspaceId: string, confirmSlug: string) {
  const workspace = await getAdminWorkspace(workspaceId);

  if (confirmSlug.trim() !== workspace.slug) {
    throw new Error("confirmation-mismatch");
  }
}

/** Attach an existing account to a workspace with roles (#438). */
export function attachUserAs(
  actingUserId: string | null,
  input: { workspaceId: string; userId?: string; email?: string; roleNames: string[] }
): Promise<AdminActionResult<AdminWorkspace>> {
  return asInstanceAdmin(actingUserId, (adminId) => adminAttachUser(adminId, input));
}

/** Replace a member's roles (#438). */
export function setMemberRolesAs(
  actingUserId: string | null,
  input: { workspaceId: string; userId: string; roleNames: string[] }
): Promise<AdminActionResult<AdminWorkspace>> {
  return asInstanceAdmin(actingUserId, (adminId) => adminSetMemberRoles(adminId, input));
}

/** Take an account out of a workspace (#438). */
export function detachUserAs(
  actingUserId: string | null,
  input: { workspaceId: string; userId: string }
): Promise<AdminActionResult<AdminWorkspace>> {
  return asInstanceAdmin(actingUserId, (adminId) => adminDetachUser(adminId, input));
}

/** Create a sign-up invitation (#439); its link is returned only here. */
export function createInvitationAs(
  actingUserId: string | null,
  note: string | null
): Promise<AdminActionResult<{ invitation: SignUpInvitationSummary; url: string }>> {
  return asInstanceAdmin(actingUserId, async (adminId) => {
    const { invitation, url } = await createSignUpInvitation(adminId, note);

    return { invitation, url };
  });
}

/** Withdraw a usable sign-up invitation (#439). */
export function revokeInvitationAs(
  actingUserId: string | null,
  invitationId: string
): Promise<AdminActionResult<{ id: string }>> {
  return asInstanceAdmin(actingUserId, async (adminId) => {
    await revokeSignUpInvitation(adminId, invitationId);

    return { id: invitationId };
  });
}
