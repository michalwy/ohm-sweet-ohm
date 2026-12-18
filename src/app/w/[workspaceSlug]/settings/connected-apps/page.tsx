import { notFound, redirect } from "next/navigation";

import { ConnectedAppsClient } from "@/app/connected-apps-client";
import { connectedAppsCopy as copy } from "@/app/connected-apps-copy";
import { ProviderManagedNotice } from "@/app/provider-managed-notice";
import { WorkspaceShell } from "@/app/workspace-shell";
import { getCurrentSession, getCurrentWorkspaceContextBySlug } from "@/server/auth/currentContext";
import { getExternalIdentityConfig } from "@/server/auth/identitySource";
import { listConnectedApps } from "@/server/oauth/oauthServer";

export const dynamic = "force-dynamic";

type ConnectedAppsPageProps = {
  params: Promise<{ workspaceSlug: string }>;
};

export default async function ConnectedAppsSettingsPage({ params }: ConnectedAppsPageProps) {
  const { workspaceSlug } = await params;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  // In external identity mode connecting an app is the provider's (ADR 0045 § 8): the page only says
  // so and links to the person's account there; the plugin download is not offered.
  const external = getExternalIdentityConfig();

  if (external) {
    return (
      <WorkspaceShell
        activeNavItem="settings-connected-apps"
        intro={copy.externalIntro}
        title={copy.title}
        userEmail={context.user.email}
        workspaceName={context.workspace.name}
        workspaceSlug={workspaceSlug}
      >
        <ProviderManagedNotice accountUrl={external.accountUrl} linkLabel={copy.externalLink} text={copy.externalManaged} />
      </WorkspaceShell>
    );
  }

  const apps = await listConnectedApps(context.user.id);

  return (
    <WorkspaceShell
      activeNavItem="settings-connected-apps"
      intro={copy.intro}
      title={copy.title}
      userEmail={context.user.email}
      workspaceName={context.workspace.name}
      workspaceSlug={workspaceSlug}
    >
      <div className="space-y-6">
        <ConnectedAppsClient copy={copy} initialApps={apps} />
        <section className="space-y-3 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 py-4">
          <h2 className="text-sm font-semibold text-[var(--color-text-primary)]">{copy.pluginTitle}</h2>
          <p className="text-sm text-[var(--color-text-secondary)]">{copy.pluginBody}</p>
          <p className="text-sm text-[var(--color-text-muted)]">{copy.pluginInstall}</p>
          <a
            href="/api/plugin"
            download
            className="inline-flex rounded-md border border-[var(--color-border)] px-3 py-1.5 text-sm font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-bg-subtle)]"
          >
            {copy.pluginDownload}
          </a>
        </section>
      </div>
    </WorkspaceShell>
  );
}
