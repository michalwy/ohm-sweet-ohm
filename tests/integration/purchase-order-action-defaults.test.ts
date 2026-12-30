// First, before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { auth } from "../../src/server/auth/auth";
import { setSupplierDefaultPlatformForWorkspace } from "../../src/server/organizations/organizationActions";
import { createPurchaseOrderForWorkspace } from "../../src/server/purchase-orders/purchaseOrderActions";
import { convertShoppingListToOrder } from "../../src/server/shopping-lists/shoppingListMutations";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";

/** An order made with only its supplier, as from the parts list, takes the defaults (#781). */

async function setup() {
  const password = "order-defaults-password";
  const email = `order-defaults-${uniqueSuffix()}@example.test`;
  const previous = process.env.OSO_AUTH_ALLOW_SIGN_UP;
  process.env.OSO_AUTH_ALLOW_SIGN_UP = "1";

  try {
    const { user } = await auth.api.signUpEmail({ body: { name: "Order Defaults", email, password } });
    const signedIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
    const { workspace } = await createApiTestWorkspace("order-defaults");
    const role = await prisma.role.findFirstOrThrow({ where: { workspaceId: workspace.id, name: "owner" } });

    await prisma.workspace.update({
      where: { id: workspace.id },
      data: { primaryCurrency: "PLN", defaultPriceEntryMode: "gross", defaultTaxRate: "23" }
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: workspace.id, userId: user.id, roles: { create: [{ roleId: role.id }] } }
    });

    return { workspace, cookie: (signedIn.headers.get("set-cookie") ?? "").split(";")[0] };
  } finally {
    if (previous === undefined) delete process.env.OSO_AUTH_ALLOW_SIGN_UP;
    else process.env.OSO_AUTH_ALLOW_SIGN_UP = previous;
  }
}

describe("the defaults of an order made in the app (#781)", () => {
  test("the supplier's own come first, then the workspace's; an emptied field stays empty", async () => {
    const { workspace, cookie } = await setup();
    const supplier = (name: string, defaults: object) =>
      prisma.organization.create({
        data: {
          workspaceId: workspace.id,
          name,
          normalizedName: name.toLowerCase(),
          roles: { create: [{ role: "supplier" }] },
          ...defaults
        }
      });
    const plain = await supplier("Plain", {});
    const own = await supplier("Own", { currency: "USD", defaultPriceEntryMode: "net", defaultTaxRate: "0" });

    async function orderWith(input: { supplierId: string; currency?: null; taxRate?: null }) {
      const result = await runInRequest(cookie, () =>
        createPurchaseOrderForWorkspace({ workspaceSlug: workspace.slug, ...input })
      );
      assert.ok(result.ok, JSON.stringify(result));
      const order = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: result.data.orderId } });
      return [order.currency, order.taxRate?.toString() ?? null, order.priceEntryMode];
    }

    assert.deepEqual(await orderWith({ supplierId: plain.id }), ["PLN", "23", "gross"]);
    assert.deepEqual(await orderWith({ supplierId: own.id }), ["USD", "0", "net"]);
    assert.deepEqual(await orderWith({ supplierId: plain.id, currency: null, taxRate: null }), [null, null, "gross"]);
  });

  test("the supplier's default platform is for new orders only, and never in place of a sent one (#782)", async () => {
    const { workspace, cookie } = await setup();
    const supplier = await prisma.organization.create({
      data: {
        workspaceId: workspace.id,
        name: "Seller",
        normalizedName: "seller",
        currency: "USD",
        roles: { create: [{ role: "supplier" }] }
      }
    });

    async function platformOf(input: { platform?: string | null }) {
      const result = await runInRequest(cookie, () =>
        createPurchaseOrderForWorkspace({ workspaceSlug: workspace.slug, supplierId: supplier.id, ...input })
      );
      assert.ok(result.ok, JSON.stringify(result));
      return { id: result.data.orderId, platform: await readPlatform(result.data.orderId) };
    }
    const readPlatform = async (id: string) =>
      (await prisma.purchaseOrder.findUniqueOrThrow({ where: { id } })).platform;

    const before = await platformOf({});
    assert.equal(before.platform, null);

    const saved = await runInRequest(cookie, () =>
      setSupplierDefaultPlatformForWorkspace({
        workspaceSlug: workspace.slug,
        id: supplier.id,
        defaultPlatform: " Allegro "
      })
    );
    assert.ok(saved.ok, JSON.stringify(saved));

    const after = await prisma.organization.findUniqueOrThrow({
      where: { id: supplier.id },
      include: { roles: true }
    });
    assert.deepEqual([after.defaultPlatform, after.currency, after.roles.length], ["Allegro", "USD", 1]);

    assert.equal(await readPlatform(before.id), null, "an existing order does not change");
    assert.equal((await platformOf({})).platform, "Allegro");
    assert.equal((await platformOf({ platform: "eBay" })).platform, "eBay");
    assert.equal((await platformOf({ platform: null })).platform, null, "an emptied field stays empty");

    const unit = await prisma.unit.create({
      data: { workspaceId: workspace.id, name: "pcs", normalizedName: "pcs", symbol: "pcs", allowsFraction: false }
    });
    const part = await prisma.part.create({
      data: { workspaceId: workspace.id, unitId: unit.id, manufacturerId: supplier.id, catalogNumber: "P-1" }
    });
    const list = await prisma.shoppingList.create({
      data: { workspaceId: workspace.id, name: "List", items: { create: [{ partId: part.id, quantity: "1" }] } },
      include: { items: true }
    });
    const converted = await convertShoppingListToOrder({
      workspaceId: workspace.id,
      listId: list.id,
      supplierId: supplier.id,
      selectedItemIds: list.items.map(({ id }) => id)
    });
    assert.equal(converted.platform, "Allegro");
  });
});
