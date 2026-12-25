"use server";

import { redirect } from "next/navigation";

import { isPageOfThisBuild, PAGE_TOO_OLD } from "@/lib/pageBuild";
import { toActionErrorCode } from "@/server/actionErrors";
import { parseActionInput } from "@/server/api/actionInput";
import { getAuthorizedSessionActor } from "@/server/auth/currentActor";
import { getCurrentSession } from "@/server/auth/currentContext";
import { joinPath } from "@/server/members/invitationPolicy";
import {
  cancelWorkspaceInvitationOperation,
  inviteWorkspaceMemberOperation,
  removeWorkspaceMemberOperation,
  setWorkspaceMemberRolesOperation
} from "@/server/members/memberOperations";
import {
  acceptInvitationByToken,
  acceptOwnInvitation,
  declineOwnInvitation
} from "@/server/members/workspaceInvitations";
import {
  cancelWorkspaceInvitation,
  inviteWorkspaceMember,
  listWorkspaceMembers,
  removeWorkspaceMember,
  setWorkspaceMemberRoles,
  type WorkspaceMembersView
} from "@/server/members/workspaceMembers";

/**
 * The screens' actions for workspace members and invitations (#58): Settings → Members for those
 * who manage members, and the invited person's accept and decline (the workspace picker, the
 * invitation link's page). Each resolves the session's actor and checks the operation's permission
 * before the domain function runs, as REST and MCP do.
 */

export type MemberActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<MemberActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (error) {
    return { ok: false, error: toActionErrorCode(error, "members-action-failed") };
  }
}

export async function getWorkspaceMembersForSettings(input: {
  workspaceSlug: string;
}): Promise<MemberActionResult<WorkspaceMembersView>> {
  return run(async () => {
    const actor = await getAuthorizedSessionActor(input.workspaceSlug, "members:read");

    return listWorkspaceMembers(actor.workspace.id);
  });
}

/** The link is shown only once, so a page of another build is refused first (#688). */
export async function inviteMemberAction(input: {
  workspaceSlug: string;
  email: string;
  roles: string[];
  pageBuild: string;
}): Promise<MemberActionResult<{ email: string; url: string | null }>> {
  if (!isPageOfThisBuild(input.pageBuild)) {
    return { ok: false, error: PAGE_TOO_OLD };
  }

  return run(async () => {
    const parsed = parseActionInput(inviteWorkspaceMemberOperation, { email: input.email, roles: input.roles });
    const actor = await getAuthorizedSessionActor(input.workspaceSlug, inviteWorkspaceMemberOperation.permission);
    const created = await inviteWorkspaceMember({
      workspaceId: actor.workspace.id,
      actingUserId: actor.user.id,
      ...parsed
    });

    return { email: created.invitation.email, url: created.url };
  });
}

export async function cancelWorkspaceInvitationAction(input: {
  workspaceSlug: string;
  invitationId: string;
}): Promise<MemberActionResult<null>> {
  return run(async () => {
    const parsed = parseActionInput(cancelWorkspaceInvitationOperation, { invitationId: input.invitationId });
    const actor = await getAuthorizedSessionActor(input.workspaceSlug, cancelWorkspaceInvitationOperation.permission);

    await cancelWorkspaceInvitation({ workspaceId: actor.workspace.id, actingUserId: actor.user.id, ...parsed });

    return null;
  });
}

export async function setWorkspaceMemberRolesAction(input: {
  workspaceSlug: string;
  userId: string;
  roles: string[];
}): Promise<MemberActionResult<null>> {
  return run(async () => {
    const parsed = parseActionInput(setWorkspaceMemberRolesOperation, { userId: input.userId, roles: input.roles });
    const actor = await getAuthorizedSessionActor(input.workspaceSlug, setWorkspaceMemberRolesOperation.permission);

    await setWorkspaceMemberRoles({ workspaceId: actor.workspace.id, actingUserId: actor.user.id, ...parsed });

    return null;
  });
}

export async function removeWorkspaceMemberAction(input: {
  workspaceSlug: string;
  userId: string;
}): Promise<MemberActionResult<null>> {
  return run(async () => {
    const parsed = parseActionInput(removeWorkspaceMemberOperation, { userId: input.userId });
    const actor = await getAuthorizedSessionActor(input.workspaceSlug, removeWorkspaceMemberOperation.permission);

    await removeWorkspaceMember({ workspaceId: actor.workspace.id, actingUserId: actor.user.id, ...parsed });

    return null;
  });
}

function formValue(formData: FormData, name: string) {
  const value = formData.get(name);

  return typeof value === "string" ? value.trim().slice(0, 200) : "";
}

/** Joins the workspace of an invitation link (local identity mode), as the signed-in account. */
export async function acceptInvitationLink(formData: FormData) {
  const token = formValue(formData, "token");
  const session = await getCurrentSession();

  if (!session) {
    redirect(`/sign-in?next=${encodeURIComponent(joinPath(token))}`);
  }

  let slug = "";
  let error = "";

  try {
    slug = await acceptInvitationByToken(session.user.id, token);
  } catch (caught) {
    error = toActionErrorCode(caught, "members-action-failed");
  }

  if (!slug) {
    redirect(`${joinPath(token)}?error=${encodeURIComponent(error)}`);
  }

  redirect(`/w/${encodeURIComponent(slug)}/parts`);
}

/** Accepts an invitation addressed to the signed-in account's email (the workspace picker). */
export async function acceptWorkspaceInvitation(formData: FormData) {
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  let slug = "";
  let error = "";

  try {
    slug = await acceptOwnInvitation(session.user.id, formValue(formData, "invitationId"));
  } catch (caught) {
    error = toActionErrorCode(caught, "members-action-failed");
  }

  if (!slug) {
    redirect(`/workspaces?invitationError=${encodeURIComponent(error)}`);
  }

  redirect(`/w/${encodeURIComponent(slug)}/parts`);
}

/** Declines an invitation addressed to the signed-in account's email (the workspace picker). */
export async function declineWorkspaceInvitation(formData: FormData) {
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  let error = "";

  try {
    await declineOwnInvitation(session.user.id, formValue(formData, "invitationId"));
  } catch (caught) {
    error = toActionErrorCode(caught, "members-action-failed");
  }

  redirect(error ? `/workspaces?invitationError=${encodeURIComponent(error)}` : "/workspaces?notice=invitation-declined");
}
