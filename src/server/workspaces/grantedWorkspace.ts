import "server-only";

import { GRANT_CLOCK_TOLERANCE_SECONDS } from "@/server/auth/workspaceGrantPolicy";
import { checkWorkspaceGrantForUser } from "@/server/auth/workspaceGrant";
import { prisma } from "@/server/db/prisma";
import { createOwnedWorkspace } from "@/server/workspaces/createWorkspace";
import { fillWorkspaceWithPreset } from "@/server/workspaces/workspaceLifecycle";
import { isSupportedWorkspaceCurrency, type WorkspaceCreationPreset } from "@/server/workspaces/workspaceOptions";

/**
 * Creating a workspace from the provider's grant (ADR 0045 § 6, #553), the only way a workspace is
 * created in external identity mode. The grant fixes the slug and may fix the name; the rest of the
 * creation form, the starting data, is the person's, and the app creates the workspace itself with
 * its roles, exactly as in local mode.
 *
 * The grant is verified again here, whatever the page showed. Its identifier is recorded as spent in
 * the transaction that creates the workspace, so that several copies of the app cannot both accept
 * one grant; a second use, a slug taken meanwhile, or any other refusal creates nothing.
 */
export async function createGrantedWorkspace(input: {
  userId: string;
  /** The grant, as the browser presented it. */
  grant: string;
  /** The name from the form; ignored when the grant fixes one. */
  name: string;
  primaryCurrency: string;
  preset: WorkspaceCreationPreset;
}) {
  const checked = await checkWorkspaceGrantForUser(input.grant, input.userId);

  if (!checked.ok) {
    throw new Error(checked.error);
  }

  const { grant } = checked;
  const name = grant.name ?? input.name.trim();

  if (!name) {
    throw new Error("missing-name");
  }

  if (!isSupportedWorkspaceCurrency(input.primaryCurrency)) {
    throw new Error("missing-currency");
  }

  await removeEndedSpentGrants();

  let workspace: Awaited<ReturnType<typeof createOwnedWorkspace>>;

  try {
    workspace = await createOwnedWorkspace(
      { userId: input.userId, name, slug: grant.slug, primaryCurrency: input.primaryCurrency },
      // In the creating transaction: spending the grant and creating the workspace stand or fall together.
      (tx) => tx.spentWorkspaceGrant.create({ data: { jti: grant.jti, expiresAt: grant.expiresAt } })
    );
  } catch (error) {
    if (!isUniqueViolation(error)) {
      throw error;
    }

    // Another request spent the grant, or took the slug, between the check and the transaction.
    const spent = await prisma.spentWorkspaceGrant.findUnique({ where: { jti: grant.jti }, select: { jti: true } });
    throw new Error(spent ? "workspace-grant-spent" : "workspace-slug-taken");
  }

  await fillWorkspaceWithPreset(workspace, input.preset);

  return workspace;
}

/**
 * Removes the spent grants whose own end has passed (with the clock tolerance): a grant that has
 * ended is refused for its end alone, so its row is no longer needed.
 */
export async function removeEndedSpentGrants(now = new Date()) {
  await prisma.spentWorkspaceGrant.deleteMany({
    where: { expiresAt: { lt: new Date(now.getTime() - GRANT_CLOCK_TOLERANCE_SECONDS * 1000) } }
  });
}

function isUniqueViolation(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}
