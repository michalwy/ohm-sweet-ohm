import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { prisma } from "../../src/server/db/prisma";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as getStockValue } from "../../src/app/api/v1/inventory/stock-value/route";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/** The stock value report in REST and MCP (#413). */

const base = "http://localhost/api/v1";

type ReportPart = {
  partId: string;
  catalogNumber: string;
  quantity: string;
  unitCost: string;
  value: string;
};

type Group = { value: string; partCount: number; parts?: ReportPart[] };

type Report = {
  currency: string;
  totalValue: string;
  partCount: number;
  categories: Array<Group & { categoryId: string | null; categoryPath: string | null }>;
  locations: Array<Group & { locationId: string; locationPath: string }>;
  partsWithoutCost: Array<{ partId: string; catalogNumber: string; quantity: string }>;
};

async function json<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();

  assert.equal(response.status, status, JSON.stringify(body));

  return body as T;
}

async function connect(token: string) {
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-integration-test", version: "1.0.0" });

  await client.connect(transport);

  return client;
}

/**
 * A workspace with five parts:
 * - A (Passives » Resistors): 6 in Drawer 1 and 4 in Drawer 2 at 0.1234 → 1.234;
 * - B (Passives): 3 in Drawer 1 at 2.5 → 7.5;
 * - C (no category): 2.5 in Drawer 2 at 1.0001 → 2.50025;
 * - D (Passives): 5 in Drawer 1 without a cost → listed apart, not counted;
 * - E (Passives): no stock, with a cost → not in the report.
 */
async function seed(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  await prisma.workspace.update({ where: { id: workspace.id }, data: { primaryCurrency: "PLN" } });

  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: {
      workspaceId: workspace.id,
      name: `m-${suffix}`,
      normalizedName: `m-${suffix}`,
      symbol: "m",
      allowsFraction: true
    }
  });
  const maker = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `Maker ${suffix}`,
      normalizedName: `maker ${suffix}`,
      roles: { create: [{ role: "manufacturer" }] }
    }
  });
  const passives = await prisma.partCategory.create({
    data: { workspaceId: workspace.id, name: "Passives" }
  });
  const resistors = await prisma.partCategory.create({
    data: { workspaceId: workspace.id, name: "Resistors", parentId: passives.id }
  });
  const cabinet = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, name: "Cabinet", normalizedName: "cabinet", isAssignable: false }
  });
  const [drawer1, drawer2] = await Promise.all(
    ["Drawer 1", "Drawer 2"].map((name) =>
      prisma.storageLocation.create({
        data: { workspaceId: workspace.id, parentId: cabinet.id, name, normalizedName: name.toLowerCase() }
      })
    )
  );

  async function part(
    catalogNumber: string,
    categoryId: string | null,
    cost: string | null,
    stock: Array<[string, string]>
  ) {
    const total = stock.reduce((sum, [, quantity]) => sum + Number(quantity), 0);
    const created = await prisma.part.create({
      data: {
        workspaceId: workspace.id,
        unitId: unit.id,
        manufacturerId: maker.id,
        catalogNumber,
        primaryCategoryId: categoryId,
        currentStock: String(total),
        avgNetCostPrimary: cost
      }
    });

    for (const [locationId, quantity] of stock) {
      await prisma.partLocationStock.create({
        data: { workspaceId: workspace.id, partId: created.id, locationId, quantity }
      });
    }

    return created;
  }

  const a = await part("A", resistors.id, "0.1234", [
    [drawer1.id, "6"],
    [drawer2.id, "4"]
  ]);
  const b = await part("B", passives.id, "2.5", [[drawer1.id, "3"]]);
  const c = await part("C", null, "1.0001", [[drawer2.id, "2.5"]]);
  const d = await part("D", passives.id, null, [[drawer1.id, "5"]]);
  await part("E", passives.id, "3", []);

  const readOnly = await createTestToken(owner.id, workspace.id, { access: "read-only" });
  const noInventory = await createTestToken(owner.id, workspace.id, {
    access: "custom",
    permissions: ["locations:read"]
  });

  return {
    readOnly: readOnly.value,
    noInventory: noInventory.value,
    parts: { a, b, c, d },
    categories: { passives, resistors },
    locations: { drawer1, drawer2 }
  };
}

describe("stock value report", () => {
  test("REST gives the total, the per-category and per-location values, and the parts without cost", async () => {
    const { readOnly, parts, categories, locations } = await seed("stock-value");

    const report = await json<Report>(
      await getStockValue(new Request(`${base}/inventory/stock-value`, { headers: bearer(readOnly) }))
    );

    assert.equal(report.currency, "PLN");
    assert.equal(report.totalValue, "11.23");
    assert.equal(report.partCount, 3);
    assert.deepEqual(report.categories, [
      { categoryId: categories.passives.id, categoryPath: "Passives", value: "7.50", partCount: 1 },
      { categoryId: null, categoryPath: null, value: "2.50", partCount: 1 },
      {
        categoryId: categories.resistors.id,
        categoryPath: "Passives » Resistors",
        value: "1.23",
        partCount: 1
      }
    ]);
    assert.deepEqual(report.locations, [
      { locationId: locations.drawer1.id, locationPath: "Cabinet / Drawer 1", value: "8.24", partCount: 2 },
      { locationId: locations.drawer2.id, locationPath: "Cabinet / Drawer 2", value: "2.99", partCount: 2 }
    ]);
    assert.deepEqual(
      report.partsWithoutCost.map((part) => [part.partId, part.quantity]),
      [[parts.d.id, "5"]]
    );

    const detailed = await json<Report>(
      await getStockValue(
        new Request(`${base}/inventory/stock-value?includeParts=true`, { headers: bearer(readOnly) })
      )
    );
    const drawer1 = detailed.locations.find((group) => group.locationId === locations.drawer1.id);

    assert.deepEqual(
      drawer1?.parts?.map((part) => [part.catalogNumber, part.quantity, part.unitCost, part.value]),
      [
        ["B", "3", "2.5000", "7.50"],
        ["A", "6", "0.1234", "0.74"]
      ]
    );
    assert.deepEqual(
      detailed.categories.map((group) => group.parts?.map((part) => part.partId)),
      [[parts.b.id], [parts.c.id], [parts.a.id]]
    );
    assert.equal(detailed.totalValue, report.totalValue);
  });

  test("needs inventory:read", async () => {
    const { noInventory } = await seed("stock-value-denied");
    const response = await getStockValue(
      new Request(`${base}/inventory/stock-value`, { headers: bearer(noInventory) })
    );

    assert.equal(response.status, 403);
  });

  test("the MCP tool returns the same figures as REST", async () => {
    const { readOnly } = await seed("stock-value-mcp");
    const rest = await json<Report>(
      await getStockValue(
        new Request(`${base}/inventory/stock-value?includeParts=true`, { headers: bearer(readOnly) })
      )
    );
    const client = await connect(readOnly);

    try {
      const result = await client.callTool({
        name: "get_stock_value_report",
        arguments: { includeParts: true }
      });

      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      assert.deepEqual(result.structuredContent, rest);
    } finally {
      await client.close();
    }
  });
});
