import "server-only";

import type { UserActor } from "@/server/access-control/actor";
import { actorHasPermission } from "@/server/access-control/actor";
import { isExternalIdentity } from "@/server/auth/identitySource";
import { prisma } from "@/server/db/prisma";

import { isInstanceAdministrator } from "./instanceAdminPolicy";

/**
 * Who administers the instance (#324). An instance administrator is not a workspace role: it sees
 * every account and every workspace, and is checked here, in server-side code, before any admin
 * panel page, server action or admin MCP tool does anything.
 *
 * In external identity mode nobody is (ADR 0045 § 9): the flag is not read and "the first account
 * is the administrator" does not apply, so the panel is not found and the admin tools are neither
 * listed nor callable. Such an installation is administered outside the app.
 *
 * Nothing here may load the sign-in library: the worker's account purge imports this module, and the
 * library asks an external provider for its discovery document as soon as it loads (#619). The check
 * of who is signed in is in `instanceAdminSession.ts`.
 */
export async function isInstanceAdmin(userId: string): Promise<boolean> {
  return (await getInstanceAdminChecker())(userId);
}

/** One read of who administers the instance, then a check per user (for listings). */
export async function getInstanceAdminChecker(): Promise<(userId: string) => boolean> {
  if (isExternalIdentity()) {
    return () => false;
  }

  const [flagged, oldest] = await Promise.all([
    prisma.user.findMany({ where: { isInstanceAdmin: true }, select: { id: true, isInstanceAdmin: true } }),
    prisma.user.findFirst({
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, isInstanceAdmin: true }
    })
  ]);

  return (userId) => isInstanceAdministrator({ userId, flagged, oldest });
}

/**
 * Admin MCP tools (#324): the token's user must be an instance administrator, and a tool that
 * changes anything also needs a token that may write (`workspace:write`, which the `read-write`
 * preset holds) — a read-only token or connection never deletes an account. Throws
 * `permission-denied`.
 *
 * A feedback triage token (#537) is accepted by the feedback tools only (`feedback: true`), and
 * there for reading and triaging alike; every other administration tool refuses it.
 */
export async function requireInstanceAdminActor(
  actor: Pick<UserActor, "user" | "permissions" | "feedbackTriageOnly">,
  { write, feedback = false }: { write: boolean; feedback?: boolean }
): Promise<void> {
  if (actor.feedbackTriageOnly && !feedback) {
    throw new Error("permission-denied");
  }

  if (!(await isInstanceAdmin(actor.user.id))) {
    throw new Error("permission-denied");
  }

  if (write && !actor.feedbackTriageOnly && !actorHasPermission(actor, "workspace:write")) {
    throw new Error("permission-denied");
  }
}
