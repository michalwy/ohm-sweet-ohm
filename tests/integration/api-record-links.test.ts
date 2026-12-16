import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { GET as listLocations } from "../../src/app/api/v1/locations/route";
import { GET as getPart } from "../../src/app/api/v1/parts/[id]/route";
import { GET as listParts } from "../../src/app/api/v1/parts/route";
import { GET as listShoppingLists } from "../../src/app/api/v1/shopping-lists/route";
import { GET as listPurchaseOrders } from "../../src/app/api/v1/purchase-orders/route";
import { prisma } from "../../src/server/db/prisma";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/** Links from results to the record in the app (#354); the origin is a placeholder. */

const base = "http://localhost/api/v1";

async function withPublicUrl<T>(url: string, run: () => Promise<T>) {
  const original = process.env.BETTER_AUTH_URL;
  process.env.BETTER_AUTH_URL = url;

  try {
    return await run();
  } finally {
    if (original === undefined) {
      delete process.env.BETTER_AUTH_URL;
    } else {
      process.env.BETTER_AUTH_URL = original;
    }
  }
}

describe("record links in REST results", () => {
  test("parts, shopping lists, purchase orders and locations carry the app address", async () => {
    const { workspace, owner } = await createApiTestWorkspace("links");
    const { value } = await createTestToken(owner.id, workspace.id, { access: "read-only" });
    const suffix = uniqueSuffix();

    const unit = await prisma.unit.create({
      data: {
        workspaceId: workspace.id,
        name: `unit-${suffix}`,
        normalizedName: `unit-${suffix}`,
        symbol: "u",
        allowsFraction: true
      }
    });
    const maker = await prisma.organization.create({
      data: {
        workspaceId: workspace.id,
        name: `Maker ${suffix}`,
        normalizedName: `maker ${suffix}`,
        roles: { create: [{ role: "manufacturer" }, { role: "supplier" }] }
      }
    });
    const part = await prisma.part.create({
      data: {
        workspaceId: workspace.id,
        unitId: unit.id,
        manufacturerId: maker.id,
        catalogNumber: `CAT-${suffix}`
      }
    });
    const list = await prisma.shoppingList.create({
      data: { workspaceId: workspace.id, name: `List ${suffix}` }
    });
    const order = await prisma.purchaseOrder.create({
      data: { workspaceId: workspace.id, supplierId: maker.id }
    });
    const location = await prisma.storageLocation.create({
      data: {
        workspaceId: workspace.id,
        name: `Shelf ${suffix}`,
        normalizedName: `shelf ${suffix}`
      }
    });

    const call = async (handler: (request: Request, context: never) => Promise<Response>, path: string, context?: unknown) => {
      const response = await handler(
        new Request(`${base}${path}`, { headers: bearer(value) }),
        (context ?? {}) as never
      );
      assert.equal(response.status, 200, path);

      return (await response.json()) as { id?: string; url?: string; items?: { id: string; url: string }[] };
    };

    const slug = workspace.slug;
    const origin = "https://oso.example";

    await withPublicUrl(`${origin}/`, async () => {
      const single = await call(getPart, `/parts/${part.id}`, { params: Promise.resolve({ id: part.id }) });
      assert.equal(
        single.url,
        `${origin}/w/${slug}/parts?selectedPartId=${part.id}&pinnedId=${part.id}`
      );

      const parts = await call(listParts, "/parts");
      assert.equal(parts.items?.find((item) => item.id === part.id)?.url, single.url);

      const lists = await call(listShoppingLists, "/shopping-lists");
      assert.equal(
        lists.items?.find((item) => item.id === list.id)?.url,
        `${origin}/w/${slug}/shopping-lists?selectedListId=${list.id}&pinnedId=${list.id}`
      );

      const orders = await call(listPurchaseOrders, "/purchase-orders");
      assert.equal(
        orders.items?.find((item) => item.id === order.id)?.url,
        `${origin}/w/${slug}/purchase-orders?selectedOrderId=${order.id}&pinnedId=${order.id}`
      );

      const locations = await call(listLocations, "/locations");
      assert.equal(
        locations.items?.find((item) => item.id === location.id)?.url,
        `${origin}/w/${slug}/locations?selectedLocationId=${location.id}`
      );
    });

    await withPublicUrl("https://moved.example", async () => {
      const moved = await call(getPart, `/parts/${part.id}`, { params: Promise.resolve({ id: part.id }) });
      assert.match(moved.url ?? "", /^https:\/\/moved\.example\/w\//);
    });
  });
});
