import "server-only";

import { headers } from "next/headers";
import { cache } from "react";

import { auth } from "@/server/auth/auth";
import { resolveWorkspaceActor } from "@/server/auth/currentActor";
import { prisma, userDb } from "@/server/db/prisma";

/**
 * The session of the request. Read once while a page renders, however many layouts and components
 * ask (React's `cache` lives as long as one render of one request, so nothing is shared between
 * people or kept for the next page); a server action or route handler reads it at every call.
 */
export const getCurrentSession = cache(async () =>
  auth.api.getSession({
    headers: await headers()
  })
);

export async function getCurrentUser() {
  const session = await getCurrentSession();

  if (!session) {
    return null;
  }

  return prisma.user.findUnique({
    where: {
      id: session.user.id
    }
  });
}

export async function getCurrentWorkspace() {
  const user = await getCurrentUser();

  if (!user) {
    return null;
  }

  const membership = await userDb(user.id).workspaceMember.findFirst({
    where: {
      userId: user.id
    },
    orderBy: {
      createdAt: "asc"
    },
    select: {
      workspace: true
    }
  });

  return membership?.workspace ?? null;
}

export async function getCurrentUserWorkspaces() {
  const session = await getCurrentSession();

  if (!session) {
    return null;
  }

  return userDb(session.user.id).workspaceMember.findMany({
    where: {
      userId: session.user.id,
      workspace: { archivedAt: null }
    },
    orderBy: {
      createdAt: "asc"
    },
    select: {
      workspace: {
        select: {
          id: true,
          name: true,
          slug: true,
          archivedAt: true,
          createdAt: true
        }
      }
    }
  });
}

export async function getCurrentUserArchivedWorkspaces() {
  const session = await getCurrentSession();

  if (!session) {
    return null;
  }

  return userDb(session.user.id).workspaceMember.findMany({
    where: {
      userId: session.user.id,
      workspace: { archivedAt: { not: null } }
    },
    orderBy: {
      createdAt: "asc"
    },
    select: {
      workspace: {
        select: {
          id: true,
          name: true,
          slug: true,
          archivedAt: true,
          deletionScheduledAt: true
        }
      }
    }
  });
}

export async function getCurrentWorkspaceContext() {
  const session = await getCurrentSession();

  if (!session) {
    return null;
  }

  const membership = await userDb(session.user.id).workspaceMember.findFirst({
    where: {
      userId: session.user.id
    },
    orderBy: {
      createdAt: "asc"
    },
    select: {
      user: true,
      workspace: true
    }
  });

  if (!membership) {
    return null;
  }

  return {
    user: membership.user,
    workspace: membership.workspace
  };
}

/**
 * The session's context in a workspace, archived or not, for pages and layouts. It is the session
 * actor (`resolveWorkspaceActor`, ADR 0030), so page-level permission checks and server actions
 * share one resolution; the workspace layout redirects archived workspaces itself (ADR 0016).
 * Resolved once while a page renders, as the session is: the layouts and the page ask for the same.
 */
export const getCurrentWorkspaceContextBySlug = cache(async (workspaceSlug: string) =>
  resolveWorkspaceActor({ kind: "session", workspaceSlug }, { allowArchived: true })
);
