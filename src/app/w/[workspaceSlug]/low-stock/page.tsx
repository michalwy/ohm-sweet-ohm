import { notFound, redirect } from "next/navigation";

import { LowStockClient } from "@/app/low-stock-client";
import { WorkspaceShell } from "@/app/workspace-shell";
import { actorHasPermission } from "@/server/access-control/actor";
import {
  getCurrentSession,
  getCurrentWorkspaceContextBySlug
} from "@/server/auth/currentContext";
import { getLowStockPartsPage, type LowStockPart } from "@/server/parts/lowStock";
import { MAX_LIST_PAGE_SIZE } from "@/server/pagination";

export const dynamic = "force-dynamic";

/** The low-stock list (#415): parts below their minimum stock, with the gap to buy. */

const copy = {
  title: "Low stock",
  intro:
    "Parts whose stock plus what is on order is below their minimum. The gap is what is missing: minimum − in stock − on order.",
  noPermission: "You do not have permission to read parts in this workspace.",
  databaseUnavailable: "Database is not available, so the list cannot be shown right now."
};

/** More than this many low parts is not a shopping list; the page says the list is cut. */
const PAGE_LIMIT = 20;

type LowStockPageProps = {
  params: Promise<{ workspaceSlug: string }>;
};

export default async function LowStockPage({ params }: LowStockPageProps) {
  const { workspaceSlug } = await params;
  const session = await getCurrentSession();

  if (!session) {
    redirect("/sign-in");
  }

  const context = await getCurrentWorkspaceContextBySlug(workspaceSlug);

  if (!context) {
    notFound();
  }

  const canReadParts = actorHasPermission(context, "parts:read");
  const canWriteShoppingLists = actorHasPermission(context, "shopping-lists:write");
  const parts: LowStockPart[] = [];
  let totalCount = 0;
  let isDatabaseAvailable = true;

  if (canReadParts) {
    try {
      let cursor: string | null = null;

      for (let page = 0; page < PAGE_LIMIT; page += 1) {
        const result = await getLowStockPartsPage(context, { cursor, pageSize: MAX_LIST_PAGE_SIZE });

        parts.push(...result.items);
        totalCount = result.filteredCount;
        cursor = result.nextCursor;

        if (!cursor) {
          break;
        }
      }
    } catch {
      isDatabaseAvailable = false;
    }
  }

  return (
    <WorkspaceShell
      activeNavItem="low-stock"
      intro={copy.intro}
      title={copy.title}
      userEmail={context.user.email}
      workspaceName={context.workspace.name}
      workspaceSlug={workspaceSlug}
    >
      {!canReadParts ? (
        <p className="text-sm text-[var(--color-text-muted)]">{copy.noPermission}</p>
      ) : !isDatabaseAvailable ? (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {copy.databaseUnavailable}
        </p>
      ) : (
        <LowStockClient
          canWriteShoppingLists={canWriteShoppingLists}
          parts={parts}
          totalCount={totalCount}
          workspaceSlug={workspaceSlug}
        />
      )}
    </WorkspaceShell>
  );
}
