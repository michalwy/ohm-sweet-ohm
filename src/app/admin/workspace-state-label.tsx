import { adminCopy as copy } from "@/app/admin/admin-copy";
import type { AdminWorkspaceSummary } from "@/server/admin/adminWorkspaces";

/** A workspace's state, and when an archived one is deleted automatically (#437). */
export function WorkspaceStateLabel({
  workspace
}: {
  workspace: Pick<AdminWorkspaceSummary, "state" | "deletionDueAt">;
}) {
  return (
    <span>
      <span
        className={
          workspace.state === "active"
            ? "text-[var(--color-text-secondary)]"
            : "font-medium text-[var(--color-error)]"
        }
      >
        {copy.workspaceState[workspace.state]}
      </span>
      {workspace.state === "archived" && workspace.deletionDueAt ? (
        <span className="block text-xs text-[var(--color-text-muted)]">
          {copy.deletionDue(workspace.deletionDueAt.toISOString().slice(0, 10))}
        </span>
      ) : null}
    </span>
  );
}
