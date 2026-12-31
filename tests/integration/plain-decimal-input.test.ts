import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "./ownerPrisma";
import { POST as createEntry } from "../../src/app/api/v1/inventory/entries/route";
import { POST as addOrderItemRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/items/route";
import { POST as addOrderItemsRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/items/batch/route";
import { PATCH as updateOrderItemRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/items/[itemId]/route";
import { POST as addCostRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/additional-costs/route";
import { PATCH as updateCostRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/additional-costs/[costId]/route";
import { POST as receiveRoute } from "../../src/app/api/v1/purchase-orders/[orderId]/receive/route";
import { POST as addListItemRoute } from "../../src/app/api/v1/shopping-lists/[listId]/items/route";
import { POST as addListItemsRoute } from "../../src/app/api/v1/shopping-lists/[listId]/items/batch/route";
import { PATCH as updateListItemRoute } from "../../src/app/api/v1/shopping-lists/[listId]/items/[itemId]/route";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import {
  addAdditionalCost,
  addOrderItem,
  addOrderItems,
  createPurchaseOrder,
  markOrdered,
  receiveItems,
  updateAdditionalCost,
  updateOrderItem,
  updatePurchaseOrder
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import {
  addShoppingListItem,
  addShoppingListItems,
  updateShoppingListItem
} from "../../src/server/shopping-lists/shoppingListMutations";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * Quantities, prices, amounts and rates are plain decimal numbers in every channel (#456): `NaN`,
 * infinities, exponent notation, other bases, oversized numbers and numbers too small to be stored
 * are refused with the field's error code — through the domain functions the UI forms' server
 * actions call, and over REST (400, never 500) — and nothing about the part changes.
 */

const base = "http://localhost/api/v1";

/** Every value the issue names: none is a plain decimal, or (the last) one that would be stored as 0. */
const BAD_VALUES = [
  "NaN",
  "-NaN",
  "Infinity",
  "-Infinity",
  "1e3",
  "1e-40",
  "0x10",
  "1e400",
  "1234567890".repeat(4),
  `1.${"0".repeat(200)}`,
  `0.${"0".repeat(39)}1`
];

/** The tiny plain value is a valid number: only fields that refuse zero refuse it. */
const TOO_SMALL = `0.${"0".repeat(39)}1`;

type Fixture = Awaited<ReturnType<typeof setup>>;

function params(values: Record<string, string>) {
  return { params: Promise.resolve(values) };
}

function jsonRequest(url: string, method: string, token: string, body: unknown) {
  return new Request(url, {
    method,
    headers: { ...bearer(token), "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

async function setup(label: string, divisible: boolean) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const token = (await createTestToken(owner.id, workspace.id, { access: "read-write" })).value;
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: {
      workspaceId: workspace.id,
      name: `unit-${suffix}`,
      normalizedName: `unit-${suffix}`,
      symbol: "u",
      allowsFraction: divisible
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
  const supplier = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `Supplier ${suffix}`,
      normalizedName: `supplier ${suffix}`,
      roles: { create: [{ role: "supplier" }] }
    }
  });
  const part = await prisma.part.create({
    data: {
      workspaceId: workspace.id,
      unitId: unit.id,
      manufacturerId: maker.id,
      catalogNumber: `CAT-${suffix}`,
      divisible
    }
  });
  const location = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, name: `A ${suffix}`, normalizedName: `a-${suffix}`, isAssignable: true }
  });
  const other = await prisma.storageLocation.create({
    data: { workspaceId: workspace.id, name: `B ${suffix}`, normalizedName: `b-${suffix}`, isAssignable: true }
  });
  const workspaceId = workspace.id;

  await createInventoryEntry({
    workspaceId,
    partId: part.id,
    entryType: "RECEIPT",
    quantity: "10",
    toLocationId: location.id
  });

  // A draft order with a priced item and a cost; an ordered one to receive into.
  const draft = await createPurchaseOrder({ workspaceId, supplierId: supplier.id, currency: "EUR", taxRate: "23" });
  const draftItem = await addOrderItem({
    workspaceId,
    orderId: draft.id,
    partId: part.id,
    quantity: "4",
    unitPrice: "1.25"
  });
  const cost = await addAdditionalCost({ workspaceId, orderId: draft.id, label: "Shipping", amount: "5" });
  const ordered = await createPurchaseOrder({ workspaceId, supplierId: supplier.id, currency: "EUR" });
  const orderedItem = await addOrderItem({
    workspaceId,
    orderId: ordered.id,
    partId: part.id,
    quantity: "6",
    unitPrice: "2"
  });
  await markOrdered({ workspaceId, orderId: ordered.id });

  const list = await prisma.shoppingList.create({
    data: { workspaceId, name: `List ${suffix}` }
  });
  const listItem = await addShoppingListItem({ workspaceId, listId: list.id, partId: part.id, quantity: "3" });

  return {
    workspaceId,
    userId: owner.id,
    token,
    partId: part.id,
    locationId: location.id,
    otherLocationId: other.id,
    draftId: draft.id,
    draftItemId: draftItem.id,
    costId: cost.id,
    orderedId: ordered.id,
    orderedItemId: orderedItem.id,
    listId: list.id,
    listItemId: listItem.id
  };
}

/** Everything a refused number could have touched. */
async function snapshot(fixture: Fixture) {
  const part = await prisma.part.findUniqueOrThrow({
    where: { id: fixture.partId },
    select: {
      currentStock: true,
      reservedQty: true,
      plannedQty: true,
      onOrderQty: true,
      availableQty: true,
      balanceQty: true,
      avgNetCostPrimary: true,
      avgGrossCostPrimary: true
    }
  });
  const locations = await prisma.partLocationStock.findMany({
    where: { partId: fixture.partId },
    orderBy: { locationId: "asc" }
  });
  const entries = await prisma.inventoryEntry.count({ where: { partId: fixture.partId } });
  const orders = await prisma.purchaseOrder.findMany({
    where: { workspaceId: fixture.workspaceId },
    orderBy: { id: "asc" },
    select: {
      status: true,
      taxRate: true,
      items: { orderBy: { id: "asc" } },
      additionalCosts: { orderBy: { id: "asc" } }
    }
  });
  const listItems = await prisma.shoppingListItem.findMany({
    where: { shoppingListId: fixture.listId },
    orderBy: { id: "asc" }
  });

  return JSON.stringify({ part, locations, entries, orders, listItems });
}

/**
 * Each domain call the UI forms' server actions make, with one number replaced by `value`, and the
 * error code that field answers.
 */
function formCalls(f: Fixture, value: string): Array<[string, string, () => Promise<unknown>]> {
  const { workspaceId, partId, locationId, otherLocationId } = f;
  const quantity = value === TOO_SMALL || isRefusedEverywhere(value);
  const calls: Array<[string, string, () => Promise<unknown>]> = [];

  if (quantity) {
    calls.push(
      ["receipt", "invalid-quantity", () =>
        createInventoryEntry({ workspaceId, partId, entryType: "RECEIPT", quantity: value, toLocationId: locationId })],
      ["issue", "invalid-quantity", () =>
        createInventoryEntry({ workspaceId, partId, entryType: "ISSUE", quantity: value, fromLocationId: locationId })],
      ["transfer", "invalid-quantity", () =>
        createInventoryEntry({
          workspaceId,
          partId,
          entryType: "TRANSFER",
          quantity: value,
          fromLocationId: locationId,
          toLocationId: otherLocationId
        })],
      ["adjustment", "invalid-quantity", () =>
        createInventoryEntry({ workspaceId, partId, entryType: "ADJUSTMENT", quantity: value, toLocationId: locationId })],
      ["order item quantity", "invalid-quantity", () =>
        addOrderItem({ workspaceId, orderId: f.draftId, partId, quantity: value })],
      ["order item quantity change", "invalid-quantity", () =>
        updateOrderItem({ workspaceId, orderId: f.draftId, itemId: f.draftItemId, quantity: value })],
      ["order bulk add", "invalid-quantity", () =>
        addOrderItems({ workspaceId, orderId: f.draftId, items: [{ partId, quantity: value }] })],
      ["receipt quantity", "invalid-quantity", () =>
        receiveItems({
          workspaceId,
          orderId: f.orderedId,
          createdByUserId: f.userId,
          items: [{ itemId: f.orderedItemId, quantity: value, locationId }]
        })],
      ["shopping list item", "invalid-quantity", () =>
        addShoppingListItem({ workspaceId, listId: f.listId, partId, quantity: value })],
      ["shopping list bulk add", "invalid-quantity", () =>
        addShoppingListItems({ workspaceId, listId: f.listId, items: [{ partId, quantity: value }] })],
      ["shopping list item change", "invalid-quantity", () =>
        updateShoppingListItem({ workspaceId, listId: f.listId, itemId: f.listItemId, quantity: value })],
      ["additional cost", "invalid-additional-cost-amount", () =>
        addAdditionalCost({ workspaceId, orderId: f.draftId, label: "Fee", amount: value })],
      ["additional cost change", "invalid-additional-cost-amount", () =>
        updateAdditionalCost({ workspaceId, orderId: f.draftId, costId: f.costId, label: "Fee", amount: value })],
      ["receipt rate", "invalid-exchange-rate", () =>
        receiveItems({
          workspaceId,
          orderId: f.orderedId,
          createdByUserId: f.userId,
          items: [{ itemId: f.orderedItemId, quantity: "1", locationId }],
          exchangeRate: value
        })]
    );
  }

  // Prices and tax rates may be zero, so the tiny plain value is a valid (zero) price there.
  if (isRefusedEverywhere(value)) {
    calls.push(
      ["unit price", "invalid-unit-price", () =>
        addOrderItem({ workspaceId, orderId: f.draftId, partId, quantity: "1", unitPrice: value })],
      ["unit price change", "invalid-unit-price", () =>
        updateOrderItem({ workspaceId, orderId: f.draftId, itemId: f.draftItemId, quantity: "4", unitPrice: value })],
      ["line total", "invalid-line-total", () =>
        addOrderItem({ workspaceId, orderId: f.draftId, partId, quantity: "1", unitPrice: "1", lineNetTotal: value })],
      ["line total change", "invalid-line-total", () =>
        updateOrderItem({
          workspaceId,
          orderId: f.draftId,
          itemId: f.draftItemId,
          quantity: "4",
          unitPrice: "1",
          lineNetTotal: value
        })],
      ["item tax rate", "invalid-tax-rate", () =>
        addOrderItem({ workspaceId, orderId: f.draftId, partId, quantity: "1", taxRate: value })],
      ["cost tax rate", "invalid-tax-rate", () =>
        addAdditionalCost({ workspaceId, orderId: f.draftId, label: "Fee", amount: "1", taxRate: value })],
      ["order tax rate", "invalid-tax-rate", () =>
        updatePurchaseOrder({ workspaceId, orderId: f.draftId, taxRate: value })]
    );
  }

  return calls;
}

function isRefusedEverywhere(value: string) {
  return value !== TOO_SMALL;
}

/** The REST calls, with the field's error code. */
function restCalls(f: Fixture, value: string): Array<[string, string, () => Promise<Response>]> {
  const { token, partId, locationId } = f;
  const calls: Array<[string, string, () => Promise<Response>]> = [
    ["POST entries (receipt)", "invalid-quantity", () =>
      createEntry(jsonRequest(`${base}/inventory/entries`, "POST", token, {
        partId,
        entryType: "RECEIPT",
        quantity: value,
        toLocationId: locationId
      }))],
    ["POST entries (adjustment)", "invalid-quantity", () =>
      createEntry(jsonRequest(`${base}/inventory/entries`, "POST", token, {
        partId,
        entryType: "ADJUSTMENT",
        quantity: value,
        toLocationId: locationId
      }))],
    ["POST order item", "invalid-quantity", () =>
      addOrderItemRoute(
        jsonRequest(`${base}/purchase-orders/${f.draftId}/items`, "POST", token, { partId, quantity: value }),
        params({ orderId: f.draftId })
      )],
    ["POST order items batch", "invalid-quantity", () =>
      addOrderItemsRoute(
        jsonRequest(`${base}/purchase-orders/${f.draftId}/items/batch`, "POST", token, {
          items: [{ partId, quantity: value }]
        }),
        params({ orderId: f.draftId })
      )],
    ["PATCH order item", "invalid-quantity", () =>
      updateOrderItemRoute(
        jsonRequest(`${base}/purchase-orders/${f.draftId}/items/${f.draftItemId}`, "PATCH", token, { quantity: value }),
        params({ orderId: f.draftId, itemId: f.draftItemId })
      )],
    ["POST additional cost", "invalid-additional-cost-amount", () =>
      addCostRoute(
        jsonRequest(`${base}/purchase-orders/${f.draftId}/additional-costs`, "POST", token, {
          label: "Fee",
          amount: value
        }),
        params({ orderId: f.draftId })
      )],
    ["PATCH additional cost", "invalid-additional-cost-amount", () =>
      updateCostRoute(
        jsonRequest(`${base}/purchase-orders/${f.draftId}/additional-costs/${f.costId}`, "PATCH", token, {
          amount: value
        }),
        params({ orderId: f.draftId, costId: f.costId })
      )],
    ["POST receive", "invalid-quantity", () =>
      receiveRoute(
        jsonRequest(`${base}/purchase-orders/${f.orderedId}/receive`, "POST", token, {
          items: [{ itemId: f.orderedItemId, quantity: value, locationId }]
        }),
        params({ orderId: f.orderedId })
      )],
    ["POST receive (rate)", "invalid-exchange-rate", () =>
      receiveRoute(
        jsonRequest(`${base}/purchase-orders/${f.orderedId}/receive`, "POST", token, {
          items: [{ itemId: f.orderedItemId, quantity: "1", locationId }],
          exchangeRate: value
        }),
        params({ orderId: f.orderedId })
      )],
    ["POST shopping list item", "invalid-quantity", () =>
      addListItemRoute(
        jsonRequest(`${base}/shopping-lists/${f.listId}/items`, "POST", token, { partId, quantity: value }),
        params({ listId: f.listId })
      )],
    ["POST shopping list items batch", "invalid-quantity", () =>
      addListItemsRoute(
        jsonRequest(`${base}/shopping-lists/${f.listId}/items/batch`, "POST", token, {
          items: [{ partId, quantity: value }]
        }),
        params({ listId: f.listId })
      )],
    ["PATCH shopping list item", "invalid-quantity", () =>
      updateListItemRoute(
        jsonRequest(`${base}/shopping-lists/${f.listId}/items/${f.listItemId}`, "PATCH", token, { quantity: value }),
        params({ listId: f.listId, itemId: f.listItemId })
      )]
  ];

  if (isRefusedEverywhere(value)) {
    calls.push(
      ["POST order item (unit price)", "invalid-unit-price", () =>
        addOrderItemRoute(
          jsonRequest(`${base}/purchase-orders/${f.draftId}/items`, "POST", token, {
            partId,
            quantity: "1",
            unitPrice: value
          }),
          params({ orderId: f.draftId })
        )],
      ["POST order item (line total)", "invalid-line-total", () =>
        addOrderItemRoute(
          jsonRequest(`${base}/purchase-orders/${f.draftId}/items`, "POST", token, {
            partId,
            quantity: "1",
            lineNetTotal: value
          }),
          params({ orderId: f.draftId })
        )],
      ["POST order item (tax rate)", "invalid-tax-rate", () =>
        addOrderItemRoute(
          jsonRequest(`${base}/purchase-orders/${f.draftId}/items`, "POST", token, {
            partId,
            quantity: "1",
            taxRate: value
          }),
          params({ orderId: f.draftId })
        )]
    );
  }

  return calls;
}

for (const divisible of [true, false]) {
  const kind = divisible ? "divisible" : "whole-number";

  describe(`plain decimal input, ${kind} part (#456)`, () => {
    test("the form path refuses every non-plain number with the field's code and changes nothing", async () => {
      const fixture = await setup(`plain-form-${divisible ? "d" : "w"}`, divisible);
      const before = await snapshot(fixture);

      for (const value of BAD_VALUES) {
        for (const [label, code, call] of formCalls(fixture, value)) {
          await assert.rejects(call(), { message: code }, `${label} ${JSON.stringify(value)}`);
        }
      }

      assert.equal(await snapshot(fixture), before);
    });

    test("REST answers 400 with the field's code, never 500, and changes nothing", async () => {
      const fixture = await setup(`plain-rest-${divisible ? "d" : "w"}`, divisible);
      const before = await snapshot(fixture);

      for (const value of BAD_VALUES) {
        for (const [label, code, call] of restCalls(fixture, value)) {
          const response = await call();
          const body = (await response.json()) as { error?: { code: string } };
          const what = `${label} ${JSON.stringify(value)}`;

          assert.equal(response.status, 400, `${what}: ${JSON.stringify(body)}`);
          // The purchase order and shopping list schemas already refuse anything but digits and a
          // point (`invalid-input`); what they let through reaches the field's own check.
          assert.ok(
            body.error?.code === code || body.error?.code === "invalid-input",
            `${what}: ${JSON.stringify(body)}`
          );
          if (label.startsWith("POST entries")) {
            assert.equal(body.error?.code, code, what);
          }
        }
      }

      assert.equal(await snapshot(fixture), before);
    });
  });
}

describe("plain decimal input still takes plain numbers (#456)", () => {
  test("with and without a fraction, with surrounding spaces, and a negative adjustment", async () => {
    const divisible = await setup("plain-ok-d", true);
    const whole = await setup("plain-ok-w", false);

    await createInventoryEntry({
      workspaceId: divisible.workspaceId,
      partId: divisible.partId,
      entryType: "RECEIPT",
      quantity: " 2.5 ",
      toLocationId: divisible.locationId
    });
    await createInventoryEntry({
      workspaceId: whole.workspaceId,
      partId: whole.partId,
      entryType: "RECEIPT",
      quantity: " 3 ",
      toLocationId: whole.locationId
    });
    await createInventoryEntry({
      workspaceId: whole.workspaceId,
      partId: whole.partId,
      entryType: "ADJUSTMENT",
      quantity: "-1",
      toLocationId: whole.locationId,
      adjustmentReason: "LOST"
    });

    const response = await createEntry(
      jsonRequest(`${base}/inventory/entries`, "POST", divisible.token, {
        partId: divisible.partId,
        entryType: "ADJUSTMENT",
        quantity: "-0.5",
        toLocationId: divisible.locationId
      })
    );
    assert.equal(response.status, 200, await response.clone().text());

    const item = await addOrderItem({
      workspaceId: divisible.workspaceId,
      orderId: divisible.draftId,
      partId: divisible.partId,
      quantity: " 1.5 ",
      unitPrice: " 0.125 ",
      taxRate: " 8 "
    });
    assert.equal(item.quantity.toString(), "1.5");
    assert.equal(item.unitPrice?.toString(), "0.125");

    await addShoppingListItem({
      workspaceId: whole.workspaceId,
      listId: whole.listId,
      partId: whole.partId,
      quantity: " 2 "
    });

    const [d, w] = await Promise.all(
      [divisible.partId, whole.partId].map((id) =>
        prisma.part.findUniqueOrThrow({ where: { id }, select: { currentStock: true, plannedQty: true } })
      )
    );
    assert.equal(d?.currentStock.toString(), "12");
    assert.equal(w?.currentStock.toString(), "12");
    // 4 on the draft order + 3 on the list, plus 1.5 more on the order (divisible) or 2 on the list.
    assert.equal(d?.plannedQty.toString(), "8.5");
    assert.equal(w?.plannedQty.toString(), "9");
  });
});
