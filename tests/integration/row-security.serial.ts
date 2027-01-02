import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { Client } from "pg";

import type { Prisma } from "../../src/generated/prisma/client";
import { getAppDatabaseRole, getMigrationDatabaseRole } from "../../src/server/db/databaseRoles";
import {
  enterWorkspace,
  instanceTaskDb,
  prisma as instanceDb,
  readUser,
  readWorkspace,
  userDb,
  withUserScope,
  workspaceDb
} from "../../src/server/db/prisma";
import { createIsolationSide, type IsolationSide } from "./isolation/fixture";
import { prisma } from "./ownerPrisma";

/**
 * Workspace isolation, straight against the database (#554, ADR 0047).
 *
 * The isolation suite (#551, `workspace-isolation.serial.ts`) proves at the application's edge that
 * one workspace's caller cannot reach another's records. This file proves the layer under it: the
 * database itself gives the app's role a workspace's rows only in a session that acts for that
 * workspace, whatever the application asks for. It connects with `pg`, as the app's role, and sends
 * SQL the application never would.
 *
 * It also is the list the ADR points at: which tables are protected, which are the instance's own
 * and why, and every policy that lets a session read across workspaces, each tested by name. A table
 * or a policy that is in the database and not in these lists fails here.
 *
 * Serial: it fills two workspaces with a record of every kind, which parallel files would see.
 */

/** Tables whose rows carry their workspace in `workspaceId`. */
const WORKSPACE_TABLES = [
  "AppliedRequest",
  "Attribute",
  "BomLineItem",
  "BomMatcher",
  "Build",
  "BuildDesignatorAssignment",
  "BuildLineAllocation",
  "BuildLineItem",
  "BuildUnitReceipt",
  "CategoryAttribute",
  "Design",
  "DesignParameter",
  "DesignRevision",
  "DesignVariant",
  "DesignVariantValue",
  "Equipment",
  "EquipmentHistoryEntry",
  "InventoryEntry",
  "Organization",
  "Part",
  "PartAttributeFurtherOption",
  "PartAttributeValue",
  "PartCategory",
  "PartCategoryClosure",
  "PartConditionCost",
  "PartLocationStock",
  "PartSupplierPrice",
  "PartSupplierPriceCheck",
  "PurchaseOrder",
  "PurchaseOrderCostPart",
  "PurchaseOrderCostShare",
  "PurchaseOrderEquipment",
  "PurchaseOrderParcel",
  "PurchaseOrderReceipt",
  "PurchaseOrderReceiptLine",
  "PurchaseOrderReceiptPart",
  "PurchaseOrderReturn",
  "Role",
  "ShoppingList",
  "StorageLocation",
  "StoredFile",
  "SupplierAttributeIgnoreStat",
  "SupplierAttributeMappingStat",
  "SupplierCategoryMappingStat",
  "SupplierManufacturerMappingStat",
  "SupplierValueMappingStat",
  "Unit",
  "WorkspaceAttribute",
  "WorkspaceDigiKeyIntegration",
  "WorkspaceExchangeRate",
  "WorkspaceInvitation",
  "WorkspaceMember",
  "WorkspaceTmeCategoryCache",
  "WorkspaceTmeIntegration"
] as const;

/** Tables whose rows belong to a workspace through their parent row. */
const CHILD_TABLES: Record<string, { foreignKey: string; parent: string }> = {
  AttributeChoiceOption: { foreignKey: "attributeId", parent: "Attribute" },
  OrganizationRole: { foreignKey: "organizationId", parent: "Organization" },
  PartSupplierPriceBreak: { foreignKey: "priceId", parent: "PartSupplierPrice" },
  PurchaseOrderAdditionalCost: { foreignKey: "purchaseOrderId", parent: "PurchaseOrder" },
  PurchaseOrderItem: { foreignKey: "purchaseOrderId", parent: "PurchaseOrder" },
  RolePermission: { foreignKey: "roleId", parent: "Role" },
  ShoppingListItem: { foreignKey: "shoppingListId", parent: "ShoppingList" },
  WorkspaceMemberRole: { foreignKey: "workspaceMemberId", parent: "WorkspaceMember" },
  WorkspaceInvitationRole: { foreignKey: "invitationId", parent: "WorkspaceInvitation" }
};

const PROTECTED_TABLES: readonly string[] = ["Workspace", ...WORKSPACE_TABLES, ...Object.keys(CHILD_TABLES)];

/**
 * The instance's own tables: no row-level security, each for its reason. They hold no workspace's
 * records; where one names a workspace, it is a person's or the operator's row about it.
 */
const INSTANCE_TABLES: Record<string, string> = {
  User: "an account of the instance; a person exists before and outside any workspace",
  Account: "a person's sign-in credentials (the sign-in library's)",
  Session: "a person's sessions, found by their cookie before anyone is known",
  Verification: "the sign-in library's verification values",
  RateLimit: "the sign-in library's request counters, keyed by address and path",
  RateLimitWindow: "the app's own request counters, keyed by limit and caller",
  SpentWorkspaceGrant: "identifiers of used workspace creation grants; read before the workspace exists",
  Permission: "the fixed list of permission keys, the same for every workspace",
  ExchangeRate: "the published exchange rates, shared by every workspace by design",
  InstanceSettings: "the instance's settings",
  SignUpInvitation: "invitations to open an account on the instance",
  ApiToken: "a person's credential, found by its secret before anyone is known; it may reach several workspaces",
  ApiTokenWorkspace: "which workspaces a person's token reaches: the token's scope, not a workspace's record",
  OAuthClient: "a registered app, known to the whole instance",
  OAuthGrant: "a person's connection to an app, found by its token before anyone is known",
  OAuthGrantWorkspace: "which workspaces a person's connected app reaches",
  OAuthAuthorizationCode: "a connection's one-time code, found by its secret",
  OAuthToken: "a connection's tokens, found by their secret",
  FeedbackReport: "a report to the instance's operator; it may name the workspace it was sent from",
  FeedbackComment: "the conversation on a report to the operator",
  FeedbackAttachment: "the files of a report to the operator",
  StoredObject:
    "what the file store holds, under random names: it names no workspace, and its clean-up must see every row (ADR 0057)",
  _prisma_migrations: "the migration history; the app's role may only read it"
};

/**
 * Every policy other than a table's `workspace_scope`: the ways a session reads rows without acting
 * for their workspace. All of them are read-only. Each has its own test below.
 */
const WAYS_THROUGH: readonly (readonly [table: string, policy: string])[] = [
  // A person's own scope (`oso.user_id`): their memberships and the workspaces behind them.
  ["Workspace", "user_scope"],
  ["WorkspaceMember", "user_scope"],
  // The administration panel's directory (`oso.instance_task` = workspace-directory).
  ["Workspace", "workspace_directory"],
  ["WorkspaceMember", "workspace_directory"],
  ["WorkspaceMemberRole", "workspace_directory"],
  ["Role", "workspace_directory"],
  // Whether an address is taken, before a workspace is created at it (workspace-address).
  ["Workspace", "workspace_address"],
  // The worker's search for archived workspaces whose retention has run out (retention-sweep).
  ["Workspace", "retention_sweep"],
  // An invited person's invitations, and the workspace behind one (workspace-invitation, #58).
  ["WorkspaceInvitation", "workspace_invitation"],
  ["Workspace", "workspace_invitation"],
  // The worker's search for pictures whose smaller versions are still to be made (picture-preparation, #910).
  ["StoredFile", "picture_preparation"]
];

const RLS_REFUSED = "42501";

function quote(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

/** The rows of `table` (alias `t`) that belong to the workspace `$1`. */
function inWorkspace(table: string) {
  if (table === "Workspace") {
    return `t."id" = $1`;
  }

  const child = CHILD_TABLES[table];

  if (child) {
    return `EXISTS (SELECT 1 FROM ${quote(child.parent)} p WHERE p."id" = t.${quote(child.foreignKey)} AND p."workspaceId" = $1)`;
  }

  return `t."workspaceId" = $1`;
}

type Scope = { workspace?: string; user?: string; task?: string };

const app = getAppDatabaseRole();
const migration = getMigrationDatabaseRole();

function appClient() {
  const url = new URL(app.url);

  // Prisma's parameter, unknown to the server.
  url.searchParams.delete("schema");

  return new Client({ connectionString: url.toString() });
}

/** Runs `fn` as the app's role in one transaction with the given settings, then rolls it back. */
async function asApp<T>(scope: Scope, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = appClient();

  await client.connect();

  try {
    await client.query("BEGIN");

    if (scope.workspace) await client.query("SELECT set_config('oso.workspace_id', $1, true)", [scope.workspace]);
    if (scope.user) await client.query("SELECT set_config('oso.user_id', $1, true)", [scope.user]);
    if (scope.task) await client.query("SELECT set_config('oso.instance_task', $1, true)", [scope.task]);

    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end();
  }
}

/** A statement that may be refused: its row count, or the error's SQLSTATE; the transaction goes on. */
async function attempt(client: Client, sql: string, params: unknown[] = []) {
  await client.query("SAVEPOINT attempt");

  try {
    const result = await client.query(sql, params);

    await client.query("RELEASE SAVEPOINT attempt");

    return { rows: result.rowCount ?? 0, code: null as string | null };
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT attempt");

    return { rows: 0, code: String((error as { code?: string }).code ?? "unknown") };
  }
}

async function count(client: Client, sql: string, params: unknown[] = []) {
  const { rows } = await client.query<{ count: string }>(sql, params);

  return Number(rows[0].count);
}

async function ownerCount(table: string, workspaceId: string) {
  const rows = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
    `SELECT count(*) AS count FROM ${quote(table)} t WHERE ${inWorkspace(table)}`,
    workspaceId
  );

  return Number(rows[0].count);
}

/** The columns of `table` a statement may set (not the generated ones), in order. */
async function writableColumns(table: string) {
  const rows = await prisma.$queryRaw<{ name: string }[]>`
    SELECT attname AS name FROM pg_attribute
    WHERE attrelid = ${quote(table)}::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''
    ORDER BY attnum`;

  return rows.map(({ name }) => quote(name));
}

/** A column every table has: its first one, quoted. */
async function firstColumn(table: string) {
  return (await writableColumns(table))[0];
}

/** An insert of one whole row, given as JSON in `$1`: a row copied from another place. */
async function copyStatement(table: string) {
  const columns = (await writableColumns(table)).join(", ");

  return `INSERT INTO ${quote(table)} (${columns}) SELECT ${columns} FROM json_populate_record(null::${quote(table)}, $1::json)`;
}

type CatalogTable = { name: string; protected: boolean };

/** What is wrong with the tables' protection, as a list of sentences; empty when nothing is. */
function coverageProblems(tables: readonly CatalogTable[], scopePolicies: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const names = new Set(tables.map(({ name }) => name));

  for (const table of tables) {
    const listedProtected = PROTECTED_TABLES.includes(table.name);
    const listedInstance = table.name in INSTANCE_TABLES;

    if (!listedProtected && !listedInstance) {
      problems.push(
        `${table.name} is neither protected nor listed as the instance's own: give it a workspace_scope policy in its migration, or a reason in INSTANCE_TABLES and the ADR`
      );
    } else if (listedProtected && (!table.protected || !scopePolicies.has(table.name))) {
      problems.push(`${table.name} holds a workspace's rows and has no row-level security with a workspace_scope policy`);
    } else if (listedInstance && table.protected) {
      problems.push(`${table.name} is listed as the instance's own and has row-level security`);
    }
  }

  for (const name of [...PROTECTED_TABLES, ...Object.keys(INSTANCE_TABLES)]) {
    if (!names.has(name)) {
      problems.push(`${name} is listed here and is not a table of the schema`);
    }
  }

  return problems;
}

// The fixture also sends a feedback report, which is off by default (#546).
process.env.OSO_FEEDBACK_ENABLED = "1";

let a: IsolationSide;
let b: IsolationSide;

before(async () => {
  a = await createIsolationSide("rls-a", { supplierRecords: true });
  b = await createIsolationSide("rls-b", { supplierRecords: true });
});

after(async () => {
  await prisma.$disconnect();
});

describe("every table is protected, or the instance's own for a stated reason", () => {
  async function readCatalog() {
    const tables = await prisma.$queryRaw<{ name: string; protected: boolean; forced: boolean }[]>`
      SELECT c.relname AS name, c.relrowsecurity AS protected, c.relforcerowsecurity AS forced
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p')
      ORDER BY c.relname`;
    const policies = await prisma.$queryRaw<
      { table: string; policy: string; command: string; permissive: string; roles: string[]; check: string | null }[]
    >`
      SELECT tablename AS "table", policyname AS policy, cmd AS command, permissive, roles::text[] AS roles,
             with_check AS "check"
      FROM pg_policies WHERE schemaname = current_schema()
      ORDER BY tablename, policyname`;

    return { tables, policies };
  }

  test("no table is left out, and none is in both lists", async () => {
    const { tables, policies } = await readCatalog();
    const scopePolicies = new Set(
      policies.filter(({ policy, command }) => policy === "workspace_scope" && command === "ALL").map(({ table }) => table)
    );

    assert.deepEqual(coverageProblems(tables, scopePolicies), []);
    assert.equal(new Set([...PROTECTED_TABLES, ...Object.keys(INSTANCE_TABLES)]).size, tables.length);
  });

  test("a table added without a policy fails the check, and so does one whose policy was dropped", async () => {
    const { tables, policies } = await readCatalog();
    const scopePolicies = new Set(policies.filter(({ policy }) => policy === "workspace_scope").map(({ table }) => table));

    assert.match(
      coverageProblems([...tables, { name: "ServiceNote", protected: false }], scopePolicies).join("\n"),
      /ServiceNote is neither protected nor listed/
    );
    assert.match(
      coverageProblems(
        tables.map((table) => (table.name === "Part" ? { ...table, protected: false } : table)),
        scopePolicies
      ).join("\n"),
      /Part holds a workspace's rows and has no row-level security/
    );
    assert.match(
      coverageProblems(tables, new Set([...scopePolicies].filter((name) => name !== "Unit"))).join("\n"),
      /Unit holds a workspace's rows and has no row-level security/
    );
  });

  test("the policies are the listed ones and no other", async () => {
    const { policies } = await readCatalog();
    const expected = [
      ...PROTECTED_TABLES.map((table) => `${table}: workspace_scope ALL`),
      ...WAYS_THROUGH.map(([table, policy]) => `${table}: ${policy} SELECT`)
    ].sort();

    assert.deepEqual(policies.map(({ table, policy, command }) => `${table}: ${policy} ${command}`).sort(), expected);

    for (const policy of policies) {
      assert.equal(policy.permissive, "PERMISSIVE", `${policy.table}.${policy.policy}`);
      assert.deepEqual(policy.roles, ["public"], `${policy.table}.${policy.policy} applies to every role`);
      // Only a session that acts for the workspace may write: no other policy carries a write check.
      assert.equal(policy.check !== null, policy.policy === "workspace_scope", `${policy.table}.${policy.policy}`);
    }
  });

  test("row security is not forced: the migration role, which owns the tables, is not bound", async () => {
    const { tables } = await readCatalog();

    assert.deepEqual(tables.filter(({ forced }) => forced).map(({ name }) => name), []);
    // The tests' own client is that role, and it sees both workspaces.
    assert.ok((await ownerCount("Part", a.ids.workspaceId)) > 0);
    assert.ok((await ownerCount("Part", b.ids.workspaceId)) > 0);
  });
});

describe("with the app's role and no workspace set", () => {
  for (const table of PROTECTED_TABLES) {
    test(`${table}: reading returns nothing and writing fails`, async () => {
      // Not vacuous: both workspaces have rows here.
      assert.ok((await ownerCount(table, a.ids.workspaceId)) > 0, `${table} has rows in the first workspace`);
      assert.ok((await ownerCount(table, b.ids.workspaceId)) > 0, `${table} has rows in the second workspace`);

      const [{ row }] = await prisma.$queryRawUnsafe<{ row: unknown }[]>(
        `SELECT row_to_json(t) AS row FROM ${quote(table)} t WHERE ${inWorkspace(table)} LIMIT 1`,
        a.ids.workspaceId
      );
      const copy = await copyStatement(table);
      const column = await firstColumn(table);

      await asApp({}, async (client) => {
        assert.equal(await count(client, `SELECT count(*) AS count FROM ${quote(table)}`), 0);
        assert.deepEqual(
          await attempt(client, `UPDATE ${quote(table)} t SET ${column} = t.${column}`),
          { rows: 0, code: null },
          "an update changes no row"
        );
        assert.deepEqual(await attempt(client, `DELETE FROM ${quote(table)}`), { rows: 0, code: null }, "a delete removes no row");
        assert.equal((await attempt(client, copy, [JSON.stringify(row)])).code, RLS_REFUSED, "an insert is refused");
        assert.equal((await attempt(client, `INSERT INTO ${quote(table)} DEFAULT VALUES`)).code, RLS_REFUSED);
      });
    });
  }
});

describe("with the app's role acting for one workspace", () => {
  for (const table of PROTECTED_TABLES) {
    test(`${table}: that workspace's rows and no other's`, async () => {
      const own = await ownerCount(table, a.ids.workspaceId);
      const [{ row }] = await prisma.$queryRawUnsafe<{ row: unknown }[]>(
        `SELECT row_to_json(t) AS row FROM ${quote(table)} t WHERE ${inWorkspace(table)} LIMIT 1`,
        b.ids.workspaceId
      );
      const copy = await copyStatement(table);
      const column = await firstColumn(table);

      await asApp({ workspace: a.ids.workspaceId }, async (client) => {
        assert.equal(await count(client, `SELECT count(*) AS count FROM ${quote(table)}`), own);
        assert.equal(
          await count(client, `SELECT count(*) AS count FROM ${quote(table)} t WHERE ${inWorkspace(table)}`, [b.ids.workspaceId]),
          0
        );
        // The other workspace's rows cannot be changed, removed, or added to.
        assert.deepEqual(
          await attempt(
            client,
            `UPDATE ${quote(table)} t SET ${column} = t.${column} WHERE ${inWorkspace(table)}`,
            [b.ids.workspaceId]
          ),
          { rows: 0, code: null }
        );
        assert.deepEqual(
          await attempt(client, `DELETE FROM ${quote(table)} t WHERE ${inWorkspace(table)}`, [b.ids.workspaceId]),
          { rows: 0, code: null }
        );
        assert.equal((await attempt(client, copy, [JSON.stringify(row)])).code, RLS_REFUSED);
      });

      // Its own workspace's row passes the policy: the copy fails on the row already being there.
      const [{ row: ownRow }] = await prisma.$queryRawUnsafe<{ row: unknown }[]>(
        `SELECT row_to_json(t) AS row FROM ${quote(table)} t WHERE ${inWorkspace(table)} LIMIT 1`,
        a.ids.workspaceId
      );

      await asApp({ workspace: a.ids.workspaceId }, async (client) => {
        assert.equal((await attempt(client, copy, [JSON.stringify(ownRow)])).code, "23505");
      });
    });
  }

  test("the setting ends with its transaction: the same connection then sees nothing again", async () => {
    const client = appClient();

    await client.connect();

    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('oso.workspace_id', $1, true)", [a.ids.workspaceId]);
      assert.ok((await count(client, `SELECT count(*) AS count FROM "Part"`)) > 0);
      await client.query("COMMIT");
      assert.equal(await count(client, `SELECT count(*) AS count FROM "Part"`), 0);
      await client.query("BEGIN");
      assert.equal(await count(client, `SELECT count(*) AS count FROM "Part"`), 0);
      await client.query("ROLLBACK");
    } finally {
      await client.end();
    }
  });
});

describe("the ways through, one by one", () => {
  /** Row counts of the membership tables and of two tables no way through opens. */
  async function visible(client: Client) {
    const tables = ["Workspace", "WorkspaceMember", "WorkspaceMemberRole", "Role", "RolePermission", "Part", "Unit"];
    const counts: Record<string, number> = {};

    for (const table of tables) {
      counts[table] = await count(client, `SELECT count(*) AS count FROM ${quote(table)}`);
    }

    return counts;
  }

  async function assertReadOnly(client: Client) {
    const workspaceRow = await prisma.$queryRawUnsafe<{ row: unknown }[]>(
      `SELECT row_to_json(t) AS row FROM "Workspace" t WHERE t."id" = $1`,
      a.ids.workspaceId
    );

    for (const table of ["Workspace", "WorkspaceMember", "WorkspaceMemberRole", "Role", "RolePermission"]) {
      const column = await firstColumn(table);

      assert.deepEqual(
        await attempt(client, `UPDATE ${quote(table)} t SET ${column} = t.${column}`),
        { rows: 0, code: null },
        `${table}: no update`
      );
      assert.deepEqual(await attempt(client, `DELETE FROM ${quote(table)}`), { rows: 0, code: null }, `${table}: no delete`);
    }

    assert.equal(
      (
        await attempt(
          client,
          await copyStatement("Workspace"),
          [JSON.stringify({ ...(workspaceRow[0].row as object), id: "c-new", slug: "rls-new" })]
        )
      ).code,
      RLS_REFUSED
    );
    assert.equal(
      (
        await attempt(client, `INSERT INTO "WorkspaceMember" ("id", "workspaceId", "userId") VALUES ('c-new', $1, $2)`, [
          b.ids.workspaceId,
          a.ids.userId
        ])
      ).code,
      RLS_REFUSED,
      "nobody makes themselves a member of a workspace"
    );
  }

  test("user_scope: a person reads their own memberships and workspaces, and nothing else", async () => {
    // A second member of the first workspace, so that "own" is narrower than "the workspace's".
    const member = await prisma.workspaceMember.create({
      data: { workspaceId: a.ids.workspaceId, userId: b.ids.userId },
      select: { id: true }
    });

    try {
      await asApp({ user: a.ids.userId }, async (client) => {
        const { rows: workspaces } = await client.query<{ id: string }>(`SELECT "id" FROM "Workspace"`);
        const { rows: memberships } = await client.query<{ userId: string }>(`SELECT "userId" FROM "WorkspaceMember"`);
        const counts = await visible(client);

        assert.deepEqual(workspaces.map(({ id }) => id), [a.ids.workspaceId]);
        assert.deepEqual(memberships.map(({ userId }) => userId), [a.ids.userId], "not the other member's row");
        // What the person may do there is the workspace's to say: read acting for it, not as the person.
        assert.deepEqual(counts, {
          Workspace: 1,
          WorkspaceMember: 1,
          WorkspaceMemberRole: 0,
          Role: 0,
          RolePermission: 0,
          Part: 0,
          Unit: 0
        });
        await assertReadOnly(client);
      });

      // The second person is a member of both, and still reads only their own rows of each.
      await asApp({ user: b.ids.userId }, async (client) => {
        const { rows: workspaces } = await client.query<{ id: string }>(`SELECT "id" FROM "Workspace" ORDER BY "id"`);
        const { rows: memberships } = await client.query<{ userId: string }>(`SELECT "userId" FROM "WorkspaceMember"`);

        assert.deepEqual(workspaces.map(({ id }) => id), [a.ids.workspaceId, b.ids.workspaceId].sort());
        assert.deepEqual([...new Set(memberships.map(({ userId }) => userId))], [b.ids.userId]);
      });
    } finally {
      await prisma.workspaceMember.delete({ where: { id: member.id } });
    }
  });

  test("workspace_directory: the workspaces, their members and the members' roles; no permissions, no records", async () => {
    const all = {
      Workspace: await prisma.workspace.count(),
      WorkspaceMember: await prisma.workspaceMember.count(),
      WorkspaceMemberRole: await prisma.workspaceMemberRole.count(),
      Role: await prisma.role.count()
    };

    await asApp({ task: "workspace-directory" }, async (client) => {
      assert.deepEqual(await visible(client), { ...all, RolePermission: 0, Part: 0, Unit: 0 });
      await assertReadOnly(client);
    });
  });

  test("workspace_address: the workspaces' own rows and nothing in them", async () => {
    await asApp({ task: "workspace-address" }, async (client) => {
      const counts = await visible(client);

      assert.equal(counts.Workspace, await prisma.workspace.count());
      assert.equal(
        await count(client, `SELECT count(*) AS count FROM "Workspace" WHERE "slug" = $1`, [b.ids.workspaceSlug]),
        1
      );
      assert.deepEqual({ ...counts, Workspace: 0 }, {
        Workspace: 0,
        WorkspaceMember: 0,
        WorkspaceMemberRole: 0,
        Role: 0,
        RolePermission: 0,
        Part: 0,
        Unit: 0
      });
      await assertReadOnly(client);
    });
  });

  test("retention_sweep: archived workspaces' own rows and nothing else", async () => {
    await prisma.workspace.update({ where: { id: b.ids.workspaceId }, data: { archivedAt: new Date() } });

    try {
      await asApp({ task: "retention-sweep" }, async (client) => {
        const { rows } = await client.query<{ id: string; archivedAt: Date | null }>(`SELECT "id", "archivedAt" FROM "Workspace"`);
        const counts = await visible(client);

        assert.ok(rows.some(({ id }) => id === b.ids.workspaceId));
        assert.ok(!rows.some(({ id }) => id === a.ids.workspaceId), "a workspace in use is not the sweep's to see");
        assert.ok(rows.every(({ archivedAt }) => archivedAt !== null));
        assert.deepEqual({ ...counts, Workspace: 0 }, {
          Workspace: 0,
          WorkspaceMember: 0,
          WorkspaceMemberRole: 0,
          Role: 0,
          RolePermission: 0,
          Part: 0,
          Unit: 0
        });
        await assertReadOnly(client);
      });
    } finally {
      await prisma.workspace.update({ where: { id: b.ids.workspaceId }, data: { archivedAt: null } });
    }
  });

  test("workspace_invitation: the invitations and the workspaces behind them; nothing in them, not their roles", async () => {
    const invitations = await prisma.workspaceInvitation.count();
    const behind = await prisma.workspace.count({ where: { invitations: { some: {} } } });
    const without = await prisma.workspace.create({
      data: { name: "RLS no invitation", slug: `rls-no-invitation-${Date.now()}` },
      select: { id: true }
    });

    try {
      await asApp({ task: "workspace-invitation" }, async (client) => {
        const counts = await visible(client);
        const { rows } = await client.query<{ id: string }>(`SELECT "id" FROM "Workspace"`);

        assert.ok(invitations >= 2, "both workspaces have an invitation");
        assert.equal(await count(client, `SELECT count(*) AS count FROM "WorkspaceInvitation"`), invitations);
        assert.equal(await count(client, `SELECT count(*) AS count FROM "WorkspaceInvitationRole"`), 0, "not their roles");
        assert.equal(counts.Workspace, behind);
        assert.ok(rows.some(({ id }) => id === b.ids.workspaceId));
        assert.ok(!rows.some(({ id }) => id === without.id), "a workspace without an invitation is not shown");
        assert.deepEqual({ ...counts, Workspace: 0 }, {
          Workspace: 0,
          WorkspaceMember: 0,
          WorkspaceMemberRole: 0,
          Role: 0,
          RolePermission: 0,
          Part: 0,
          Unit: 0
        });
        await assertReadOnly(client);

        const column = await firstColumn("WorkspaceInvitation");
        assert.deepEqual(
          await attempt(client, `UPDATE "WorkspaceInvitation" t SET ${column} = t.${column}`),
          { rows: 0, code: null },
          "no update"
        );
        assert.deepEqual(await attempt(client, `DELETE FROM "WorkspaceInvitation"`), { rows: 0, code: null }, "no delete");
        assert.equal(
          (
            await attempt(
              client,
              `INSERT INTO "WorkspaceInvitation" ("id", "workspaceId", "email", "expiresAt") VALUES ('c-new', $1, 'x@example.test', now())`,
              [b.ids.workspaceId]
            )
          ).code,
          RLS_REFUSED,
          "nobody invites themselves"
        );
      });
    } finally {
      await prisma.workspace.delete({ where: { id: without.id } });
    }
  });

  test("picture_preparation: the pictures still in preparation, in any workspace, and nothing else", async () => {
    const picture = await prisma.storedFile.create({
      data: { workspaceId: b.ids.workspaceId, name: "a.jpg", contentType: "image/jpeg", size: 1, pictureState: "PREPARING" },
      select: { id: true }
    });

    try {
      await asApp({ task: "picture-preparation" }, async (client) => {
        const { rows } = await client.query<{ id: string; pictureState: string }>(`SELECT "id", "pictureState" FROM "StoredFile"`);
        const column = await firstColumn("StoredFile");

        assert.ok(rows.some(({ id }) => id === picture.id));
        assert.ok(rows.every(({ pictureState }) => pictureState === "PREPARING"), "not the files that need nothing");
        assert.deepEqual(await visible(client), {
          Workspace: 0,
          WorkspaceMember: 0,
          WorkspaceMemberRole: 0,
          Role: 0,
          RolePermission: 0,
          Part: 0,
          Unit: 0
        });
        assert.deepEqual(
          await attempt(client, `UPDATE "StoredFile" t SET ${column} = t.${column}`),
          { rows: 0, code: null },
          "no update"
        );
        assert.deepEqual(await attempt(client, `DELETE FROM "StoredFile"`), { rows: 0, code: null }, "no delete");
      });
    } finally {
      await prisma.storedFile.delete({ where: { id: picture.id } });
    }
  });

  test("a task that has no policy opens nothing, and neither does a made-up setting", async () => {
    const nothing = { Workspace: 0, WorkspaceMember: 0, WorkspaceMemberRole: 0, Role: 0, RolePermission: 0, Part: 0, Unit: 0 };

    await asApp({ task: "everything" }, async (client) => assert.deepEqual(await visible(client), nothing));
    await asApp({ task: "*" }, async (client) => assert.deepEqual(await visible(client), nothing));
    await asApp({ workspace: "%" }, async (client) => assert.deepEqual(await visible(client), nothing));
    await asApp({}, async (client) => {
      await client.query("SELECT set_config('oso.bypass', 'on', true)");
      assert.deepEqual(await visible(client), nothing);
    });
  });
});

describe("the app's role cannot change the schema or step around the policies", () => {
  const refused: readonly (readonly [what: string, sql: string])[] = [
    ["create a table", `CREATE TABLE "RlsProbe" ("id" text)`],
    ["add a column", `ALTER TABLE "Part" ADD COLUMN "rlsProbe" text`],
    ["drop a table", `DROP TABLE "Unit"`],
    ["empty a table", `TRUNCATE "Part" CASCADE`],
    ["create an index", `CREATE INDEX "RlsProbe_idx" ON "Part" ("description")`],
    ["switch row security off for a table", `ALTER TABLE "Part" DISABLE ROW LEVEL SECURITY`],
    ["add a policy", `CREATE POLICY rls_probe ON "Part" USING (true)`],
    ["drop a policy", `DROP POLICY workspace_scope ON "Part"`],
    ["take a table over", `ALTER TABLE "Part" OWNER TO CURRENT_USER`],
    ["add a trigger", `CREATE TRIGGER rls_probe BEFORE INSERT ON "Part" FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger()`],
    ["write the migration history", `DELETE FROM "_prisma_migrations"`],
    ["become the migration role", `SET ROLE ${quote(migration.name)}`],
    ["give itself the right to bypass", `ALTER ROLE CURRENT_USER BYPASSRLS`],
    ["create a role", `CREATE ROLE rls_probe_role`]
  ];

  for (const [what, sql] of refused) {
    test(`it cannot ${what}`, async () => {
      await asApp({ workspace: a.ids.workspaceId }, async (client) => {
        assert.equal((await attempt(client, sql)).code, RLS_REFUSED);
      });
    });
  }

  test("asking for row security to be off is an error, not a way around it", async () => {
    await asApp({}, async (client) => {
      await client.query("SET LOCAL row_security = off");
      assert.equal((await attempt(client, `SELECT count(*) FROM "Part"`)).code, RLS_REFUSED);
    });
  });

  test("it is an ordinary role, the tables are the migration role's, and the migration history is read-only to it", async () => {
    await asApp({}, async (client) => {
      const { rows } = await client.query<{ role: string; rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcreatedb: boolean }>(
        `SELECT current_user AS role, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user`
      );

      assert.deepEqual(rows, [
        { role: app.name, rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false }
      ]);
      assert.ok((await count(client, `SELECT count(*) AS count FROM "_prisma_migrations"`)) > 0);
    });

    const owners = await prisma.$queryRaw<{ owner: string }[]>`
      SELECT DISTINCT tableowner::text AS owner FROM pg_tables WHERE schemaname = current_schema()`;

    assert.deepEqual(owners, [{ owner: migration.name }]);
    assert.notEqual(app.name, migration.name);
  });
});

describe("the app's database handles", () => {
  const partsOf = (workspaceId: string) => prisma.part.count({ where: { workspaceId } });

  test("the instance handle sees no workspace's rows, in SQL of its own either", async () => {
    const [{ count: parts }] = await instanceDb.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "Part"`;
    const [{ count: workspaces }] = await instanceDb.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "Workspace"`;

    assert.equal(Number(parts), 0);
    assert.equal(Number(workspaces), 0);
    assert.ok((await instanceDb.user.count()) >= 2, "the instance's own tables are its to read");
  });

  test("a workspace handle reads and writes its workspace, whatever the query asks for", async () => {
    const db = workspaceDb(a.ids.workspaceId);

    assert.equal(await db.part.count(), await partsOf(a.ids.workspaceId));
    assert.equal(await db.part.count({ where: { workspaceId: b.ids.workspaceId } }), 0);
    assert.equal(await db.part.findUnique({ where: { id: b.ids.partId } }), null);
    assert.equal((await db.part.updateMany({ where: { id: b.ids.partId }, data: { description: "taken" } })).count, 0);
    assert.equal((await db.part.deleteMany({ where: { workspaceId: b.ids.workspaceId } })).count, 0);
    await assert.rejects(
      db.unit.create({
        data: { workspaceId: b.ids.workspaceId, name: "Rls", normalizedName: `rls-${a.marker}`, symbol: "rls", allowsFraction: false }
      }),
      /row-level security/
    );

    const [{ count: raw }] = await db.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "Part"`;

    assert.equal(Number(raw), await partsOf(a.ids.workspaceId));
    assert.equal(await partsOf(b.ids.workspaceId), await workspaceDb(b.ids.workspaceId).part.count());
  });

  test("a transaction of a handle acts for its workspace from its first statement to its last", async () => {
    const seen = await workspaceDb(a.ids.workspaceId).$transaction(async (tx) => ({
      own: await tx.part.count(),
      other: await tx.part.count({ where: { workspaceId: b.ids.workspaceId } }),
      workspaces: (await tx.workspace.findMany({ select: { id: true } })).map(({ id }) => id)
    }));

    assert.deepEqual(seen, { own: await partsOf(a.ids.workspaceId), other: 0, workspaces: [a.ids.workspaceId] });
  });

  test("handles used at the same moment never see each other's workspace", async () => {
    const expected = { [a.ids.workspaceId]: await partsOf(a.ids.workspaceId), [b.ids.workspaceId]: await partsOf(b.ids.workspaceId) };
    const runs = Array.from({ length: 240 }, async (_, index) => {
      if (index % 3 === 2) {
        const [{ count: unscoped }] = await instanceDb.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "Part"`;

        return Number(unscoped) === 0;
      }

      const workspaceId = index % 3 === 0 ? a.ids.workspaceId : b.ids.workspaceId;
      const rows = await workspaceDb(workspaceId).part.findMany({ select: { workspaceId: true } });

      return rows.length === expected[workspaceId] && rows.every((row) => row.workspaceId === workspaceId);
    });

    assert.ok((await Promise.all(runs)).every(Boolean));
  });

  test("reads that share a transaction see their own workspace only, however many run at once", async () => {
    const expected = { [a.ids.workspaceId]: await partsOf(a.ids.workspaceId), [b.ids.workspaceId]: await partsOf(b.ids.workspaceId) };
    // Far more than there are connections, so each one is handed from workspace to workspace, to a
    // person and to the instance's own reads while the `COMMIT` before it has only just ended.
    const runs = Array.from({ length: 240 }, async (_, index) => {
      const [side, other] = index % 2 === 0 ? [a, b] : [b, a];

      if (index % 8 === 6) {
        return (await instanceDb.$queryRaw<unknown[]>`SELECT 1 FROM "Part" LIMIT 1`).length === 0;
      }

      if (index % 8 === 7) {
        const mine = await readUser(side.ids.userId, (tx) => tx.workspace.findMany({ select: { id: true } }));

        return mine.length === 1 && mine[0]!.id === side.ids.workspaceId;
      }

      return readWorkspace(side.ids.workspaceId, async (tx) => {
        const rows = await tx.part.findMany({ select: { workspaceId: true } });
        const theirs = await tx.part.findUnique({ where: { id: other.ids.partId } });
        const [{ count: raw }] = await tx.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "Part"`;

        return (
          theirs === null &&
          rows.every((row) => row.workspaceId === side.ids.workspaceId) &&
          rows.length === expected[side.ids.workspaceId] &&
          Number(raw) === rows.length
        );
      });
    });

    assert.ok((await Promise.all(runs)).every(Boolean));
  });

  test("the database refuses a write in a transaction for reads", async () => {
    await assert.rejects(
      readWorkspace(a.ids.workspaceId, (tx) => tx.part.updateMany({ data: { description: "taken" } })),
      /read-only transaction/
    );
    await assert.rejects(
      readWorkspace(a.ids.workspaceId, async (tx) => {
        await tx.part.count();
        await tx.$executeRaw`SELECT set_config('transaction_read_only', 'off', true)`;
      }),
      /read-write mode/
    );
  });

  test("a read that fails is reported, and leaves no scope behind", async () => {
    await assert.rejects(
      readWorkspace(a.ids.workspaceId, async (tx) => {
        await tx.part.count();
        throw new Error("changed my mind");
      }),
      /changed my mind/
    );
    assert.equal((await instanceDb.$queryRaw<unknown[]>`SELECT 1 FROM "Part" LIMIT 1`).length, 0);
  });

  test("a person's handle and the task handles read what their policy shows, and write nothing", async () => {
    const mine = await userDb(a.ids.userId).workspace.findMany({ select: { id: true } });
    const directory = await instanceTaskDb("workspace-directory").workspace.count();
    const address = await instanceTaskDb("workspace-address").workspace.findUnique({
      where: { slug: b.ids.workspaceSlug },
      select: { id: true }
    });
    const sweep = await instanceTaskDb("retention-sweep").workspace.findMany({ select: { archivedAt: true } });

    assert.deepEqual(mine, [{ id: a.ids.workspaceId }]);
    assert.equal(directory, await prisma.workspace.count());
    assert.deepEqual(address, { id: b.ids.workspaceId });
    assert.ok(sweep.every(({ archivedAt }) => archivedAt !== null));

    // The types offer these handles no writes; the database refuses them all the same.
    const asWriter = userDb(a.ids.userId) as unknown as Prisma.TransactionClient;

    assert.equal((await asWriter.workspace.updateMany({ data: { name: "taken" } })).count, 0);
    assert.equal((await asWriter.workspaceMember.deleteMany({})).count, 0);
    assert.equal(
      (await (instanceTaskDb("workspace-directory") as unknown as Prisma.TransactionClient).workspace.updateMany({ data: { name: "taken" } })).count,
      0
    );
  });

  test("one transaction can act for several workspaces in turn, and read as a person in between", async () => {
    const seen = await instanceDb.$transaction(async (tx) => {
      const raw = tx as unknown as Prisma.TransactionClient;
      const before = await raw.part.count();
      const first = await (await enterWorkspace(tx, a.ids.workspaceId)).part.count();
      // The person's scope adds to the workspace's while it lasts: the second person's own row
      // comes into view, in a workspace the transaction does not act for.
      const asPerson = await withUserScope(raw, b.ids.userId, (person) =>
        person.workspaceMember.findMany({ where: { userId: b.ids.userId }, select: { workspaceId: true } })
      );
      const afterPerson = await raw.workspaceMember.count({ where: { userId: b.ids.userId } });
      const second = await (await enterWorkspace(tx, b.ids.workspaceId)).part.findMany({ select: { workspaceId: true } });

      return { before, first, asPerson, afterPerson, second: [...new Set(second.map((row) => row.workspaceId))] };
    });

    assert.deepEqual(seen, {
      before: 0,
      first: await partsOf(a.ids.workspaceId),
      asPerson: [{ workspaceId: b.ids.workspaceId }],
      afterPerson: 0,
      second: [b.ids.workspaceId]
    });
  });

  test("a handle needs a workspace, a person or a task", () => {
    assert.throws(() => workspaceDb(""), /oso\.workspace_id/);
    assert.throws(() => userDb(""), /oso\.user_id/);
    assert.throws(() => readWorkspace("", async () => null), /oso\.workspace_id/);
    assert.throws(() => readUser("", async () => null), /oso\.user_id/);
  });
});
