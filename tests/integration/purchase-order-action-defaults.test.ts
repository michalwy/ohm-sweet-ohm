// First, before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { auth } from "../../src/server/auth/auth";
import { createPurchaseOrderForWorkspace } from "../../src/server/purchase-orders/purchaseOrderActions";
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
});
