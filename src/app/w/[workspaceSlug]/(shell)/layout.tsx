import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { getHiddenPages } from "@/app/workspace-pages";
import { WorkspaceShell } from "@/app/workspace-shell";
import { actorHasPermission } from "@/server/access-control/actor";
import { getCurrentWorkspaceContextBySlug } from "@/server/auth/currentContext";

/**
 * The frame around a workspace's pages, kept while the person moves between them (#578). A build's
 * pick and assembly lists are printed, so they stand outside it (`../builds/[buildId]`). Who may be
 * here is decided by the layout above.
 */
export default async function WorkspaceShellLayout({
  params,
  children
}: {
  params: Promise<{ workspaceSlug: string }>;
  children: ReactNode;
}) {
  const { workspaceSlug } = await params;
  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  return (
    <WorkspaceShell
      hiddenPages={getHiddenPages((permission) => actorHasPermission(context, permission))}
      userEmail={context.user.email}
      userId={context.user.id}
      workspaceName={context.workspace.name}
      workspaceSlug={workspaceSlug}
    >
      {children}
    </WorkspaceShell>
  );
}
