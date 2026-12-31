import assert from "node:assert/strict";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as listMovements, POST as createMovement } from "../../src/app/api/v1/inventory/entries/route";
import { POST as addCost } from "../../src/app/api/v1/purchase-orders/[orderId]/additional-costs/route";
import { PATCH as updateCost } from "../../src/app/api/v1/purchase-orders/[orderId]/additional-costs/[costId]/route";
import { POST as addItems } from "../../src/app/api/v1/purchase-orders/[orderId]/items/batch/route";
import { POST as addItem } from "../../src/app/api/v1/purchase-orders/[orderId]/items/route";
import { PATCH as updateItem } from "../../src/app/api/v1/purchase-orders/[orderId]/items/[itemId]/route";
import { POST as receive } from "../../src/app/api/v1/purchase-orders/[orderId]/receive/route";
import { PATCH as changeReceiptDate } from "../../src/app/api/v1/purchase-orders/[orderId]/receipts/[receiptId]/route";
import { GET as getOrder, PATCH as updateOrder } from "../../src/app/api/v1/purchase-orders/[orderId]/route";
import { errorStatusForCode } from "../../src/server/api/errorStatus";
import { bearer } from "./apiFixtures";

/** Purchase orders through REST and through MCP, so that one test runs through both (#794, #795). */

export type Item = {
  id: string;
  partId: string | null;
  quantity: string;
  unitPrice: string | null;
  unitGrossPrice: string | null;
  lineNetValue: string | null;
  lineGrossValue: string | null;
};
export type Order = {
  status: string;
  receipts: Array<{ id: string; receivedAt: string; createdAt: string }>;
  items: Item[];
  additionalCosts: Array<{ id: string; amount: string; grossAmount: string | null; entered: unknown }>;
  totalNetValue: string | null;
  totalGrossValue: string | null;
};
export type Args = Record<string, unknown>;
type AddedItems = { addedCount: number; itemIds: string[] };

/** The calls the tests make, through one of the two adapters. A refusal is thrown (`RefusedError`). */
export type Movement = {
  id: string;
  entryType: string;
  quantity: string;
  occurredAt: string;
  createdAt: string;
  exchangeRate: unknown;
};
export type MovementPage = {
  items: Movement[];
  nextCursor: string | null;
};
export type Api = {
  addItem(orderId: string, args: Args): Promise<string>;
  addItems(orderId: string, items: Args[]): Promise<AddedItems>;
  updateItem(orderId: string, itemId: string, args: Args): Promise<void>;
  addCost(orderId: string, args: Args): Promise<string>;
  updateCost(orderId: string, costId: string, args: Args): Promise<void>;
  updateOrder(orderId: string, args: Args): Promise<void>;
  receive(orderId: string, args: Args): Promise<void>;
  changeReceiptDate(orderId: string, receiptId: string, args: Args): Promise<void>;
  /** Records a movement by hand. */
  move(args: Args): Promise<Movement>;
  /** A page of a part's movements, and the cursor of the next one. */
  movements(partId: string, args?: Record<string, string>): Promise<MovementPage>;
  read(orderId: string): Promise<Order>;
  close(): Promise<void>;
};

type Refusal = { code: string; issues?: Array<{ path: string; code: string; message: string }> };

/** What an adapter refused, its code as the message. */
export class RefusedError extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.code);
  }
}

export async function restApi(token: string): Promise<Api> {
  type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
  const send = async <T,>(handler: unknown, method: string, params: Args, body?: Args) => {
    const response = await (handler as Handler)(
      new Request("http://localhost/api/v1/purchase-orders", {
        method,
        headers: { ...bearer(token), "content-type": "application/json" },
        body: body && JSON.stringify(body)
      }),
      { params: Promise.resolve(params as never) }
    );
    const answer = (await response.json()) as T;
    if (!response.ok) {
      const { error } = answer as { error: Refusal };
      assert.equal(response.status, errorStatusForCode(error.code), JSON.stringify(answer));
      throw new RefusedError(error);
    }
    return answer;
  };
  return {
    addItem: async (orderId, args) => (await send<{ itemId: string }>(addItem, "POST", { orderId }, args)).itemId,
    addItems: async (orderId, items) => {
      const { addedCount, itemIds } = await send<AddedItems>(addItems, "POST", { orderId }, { items });
      return { addedCount, itemIds };
    },
    updateItem: async (orderId, itemId, args) => void (await send(updateItem, "PATCH", { orderId, itemId }, args)),
    addCost: async (orderId, args) => (await send<{ costId: string }>(addCost, "POST", { orderId }, args)).costId,
    updateCost: async (orderId, costId, args) => void (await send(updateCost, "PATCH", { orderId, costId }, args)),
    updateOrder: async (orderId, args) => void (await send(updateOrder, "PATCH", { orderId }, args)),
    receive: async (orderId, args) => void (await send(receive, "POST", { orderId }, args)),
    changeReceiptDate: async (orderId, receiptId, args) => void (await send(changeReceiptDate, "PATCH", { orderId, receiptId }, args)),
    move: (args) => send<Movement>(createMovement, "POST", {}, args),
    movements: async (partId, args = {}) => {
      const response = await listMovements(
        new Request(`http://localhost/api/v1/inventory/entries?${new URLSearchParams({ partId, ...args })}`, { headers: bearer(token) }),
        { params: Promise.resolve({}) } as never
      );
      return (await response.json()) as MovementPage;
    },
    read: (orderId) => send<Order>(getOrder, "GET", { orderId }),
    close: async () => {}
  };
}

export async function mcpApi(token: string): Promise<Api> {
  const client = new Client({ name: "oso-integration-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    })
  );
  const call = async <T,>(name: string, args: Args) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    if (result.isError) throw new RefusedError((JSON.parse(text) as { error: Refusal }).error);
    return result.structuredContent as T;
  };
  return {
    addItem: async (orderId, args) => (await call<{ itemId: string }>("add_purchase_order_item", { orderId, ...args })).itemId,
    addItems: async (orderId, items) => {
      const answer = await call<AddedItems>("add_purchase_order_items", { orderId, items });
      assert.ok(JSON.stringify(answer).length < 5_000, "the answer does not grow with the order's lines");
      return { addedCount: answer.addedCount, itemIds: answer.itemIds };
    },
    updateItem: async (orderId, itemId, args) => void (await call("update_purchase_order_item", { orderId, itemId, ...args })),
    addCost: async (orderId, args) => (await call<{ costId: string }>("add_purchase_order_cost", { orderId, ...args })).costId,
    updateCost: async (orderId, costId, args) => void (await call("update_purchase_order_cost", { orderId, costId, ...args })),
    updateOrder: async (orderId, args) => void (await call("update_purchase_order", { orderId, ...args })),
    receive: async (orderId, args) => void (await call("receive_purchase_order_items", { orderId, ...args })),
    changeReceiptDate: async (orderId, receiptId, args) =>
      void (await call("change_purchase_order_receipt_date", { orderId, receiptId, ...args })),
    move: (args) => call<Movement>("create_inventory_entry", args),
    movements: (partId, { pageSize, ...args } = {}) =>
      call<MovementPage>("list_inventory_entries", { partId, ...args, ...(pageSize ? { pageSize: Number(pageSize) } : {}) }),
    read: (orderId) => call<Order>("get_purchase_order", { orderId }),
    close: () => client.close()
  };
}

/** An order's figures without what differs between two orders. */
export const figures = (order: Order) => ({
  items: order.items.map(({ quantity, unitPrice, unitGrossPrice, lineNetValue, lineGrossValue }) => [
    quantity,
    unitPrice,
    unitGrossPrice,
    lineNetValue,
    lineGrossValue
  ]),
  costs: order.additionalCosts.map(({ amount, grossAmount, entered }) => [amount, grossAmount, entered]),
  totals: [order.totalNetValue, order.totalGrossValue]
});

export const ADAPTERS = [["REST", restApi], ["MCP", mcpApi]] as const;
