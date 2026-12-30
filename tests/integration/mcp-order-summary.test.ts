import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as addItemOverRest } from "../../src/app/api/v1/purchase-orders/[orderId]/items/route";
import { PATCH as updateOrderOverRest } from "../../src/app/api/v1/purchase-orders/[orderId]/route";
import { bearer, createTestToken } from "./apiFixtures";
import { setup } from "./receiptFixtures";

/**
 * Over MCP a tool that changes a purchase order answers the order's summary, as `list_purchase_orders`
 * gives it, and what is new beside it (#793). REST answers the whole order.
 */

type Row = Record<string, unknown> & { id: string; status: string; itemCount: number; totalNetValue: string | null };
type Order = Row & {
  items: Array<{ id: string; quantity: string }>;
  additionalCosts: Array<{ id: string }>;
  receipts: Array<{ id: string }>;
  returns: Array<{ id: string }>;
};

/** What a whole order has and its summary has not. */
const DETAILS = ["items", "additionalCosts", "receipts", "returns"];

async function connect(label: string) {
  const scope = await setup(label);
  const token = await createTestToken(scope.userId, scope.workspaceId, { access: "read-write" });
  const client = new Client({ name: "oso-integration-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(token.value) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    })
  );

  const call = async <T,>(name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, `${name}: ${JSON.stringify(result.content)}`);
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    assert.deepEqual(JSON.parse(text), result.structuredContent, name);
    return { data: result.structuredContent as T, size: text.length };
  };
  const listed = async (orderId: string) => {
    const { data } = await call<{ items: Row[] }>("list_purchase_orders", {});
    return data.items.find((row) => row.id === orderId)!;
  };
  return { scope, token: token.value, client, call, listed };
}

describe("MCP tools that change a purchase order (#793)", () => {
  test("each answers the order as the list has it after the change, without its lines", async () => {
    const { scope, client, call, listed } = await connect("mcp-order-summary");
    const created = await call<Order>("create_purchase_order", { supplierId: scope.supplierId, currency: "EUR", taxRate: "23" });
    const orderId = created.data.id;
    assert.deepEqual(created.data.items, [], "an order just created is answered whole");
    const whole = async () => (await call<Order>("get_purchase_order", { orderId })).data;

    /** Calls the tool and checks the order in its answer; answers what stands beside the order. */
    const change = async (name: string, args: Record<string, unknown>, expected: Partial<Row>) => {
      const { data } = await call<Record<string, unknown>>(name, { orderId, ...args });
      const { purchaseOrder, ...beside } = data;
      const summary = (purchaseOrder ?? data) as Row;
      assert.deepEqual(summary, await listed(orderId), name);
      assert.deepEqual(DETAILS.filter((field) => field in summary), [], name);
      for (const [field, value] of Object.entries(expected)) assert.equal(summary[field], value, `${name}: ${field}`);
      return purchaseOrder ? beside : {};
    };

    await change("update_purchase_order", { notes: "From the invoice" }, { status: "DRAFT", notes: "From the invoice" });
    const { itemId, ...nothingElse } = await change(
      "add_purchase_order_item",
      { partId: scope.partId, quantity: "4", unitPrice: "2.50" },
      { itemCount: 1, totalNetValue: "10.00", totalGrossValue: "12.30" }
    );
    assert.deepEqual(nothingElse, {});
    const added = await change("add_purchase_order_items", { items: [{ partId: scope.twinId, quantity: "3" }] }, { itemCount: 2 });
    const twinItem = (await whole()).items.find((item) => item.id !== itemId)!.id;
    assert.deepEqual(added, { addedCount: 1, itemIds: [twinItem] });
    await change("update_purchase_order_item", { itemId: twinItem, unitPrice: "1" }, { totalNetValue: "13.00" });
    await change("remove_purchase_order_item", { itemId: twinItem }, { itemCount: 1, totalNetValue: "10.00" });

    const { costId } = await change(
      "add_purchase_order_cost",
      { label: "Shipping", amount: "5" },
      { totalNetValue: "15.00" }
    );
    await change("update_purchase_order_cost", { costId, amount: "6" }, { totalNetValue: "16.00" });
    await change("delete_purchase_order_cost", { costId }, { totalNetValue: "10.00" });

    await change("mark_purchase_order_ordered", {}, { status: "ORDERED" });
    await change("revert_purchase_order_to_draft", {}, { status: "DRAFT", orderedAt: null });
    await change("mark_purchase_order_ordered", {}, { status: "ORDERED", lockedAfterReceipt: false });

    const receive = (quantity: string) => ({ items: [{ itemId, quantity, locationId: scope.a }] });
    assert.deepEqual(
      await change("receive_purchase_order_items", receive("1"), { status: "ORDERED", lockedAfterReceipt: true }),
      { overDeliveries: [] }
    );
    await change("undo_purchase_order_receipt", { receiptId: (await whole()).receipts[0]!.id }, { lockedAfterReceipt: false });
    assert.deepEqual(await change("receive_purchase_order_items", receive("5"), { status: "RECEIVED" }), {
      overDeliveries: [{ itemId, orderedQuantity: "4", receivedQuantity: "5" }]
    });
    await change(
      "return_purchase_order_item",
      { itemId, quantity: "1", locationId: scope.a, replacement: true },
      { status: "ORDERED" }
    );
    await change("undo_purchase_order_return", { returnId: (await whole()).returns[0]!.id }, { status: "RECEIVED" });
    await change("return_purchase_order_item", { itemId, quantity: "1", locationId: scope.a, replacement: true }, {});
    await change("close_purchase_order", {}, { status: "CLOSED" });

    const other = await call<Order>("create_purchase_order", { supplierId: scope.supplierId, currency: "EUR" });
    const otherId = { orderId: other.data.id };
    await call("add_purchase_order_item", { ...otherId, partId: scope.partId, quantity: "1" });
    await call("mark_purchase_order_ordered", otherId);
    const cancelled = await call<Row>("cancel_purchase_order", otherId);
    assert.equal(cancelled.data.status, "CANCELLED");
    assert.deepEqual(cancelled.data, await listed(other.data.id));

    await client.close();
  });

  test("the answer to the 40th line is as short as the one to the first", async () => {
    const { scope, client, call } = await connect("mcp-order-summary-long");
    const created = await call<Order>("create_purchase_order", { supplierId: scope.supplierId, currency: "EUR", taxRate: "23" });
    const sizes: number[] = [];
    for (let line = 1; line <= 40; line += 1) {
      const added = await call("add_purchase_order_item", {
        orderId: created.data.id,
        description: `Invoice line ${line}`,
        quantity: "10",
        unitPrice: "1.25"
      });
      sizes.push(added.size);
    }
    console.log(`#793: ${sizes[0]} characters after the first line, ${sizes.at(-1)} after the 40th`);
    // The count of items and the four totals grow by a few digits, nothing else does.
    assert.ok(sizes.at(-1)! - sizes[0]! < 20, `${sizes[0]} and ${sizes.at(-1)}`);

    await client.close();
  });

  test("REST answers the whole order", async () => {
    const { scope, token, client, call } = await connect("rest-order-whole");
    const created = await call<Order>("create_purchase_order", { supplierId: scope.supplierId, currency: "EUR" });
    const orderId = created.data.id;
    const send = (method: string, path: string, body: unknown) =>
      new Request(`http://localhost/api/v1/purchase-orders/${path}`, {
        method,
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify(body)
      });
    const context = { params: Promise.resolve({ orderId }) };
    const added = (await (
      await addItemOverRest(send("POST", `${orderId}/items`, { partId: scope.partId, quantity: "2" }), context)
    ).json()) as { itemId: string; purchaseOrder: Order };
    assert.deepEqual(added.purchaseOrder.items.map((item) => item.id), [added.itemId]);

    const updated = (await (await updateOrderOverRest(send("PATCH", orderId, { notes: "Whole" }), context)).json()) as Order;
    assert.deepEqual(updated, (await call<Order>("get_purchase_order", { orderId })).data);

    await client.close();
  });
});
