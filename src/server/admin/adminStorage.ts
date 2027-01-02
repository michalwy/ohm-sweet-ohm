import "server-only";

import { instanceTaskDb, prisma, workspaceDb } from "@/server/db/prisma";

/**
 * Storage used, for the admin panel (#324), measured in the database. The contents of the files people
 * add are not in it (#910): what a workspace's files take is in its own settings (`getUsedFileBytes`).
 *
 * - the instance: `pg_database_size`, the whole database on disk (indexes, free space and
 *   PostgreSQL's own catalogs included);
 * - a workspace: the size of its rows (`pg_column_size` of each row) in every table that carries
 *   `workspaceId`, plus the workspace row and the child tables that reach a workspace through their
 *   parent (listed below). Indexes and table overhead are not attributed, so the workspace figures
 *   add up to less than the database size;
 * - a user: the sum over the workspaces they are a member of, so a shared workspace counts for each
 *   of its members (as in Darkroom and Stamporama).
 *
 * A workspace's rows are read in a session that acts for that workspace (#554): the figures are
 * taken one workspace at a time, and no session ever reads the rows of two.
 */

/** Tables without `workspaceId` that belong to a workspace through a parent table that has it. */
const CHILD_TABLES = [
  { table: "AttributeChoiceOption", foreignKey: "attributeId", parent: "Attribute" },
  { table: "OrganizationRole", foreignKey: "organizationId", parent: "Organization" },
  { table: "ShoppingListItem", foreignKey: "shoppingListId", parent: "ShoppingList" },
  { table: "PurchaseOrderItem", foreignKey: "purchaseOrderId", parent: "PurchaseOrder" },
  { table: "PurchaseOrderAdditionalCost", foreignKey: "purchaseOrderId", parent: "PurchaseOrder" },
  { table: "WorkspaceMemberRole", foreignKey: "workspaceMemberId", parent: "WorkspaceMember" },
  { table: "RolePermission", foreignKey: "roleId", parent: "Role" },
  { table: "WorkspaceInvitationRole", foreignKey: "invitationId", parent: "WorkspaceInvitation" },
  { table: "OAuthAuthorizationCode", foreignKey: "grantId", parent: "OAuthGrant" },
  { table: "OAuthToken", foreignKey: "grantId", parent: "OAuthGrant" }
] as const;

export type StorageUsage = {
  /** The whole database, in bytes. */
  databaseBytes: number;
  workspaces: { id: string; name: string; slug: string; bytes: number }[];
  users: { id: string; email: string; bytes: number }[];
};

function quoteIdentifier(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

/** The statement that sums one workspace's row data; `$1` is the workspace's id. */
async function workspaceBytesStatement(): Promise<string> {
  const tables = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND column_name = 'workspaceId'
    ORDER BY table_name`;

  const parts = [
    `SELECT pg_column_size(w.*)::bigint AS bytes FROM "Workspace" w WHERE w."id" = $1`,
    ...tables.map(
      ({ table_name }) =>
        `SELECT SUM(pg_column_size(t.*))::bigint FROM ${quoteIdentifier(table_name)} t WHERE t."workspaceId" = $1`
    ),
    ...CHILD_TABLES.map(
      ({ table, foreignKey, parent }) =>
        `SELECT SUM(pg_column_size(c.*))::bigint FROM ${quoteIdentifier(table)} c JOIN ${quoteIdentifier(parent)} p ON p."id" = c.${quoteIdentifier(foreignKey)} WHERE p."workspaceId" = $1`
    )
  ];

  // Identifiers come from the database's own catalog and the constant list above, never from input.
  return `SELECT COALESCE(SUM(bytes), 0)::bigint AS bytes FROM (${parts.join(" UNION ALL ")}) s`;
}

async function measureWorkspaceBytes(statement: string, workspaceId: string): Promise<number> {
  const rows = await workspaceDb(workspaceId).$queryRawUnsafe<{ bytes: bigint }[]>(statement, workspaceId);

  return Number(rows[0]?.bytes ?? 0);
}

/** Bytes of row data of one workspace. */
export async function getWorkspaceBytes(workspaceId: string): Promise<number> {
  return measureWorkspaceBytes(await workspaceBytesStatement(), workspaceId);
}

export async function getStorageUsage(): Promise<StorageUsage> {
  const directory = instanceTaskDb("workspace-directory");
  const [[database], statement, workspaces, users] = await Promise.all([
    prisma.$queryRaw<{ bytes: bigint }[]>`SELECT pg_database_size(current_database())::bigint AS bytes`,
    workspaceBytesStatement(),
    directory.workspace.findMany({
      select: { id: true, name: true, slug: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    }),
    directory.user.findMany({
      select: { id: true, email: true, memberships: { select: { workspaceId: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    })
  ]);

  // One workspace at a time, each in a session of its own.
  const bytesByWorkspace = new Map<string, number>();

  for (const workspace of workspaces) {
    bytesByWorkspace.set(workspace.id, await measureWorkspaceBytes(statement, workspace.id));
  }

  const workspaceBytes = (id: string) => bytesByWorkspace.get(id) ?? 0;

  return {
    databaseBytes: Number(database?.bytes ?? 0),
    workspaces: workspaces.map((workspace) => ({ ...workspace, bytes: workspaceBytes(workspace.id) })),
    users: users.map((user) => ({
      id: user.id,
      email: user.email,
      bytes: user.memberships.reduce((sum, { workspaceId }) => sum + workspaceBytes(workspaceId), 0)
    }))
  };
}
