import { notFound, redirect } from "next/navigation";

import { GeneralSettingsClient } from "@/app/general-settings-client";
import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import { actorHasPermission } from "@/server/access-control/actor";

export const dynamic = "force-dynamic";

type GeneralPageProps = {
  params: Promise<{ workspaceSlug: string }>;
};

export default async function GeneralSettingsPage({ params }: GeneralPageProps) {
  const { workspaceSlug } = await params;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  const canArchive = actorHasPermission(context, "admin");

  return (
    <GeneralSettingsClient
      canArchive={canArchive}
      canReset={canArchive}
      canLoadStarterDictionaries={canArchive}
      workspaceName={context.workspace.name}
      workspaceSlug={workspaceSlug}
    />
  );
}
