import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { after, before, describe, test } from "node:test";
import { promisify } from "node:util";

import { prisma } from "./ownerPrisma";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { getMigrationDatabaseUrl } from "../../src/server/db/databaseRoles";
import { createPrismaClient } from "../../src/server/db/prisma";
import { getDesignsForWorkspace } from "../../src/server/designs/designs";
import { getOrganizationsForWorkspace } from "../../src/server/organizations/organizations";
import { getPartsListPage } from "../../src/server/parts/getParts";
import { getPurchaseOrders } from "../../src/server/purchase-orders/purchaseOrderMutations";
import { getShoppingLists } from "../../src/server/shopping-lists/shoppingListMutations";

/**
 * Text people write is searched and sorted by one Unicode rule, whatever locale the database was
 * created with (#584): the columns the app sorts by, pages through or searches without regard to
 * case each name the ICU root collation.
 */

const COLLATED_COLUMNS = [
  "Attribute.baseUnitSymbol",
  "Attribute.description",
  "Attribute.name",
  "AttributeChoiceOption.label",
  "BuildDesignatorAssignment.designator",
  "Design.description",
  "Design.name",
  "Equipment.category",
  "Equipment.model",
  "Equipment.name",
  "Equipment.notes",
  "Equipment.serialNumber",
  "Organization.name",
  "Part.catalogNumber",
  "Part.description",
  "PartAttributeValue.displayValue",
  "PartCategory.name",
  "PartCategory.sortPath",
  "PurchaseOrder.notes",
  "PurchaseOrder.orderNumber",
  "PurchaseOrder.platform",
  "PurchaseOrderParcel.trackingNumber",
  "Role.name",
  "ShoppingList.name",
  "StorageLocation.name",
  "StoredFile.name",
  "Unit.name",
  "Workspace.name"
];

/** Alphabetical whatever the case, a letter with a mark next to its base letter; no locale the test database has gives this. */
const NAMES = ["Lampa", "łata", "Łódź", "Mors", "śruba", "Świder", "zamek", "Żarówka", "żuk"];
const SHUFFLED = ["żuk", "Mors", "Łódź", "zamek", "Świder", "Lampa", "Żarówka", "śruba", "łata"];

type Client = typeof prisma;

async function collatedColumns(client: Client) {
  const rows = await client.$queryRaw<{ column: string; deterministic: boolean }[]>`
    SELECT c.relname || '.' || a.attname AS "column", l.collisdeterministic AS deterministic
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid AND c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
      JOIN pg_collation l ON l.oid = a.attcollation
     WHERE a.attnum > 0 AND NOT a.attisdropped AND l.collname = 'und-x-icu'`;
  // Two values must be equal exactly when their bytes are, or a unique constraint would change its meaning.
  assert.ok(rows.every((row) => row.deterministic));
  return rows.map((row) => row.column).sort();
}

type Page<Item> = { items: Item[]; nextCursor: string | null };

/** Every row's name, two rows a page. */
async function walk<Item>(load: (cursor: string | null) => Promise<Page<Item>>, nameOf: (item: Item) => string | null) {
  const names: (string | null)[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < 20; pages++) {
    const page: Page<Item> = await load(cursor);
    names.push(...page.items.map(nameOf));
    if (!page.nextCursor) return names;
    cursor = page.nextCursor;
  }
  assert.fail("the walk did not end");
}

describe("search and sorting in every language (#584)", () => {
  test("each column the app sorts by or searches without regard to case has the Unicode rule", async () => {
    assert.deepEqual(await collatedColumns(prisma), COLLATED_COLUMNS);
  });

  describe("in the app's lists", () => {
    let workspaceId: string;
    let userId: string;

    before(async () => {
      const { workspace, owner } = await createApiTestWorkspace("collation");
      workspaceId = workspace.id;
      userId = owner.id;
      const unit = await prisma.unit.create({
        data: { workspaceId, name: "piece", normalizedName: "piece", symbol: "pcs", allowsFraction: false }
      });

      for (const [index, name] of SHUFFLED.entries()) {
        const organization = await prisma.organization.create({
          data: {
            workspaceId,
            name,
            normalizedName: name.toLowerCase(),
            roles: { create: [{ role: "manufacturer" }, { role: "supplier" }] }
          }
        });
        const part = await prisma.part.create({
          data: { workspaceId, unitId: unit.id, manufacturerId: organization.id, catalogNumber: `${name} 1`, description: name }
        });
        await prisma.design.create({ data: { workspaceId, name, outputPartId: part.id } });
        await prisma.shoppingList.create({ data: { workspaceId, name } });
        await prisma.purchaseOrder.create({
          data: { workspaceId, supplierId: organization.id, orderNumber: `PO-${index}`, notes: name }
        });
      }
    });

    const sorted = { asc: NAMES, desc: [...NAMES].reverse() };

    for (const direction of ["asc", "desc"] as const) {
      test(`names are in alphabetical order, page after page (${direction})`, async () => {
        const parts = (sortBy: "manufacturerName" | "catalogNumber" | "description") =>
          walk(
            (cursor) =>
              getPartsListPage(
                { workspace: { id: workspaceId }, user: { id: userId } },
                { cursor, pageSize: 2, sortBy, sortDirection: direction }
              ),
            (part) => part.manufacturerName
          );

        assert.deepEqual(
          await walk(
            (cursor) => getOrganizationsForWorkspace({ userId, workspaceId, cursor, pageSize: 2, sortDir: direction }),
            (organization) => organization.name
          ),
          sorted[direction]
        );
        assert.deepEqual(
          await walk(
            (cursor) => getDesignsForWorkspace({ userId, workspaceId, cursor, pageSize: 2, sortDir: direction }),
            (design) => design.name
          ),
          sorted[direction]
        );
        assert.deepEqual(
          await walk(
            (cursor) => getShoppingLists(workspaceId, { cursor, pageSize: 2, sortBy: "name", sortDirection: direction }),
            (list) => list.name
          ),
          sorted[direction]
        );
        assert.deepEqual(
          await walk(
            (cursor) =>
              getPurchaseOrders(workspaceId, { cursor, pageSize: 2, sortBy: "supplierName", sortDirection: direction }),
            (order) => order.supplierName
          ),
          sorted[direction]
        );
        assert.deepEqual(await parts("manufacturerName"), sorted[direction]);
        assert.deepEqual(await parts("catalogNumber"), sorted[direction]);
        assert.deepEqual(await parts("description"), sorted[direction]);
      });
    }
  });

  describe("in a database created with the locale C", () => {
    const database = `oso_locale_c_${uniqueSuffix()}`;
    let client: Client;

    before(async () => {
      await prisma.$executeRawUnsafe(`CREATE DATABASE "${database}" TEMPLATE template0 LOCALE 'C'`);
      const url = new URL(getMigrationDatabaseUrl());
      url.pathname = `/${database}`;
      await promisify(execFile)("pnpm", ["exec", "prisma", "migrate", "deploy"], {
        env: { ...process.env, DATABASE_URL: url.toString() }
      });
      client = createPrismaClient(url.toString());
    });

    after(async () => {
      await client?.$disconnect();
      await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    });

    test("a search that ignores case finds a name by its letters in either case, and names are sorted", async () => {
      // The database itself knows only a-z: this is what the columns' own rule is there for.
      const [plain] = await client.$queryRaw<{ found: boolean }[]>`SELECT 'Łódź' ILIKE '%łódź%' AS found`;
      assert.equal(plain!.found, false);
      assert.deepEqual(await collatedColumns(client), COLLATED_COLUMNS);

      const { id: workspaceId } = await client.workspace.create({ data: { name: "C", slug: "c" }, select: { id: true } });
      const unit = await client.unit.create({
        data: { workspaceId, name: "piece", normalizedName: "piece", symbol: "pcs", allowsFraction: false }
      });
      for (const name of SHUFFLED) {
        const { id: organizationId } = await client.organization.create({
          data: { workspaceId, name, normalizedName: name.toLowerCase() }
        });
        const { id: partId } = await client.part.create({
          data: { workspaceId, unitId: unit.id, manufacturerId: organizationId, catalogNumber: name, description: name }
        });
        await client.design.create({ data: { workspaceId, name, description: name, outputPartId: partId } });
        await client.shoppingList.create({ data: { workspaceId, name } });
        await client.purchaseOrder.create({
          data: { workspaceId, supplierId: organizationId, orderNumber: name, platform: name, notes: name }
        });
      }

      for (const typed of ["łódź", "ŁÓDŹ", "ódź"]) {
        const text = { contains: typed, mode: "insensitive" } as const;
        const found = {
          organizations: await client.organization.findMany({ where: { name: text }, select: { name: true } }),
          parts: await client.part.findMany({
            where: { catalogNumber: text, description: text, manufacturer: { name: text } },
            select: { catalogNumber: true }
          }),
          designs: await client.design.findMany({ where: { name: text, description: text }, select: { name: true } }),
          shoppingLists: await client.shoppingList.findMany({ where: { name: text }, select: { name: true } }),
          orders: await client.purchaseOrder.findMany({
            where: { orderNumber: text, platform: text, notes: text },
            select: { orderNumber: true }
          })
        };
        assert.deepEqual(
          found,
          {
            organizations: [{ name: "Łódź" }],
            parts: [{ catalogNumber: "Łódź" }],
            designs: [{ name: "Łódź" }],
            shoppingLists: [{ name: "Łódź" }],
            orders: [{ orderNumber: "Łódź" }]
          },
          typed
        );
      }

      const organizations = await client.organization.findMany({ orderBy: [{ name: "asc" }], select: { name: true } });
      assert.deepEqual(organizations.map(({ name }) => name), NAMES);
    });
  });
});
