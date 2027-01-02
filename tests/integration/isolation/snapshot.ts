import { prisma } from "../ownerPrisma";

/**
 * Every row that belongs to one workspace (#551): the workspace itself, every table with a
 * `workspaceId` column (read from the database's catalog, so a new table is included without a
 * change here), the child tables that reach a workspace only through a parent row, and the owner's
 * user row. The isolation suite compares the second workspace's rows before and after every probe,
 * and searches the first workspace's rows for the second one's identifiers.
 */

/** Tables without `workspaceId` that belong to a workspace through a parent that has it. */
const CHILD_TABLES = [
  { table: "AttributeChoiceOption", foreignKey: "attributeId", parent: "Attribute" },
  { table: "OrganizationRole", foreignKey: "organizationId", parent: "Organization" },
  { table: "ShoppingListItem", foreignKey: "shoppingListId", parent: "ShoppingList" },
  { table: "PurchaseOrderItem", foreignKey: "purchaseOrderId", parent: "PurchaseOrder" },
  { table: "PurchaseOrderAdditionalCost", foreignKey: "purchaseOrderId", parent: "PurchaseOrder" },
  { table: "PartSupplierPriceBreak", foreignKey: "priceId", parent: "PartSupplierPrice" },
  { table: "WorkspaceMemberRole", foreignKey: "workspaceMemberId", parent: "WorkspaceMember" },
  { table: "RolePermission", foreignKey: "roleId", parent: "Role" },
  { table: "OAuthAuthorizationCode", foreignKey: "grantId", parent: "OAuthGrant" },
  { table: "OAuthToken", foreignKey: "grantId", parent: "OAuthGrant" },
  { table: "FeedbackAttachment", foreignKey: "reportId", parent: "FeedbackReport" },
  { table: "FeedbackComment", foreignKey: "reportId", parent: "FeedbackReport" },
  { table: "WorkspaceInvitationRole", foreignKey: "invitationId", parent: "WorkspaceInvitation" }
] as const;

/**
 * Tables that hold no workspace's data, or hold it only through the tables above: the suite's
 * completeness test fails when a table is in none of the lists, so a new child table is not missed.
 */
export const TABLES_WITHOUT_WORKSPACE_ROWS: Record<string, string> = {
  Account: "a user's sign-in credentials (Better Auth); the user row is compared",
  Session: "a user's sessions (Better Auth); the first person signs in, the second does not",
  Verification: "Better Auth's verification values, not tied to a workspace",
  User: "compared for the second workspace's owner (`ownerUserId`)",
  Workspace: "compared: the workspace row itself",
  ExchangeRate: "the instance-wide published rates, shared by every workspace by design",
  InstanceSettings: "instance-wide settings, read and changed only by the instance administrator",
  OAuthClient: "a registered app (client), not a workspace's data; its grants are compared",
  Permission: "the fixed list of permission keys",
  SignUpInvitation: "instance-wide sign-up invitations, the instance administrator's",
  RateLimit: "sign-in rate limits, keyed by address and path; no workspace data",
  RateLimitWindow: "the app's own rate-limit counters (#550), keyed by limit and caller; no workspace data",
  SpentWorkspaceGrant: "identifiers of used workspace creation grants (#552, ADR 0045 § 6), instance-wide; no workspace data",
  StoredObject: "what the file store holds (#910), under random names and without a workspace; the files are compared",
  _prisma_migrations: "the migration history"
};

export const CHILD_TABLE_NAMES: readonly string[] = CHILD_TABLES.map(({ table }) => table);

function quote(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

export async function tablesWithWorkspaceId(): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND column_name = 'workspaceId'
    ORDER BY table_name`;

  return rows.map(({ table_name }) => table_name);
}

export async function allTables(): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
    ORDER BY table_name`;

  return rows.map(({ table_name }) => table_name);
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "bigint") return item.toString();
    if (item instanceof Uint8Array) return Buffer.from(item).toString("base64");
    return item;
  });
}

export type WorkspaceRows = Record<string, string[]>;

/** The workspace's rows by table, each row as JSON, sorted so two reads compare as equal. */
export async function readWorkspaceRows(workspaceId: string, ownerUserId: string): Promise<WorkspaceRows> {
  const queries: Array<[string, string, unknown[]]> = [
    ["Workspace", `SELECT t.* FROM "Workspace" t WHERE t."id" = $1`, [workspaceId]],
    ["User", `SELECT t.* FROM "User" t WHERE t."id" = $1`, [ownerUserId]],
    ...(await tablesWithWorkspaceId()).map((table): [string, string, unknown[]] => [
      table,
      `SELECT t.* FROM ${quote(table)} t WHERE t."workspaceId" = $1`,
      [workspaceId]
    ]),
    ...CHILD_TABLES.map(({ table, foreignKey, parent }): [string, string, unknown[]] => [
      table,
      `SELECT c.* FROM ${quote(table)} c JOIN ${quote(parent)} p ON p."id" = c.${quote(foreignKey)} WHERE p."workspaceId" = $1`,
      [workspaceId]
    ])
  ];
  const rows: WorkspaceRows = {};

  // Identifiers come from the database's own catalog and the constant list above, never from input.
  for (const [table, sql, values] of queries) {
    const found = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(sql, ...values);

    rows[table] = found.map(stableJson).sort();
  }

  return rows;
}

/**
 * What the second workspace must never show the first person: the id of every row it holds, its
 * slug, its owner's id and email, and the random marker in the names the fixture gave it.
 */
export async function workspaceSecrets(
  workspaceId: string,
  ownerUserId: string,
  extra: readonly string[]
): Promise<string[]> {
  const rows = await readWorkspaceRows(workspaceId, ownerUserId);
  const secrets = new Set<string>(extra);

  for (const table of Object.values(rows)) {
    for (const row of table) {
      const { id } = JSON.parse(row) as { id?: unknown };

      if (typeof id === "string") secrets.add(id);
    }
  }

  return [...secrets].filter((secret) => secret.length >= 8);
}

/** The secrets that occur in a value, as text. */
export function findSecrets(value: unknown, secrets: readonly string[]): string[] {
  const text = typeof value === "string" ? value : (stableJson(value) ?? "");

  return secrets.filter((secret) => text.includes(secret));
}
