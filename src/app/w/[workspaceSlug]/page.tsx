import { notFound, redirect } from "next/navigation";

import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";

export const dynamic = "force-dynamic";

/**
 * A workspace's bare address opens where the app always opens a workspace: its parts. It stands
 * outside the frame, so the answer is a plain redirect and no loading state is sent first. The
 * layout above and this page render side by side, so the page makes the same checks itself: whoever
 * may not be here gets the layout's answer, whichever of the two comes first.
 */
export default async function WorkspaceRootPage({
  params
}: {
  params: Promise<{ workspaceSlug: string }>;
}) {
  const { workspaceSlug } = await params;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  if (context.workspace.archivedAt) {
    redirect("/workspaces?notice=workspace-archived");
  }

  redirect(`/w/${encodeURIComponent(context.workspace.slug)}/parts`);
}
