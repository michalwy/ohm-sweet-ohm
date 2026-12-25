"use server";

import "server-only";

import { revalidatePath } from "next/cache";

import { isPageOfThisBuild, PAGE_TOO_OLD } from "@/lib/pageBuild";
import { getCurrentSession } from "@/server/auth/currentContext";
import { FEEDBACK_STATUSES, type FeedbackStatus } from "@/server/feedback/feedbackPolicy";

import {
  createInvitationAs,
  revokeInvitationAs,
  archiveWorkspaceAs,
  attachUserAs,
  deleteWorkspaceAs,
  detachUserAs,
  restoreWorkspaceAs,
  setMemberRolesAs,
  deleteUserAs,
  deleteUserDataAs,
  deleteUserPermanentlyAs,
  restoreUserAs,
  setRegistrationOpenAs,
  updateFeedbackAs,
  commentFeedbackAs,
  type AdminActionResult
} from "./adminActionCore";
import type { AdminDeletionResult, AdminUser } from "./adminUsers";
import type { AdminWorkspace } from "./adminWorkspaces";
import type { SignUpInvitationSummary } from "@/server/auth/signUpInvitations";

/**
 * The admin panel's server actions (#324, feedback triage #325). Each acts for the signed-in user, and refuses anyone who
 * is not an instance administrator (`adminActionCore.ts`). Every export of this module is a server
 * action.
 */

async function sessionUserId() {
  return (await getCurrentSession())?.user.id ?? null;
}

function revalidateOnSuccess<T>(result: AdminActionResult<T>) {
  if (result.ok) {
    revalidatePath("/admin", "layout");
  }

  return result;
}

export async function setRegistrationOpenAction(open: boolean): Promise<AdminActionResult<{ open: boolean }>> {
  return revalidateOnSuccess(await setRegistrationOpenAs(await sessionUserId(), Boolean(open)));
}

export async function deleteUserAction(userId: string): Promise<AdminActionResult<AdminUser>> {
  return revalidateOnSuccess(await deleteUserAs(await sessionUserId(), String(userId)));
}

export async function restoreUserAction(userId: string): Promise<AdminActionResult<AdminUser>> {
  return revalidateOnSuccess(await restoreUserAs(await sessionUserId(), String(userId)));
}

export async function deleteUserPermanentlyAction(
  userId: string,
  confirmEmail: string
): Promise<AdminActionResult<AdminDeletionResult>> {
  return revalidateOnSuccess(
    await deleteUserPermanentlyAs(await sessionUserId(), String(userId), String(confirmEmail))
  );
}

export async function deleteUserDataAction(userId: string): Promise<AdminActionResult<AdminDeletionResult>> {
  return revalidateOnSuccess(await deleteUserDataAs(await sessionUserId(), String(userId)));
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export async function updateFeedbackAction(
  feedbackId: string,
  input: { status: FeedbackStatus; issueUrl: string; adminNote?: string; fixCommitSha?: string; fixCommittedAt?: string }
): Promise<AdminActionResult<{ status: FeedbackStatus; issueUrl: string | null }>> {
  const status = FEEDBACK_STATUSES.find((value) => value === input?.status);

  return revalidateOnSuccess(
    await updateFeedbackAs(await sessionUserId(), String(feedbackId), {
      status,
      issueUrl: optionalString(input?.issueUrl),
      adminNote: optionalString(input?.adminNote),
      fixCommitSha: optionalString(input?.fixCommitSha),
      fixCommittedAt: optionalString(input?.fixCommittedAt)
    })
  );
}

/** An administrator's comment on a report, optionally with the status to set instead of waiting (#514). */
export async function commentFeedbackAction(
  feedbackId: string,
  input: { body: string; status?: FeedbackStatus }
): Promise<AdminActionResult<{ status: FeedbackStatus }>> {
  const status = FEEDBACK_STATUSES.find((value) => value === input?.status);

  return revalidateOnSuccess(
    await commentFeedbackAs(await sessionUserId(), String(feedbackId), {
      body: optionalString(input?.body) ?? "",
      status
    })
  );
}

function roleNameList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];
}

export async function archiveWorkspaceAction(workspaceId: string): Promise<AdminActionResult<AdminWorkspace>> {
  return revalidateOnSuccess(await archiveWorkspaceAs(await sessionUserId(), String(workspaceId)));
}

export async function restoreWorkspaceAction(workspaceId: string): Promise<AdminActionResult<AdminWorkspace>> {
  return revalidateOnSuccess(await restoreWorkspaceAs(await sessionUserId(), String(workspaceId)));
}

export async function deleteWorkspaceAction(
  workspaceId: string,
  confirmSlug: string
): Promise<AdminActionResult<AdminWorkspace>> {
  return revalidateOnSuccess(
    await deleteWorkspaceAs(await sessionUserId(), String(workspaceId), String(confirmSlug ?? ""))
  );
}

export async function attachUserAction(input: {
  workspaceId: string;
  userId?: string;
  email?: string;
  roleNames: string[];
}): Promise<AdminActionResult<AdminWorkspace>> {
  return revalidateOnSuccess(
    await attachUserAs(await sessionUserId(), {
      workspaceId: String(input?.workspaceId ?? ""),
      userId: typeof input?.userId === "string" && input.userId ? input.userId : undefined,
      email: typeof input?.email === "string" && input.email ? input.email : undefined,
      roleNames: roleNameList(input?.roleNames)
    })
  );
}

export async function setMemberRolesAction(input: {
  workspaceId: string;
  userId: string;
  roleNames: string[];
}): Promise<AdminActionResult<AdminWorkspace>> {
  return revalidateOnSuccess(
    await setMemberRolesAs(await sessionUserId(), {
      workspaceId: String(input?.workspaceId ?? ""),
      userId: String(input?.userId ?? ""),
      roleNames: roleNameList(input?.roleNames)
    })
  );
}

export async function detachUserAction(input: {
  workspaceId: string;
  userId: string;
}): Promise<AdminActionResult<AdminWorkspace>> {
  return revalidateOnSuccess(
    await detachUserAs(await sessionUserId(), {
      workspaceId: String(input?.workspaceId ?? ""),
      userId: String(input?.userId ?? "")
    })
  );
}

/** The link is shown only once, so a page of another build is refused first (#688). */
export async function createSignUpInvitationAction(input: {
  note: string;
  pageBuild: string;
}): Promise<AdminActionResult<{ invitation: SignUpInvitationSummary; url: string }>> {
  if (!isPageOfThisBuild(input?.pageBuild)) {
    return { ok: false, error: PAGE_TOO_OLD };
  }

  const note = typeof input.note === "string" && input.note.trim() ? input.note : null;

  return revalidateOnSuccess(await createInvitationAs(await sessionUserId(), note));
}

export async function revokeInvitationAction(invitationId: string): Promise<AdminActionResult<{ id: string }>> {
  return revalidateOnSuccess(await revokeInvitationAs(await sessionUserId(), String(invitationId)));
}
