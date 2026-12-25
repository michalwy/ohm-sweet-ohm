// Before any module that loads Next.js: server actions need its request scope (isolation/requestScope.ts).
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { GET as getOrder } from "../../src/app/api/v1/purchase-orders/[orderId]/route";
import { GET as getList } from "../../src/app/api/v1/shopping-lists/[listId]/route";
import type { PartLifecycleStatus } from "../../src/lib/partLifecycle";
import { uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture, partRequest, withMcp } from "./partScreenFixture";

/**
 * Where a part is about to be used, its lifecycle status comes with it (#634): a BOM line pinned to
 * it, a shopping list item and a purchase order item. It is the part's status now, and it blocks
 * nothing.
 */

type Status = PartLifecycleStatus | null;
type BomLine = { id: string; pinnedPart: { id: string; lifecycleStatus: Status } | null; matchCount: number };
type Item = { id: string; partId: string | null; partLifecycleStatus: Status };
type WithItems = { items: Item[] };

/** An obsolete part, pinned on a BOM line, put on a shopping list and ordered from it. */
async function useObsoletePart(label: string) {
  const { workspace, token, unitId } = await createPartScreenFixture(label);
  const supplier = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: "Supplier",
      normalizedName: "supplier",
      roles: { create: [{ role: "supplier" }] }
    }
  });

  const used = await withMcp(token, async (call) => {
    const write = async <T>(name: string, args: Record<string, unknown>) => {
      const { data, error } = await call(name, args);
      assert.equal(error, undefined, `${name} is not refused`);
      return data as T;
    };

    const { id: partId } = await write<{ id: string }>("create_part", {
      catalogNumber: `LM-${uniqueSuffix()}`,
      manufacturerName: "Acme",
      unitId,
      lifecycleStatus: "OBSOLETE"
    });
    const design = await write<{ revisions: { id: string }[] }>("create_design", {
      name: `Design ${uniqueSuffix()}`
    });
    const revisionId = design.revisions[0].id;
    const line = await write<BomLine>("create_bom_line_item", {
      revisionId,
      designators: "U1",
      pinnedPartId: partId
    });
    const { id: listId } = await write<{ id: string }>("create_shopping_list", { name: "To buy" });
    const item = await write<Item>("add_shopping_list_item", { listId, partId, quantity: "2" });
    const { purchaseOrderId: orderId } = await write<{ purchaseOrderId: string }>(
      "convert_shopping_list_to_purchase_order",
      { listId, itemIds: [item.id], supplierId: supplier.id }
    );
    await write("add_purchase_order_item", { orderId, description: "Shipping box", quantity: "1" });
    await write("mark_purchase_order_ordered", { orderId });

    return { partId, revisionId, line, item, listId, orderId };
  });

  return { token, ...used };
}

describe("the lifecycle status where a part is used (#634)", () => {
  test("an obsolete part can be pinned, listed and ordered, and its status comes with each line", async () => {
    const { token, partId, revisionId, line, item, listId, orderId } = await useObsoletePart("marks-mcp");

    assert.equal(line.pinnedPart?.lifecycleStatus, "OBSOLETE");
    assert.equal(line.matchCount, 1, "the line still matches the part");
    assert.equal(item.partLifecycleStatus, "OBSOLETE");

    await withMcp(token, async (call) => {
      /** The status that each place gives for the part, and for the free-text order item. */
      const read = async () => {
        const bom = (await call("list_bom_line_items", { revisionId })).data as { items: BomLine[] };
        const list = (await call("get_shopping_list", { listId })).data as WithItems;
        const order = (await call("get_purchase_order", { orderId })).data as WithItems;
        const ordered = order.items.find((entry) => entry.partId === partId);
        const freeText = order.items.find((entry) => entry.partId === null);
        assert.ok(ordered && freeText);

        return {
          bom: bom.items.map((entry) => entry.pinnedPart?.lifecycleStatus),
          list: list.items.map((entry) => entry.partLifecycleStatus),
          order: ordered.partLifecycleStatus,
          freeText: freeText.partLifecycleStatus
        };
      };

      assert.deepEqual(await read(), { bom: ["OBSOLETE"], list: ["OBSOLETE"], order: "OBSOLETE", freeText: null });

      // The part's status now, not the one it had when the lines were added.
      await call("update_part", { id: partId, lifecycleStatus: "LAST_TIME_BUY" });
      assert.deepEqual(await read(), {
        bom: ["LAST_TIME_BUY"],
        list: ["LAST_TIME_BUY"],
        order: "LAST_TIME_BUY",
        freeText: null
      });

      await call("update_part", { id: partId, lifecycleStatus: null });
      assert.deepEqual(await read(), { bom: [null], list: [null], order: null, freeText: null });
    });
  });

  test("REST returns it with a shopping list's and a purchase order's items", async () => {
    const { token, partId, listId, orderId } = await useObsoletePart("marks-rest");
    const statuses = async (response: Response) =>
      ((await response.json()) as WithItems).items
        .filter((entry) => entry.partId === partId)
        .map((entry) => entry.partLifecycleStatus);

    const list = await getList(partRequest(`/shopping-lists/${listId}`, token), {
      params: Promise.resolve({ listId })
    });
    const order = await getOrder(partRequest(`/purchase-orders/${orderId}`, token), {
      params: Promise.resolve({ orderId })
    });

    assert.deepEqual(await statuses(list), ["OBSOLETE"]);
    assert.deepEqual(await statuses(order), ["OBSOLETE"]);
  });
});
