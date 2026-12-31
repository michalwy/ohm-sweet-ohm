// Before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as getOrder, PATCH as patchOrder } from "../../src/app/api/v1/purchase-orders/[orderId]/route";
import { savePurchaseOrderForWorkspace } from "../../src/server/purchase-orders/purchaseOrderActions";
import {
  addOrderItem,
  cancelOrder,
  closeOrder,
  createPurchaseOrder,
  deletePurchaseOrder,
  getPurchaseOrderDetail,
  getPurchaseOrders,
  markOrdered,
  receiveItems,
  revertOrderToDraft,
  updatePurchaseOrder
} from "../../src/server/purchase-orders/purchaseOrderMutations";
import { savePurchaseOrder, type SavePurchaseOrderInput } from "../../src/server/purchase-orders/purchaseOrderSave";
import { SaveRefusedError } from "../../src/server/recordSave";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";
import { signInAsOwner } from "./signedInOwner";

/** The parcels a purchase order comes in (#851): numbers and links, which change nothing else of the order. */

type Parcels = NonNullable<SavePurchaseOrderInput["parcels"]>;

async function setup() {
  const { workspace, owner } = await createApiTestWorkspace("po-parcels");
  const workspaceId = workspace.id;
  const suffix = uniqueSuffix();
  const named = (name: string) => ({ workspaceId, name: `${name} ${suffix}`, normalizedName: `${name}-${suffix}` });
  const unit = await prisma.unit.create({ data: { ...named("pcs"), symbol: "pcs", allowsFraction: false } });
  const supplier = await prisma.organization.create({ data: named("supplier") });
  const location = await prisma.storageLocation.create({ data: { ...named("bin"), isAssignable: true } });
  const part = await prisma.part.create({
    data: { workspaceId, unitId: unit.id, manufacturerId: supplier.id, catalogNumber: `PARCEL-${suffix}` }
  });

  const draft = async () => {
    const { id } = await createPurchaseOrder({ workspaceId, createdByUserId: owner.id, supplierId: supplier.id });
    await addOrderItem({ workspaceId, orderId: id, partId: part.id, quantity: "5", unitPrice: "1" });
    return id;
  };
  const ordered = async () => {
    const id = await draft();
    await markOrdered({ workspaceId, orderId: id });
    return id;
  };
  const receive = async (orderId: string, quantity: string) => {
    const [item] = (await read(orderId)).items;
    await receiveItems({
      workspaceId,
      orderId,
      createdByUserId: owner.id,
      items: [{ itemId: item!.id, quantity, locationId: location.id }]
    });
  };
  const read = async (orderId: string) => {
    const detail = await getPurchaseOrderDetail(workspaceId, orderId);
    assert.ok(detail);
    return detail;
  };
  const save = (orderId: string, parcels: Parcels) =>
    savePurchaseOrder({ workspaceId, userId: owner.id, order: { id: orderId }, parcels });
  const parcelsOf = async (orderId: string) =>
    (await read(orderId)).parcels.map(({ carrier, trackingNumber, trackingUrl }) => ({ carrier, trackingNumber, trackingUrl }));

  return { workspace, workspaceId, owner, part, draft, ordered, receive, read, save, parcelsOf };
}

async function refusedWith(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (error instanceof SaveRefusedError) return error.refusals;
    return (error as Error).message;
  }
  throw new assert.AssertionError({ message: "nothing was refused" });
}

const seen = <P extends { id: string }>({ id, ...rest }: P) => ({ id, seen: rest });
const inpost = (trackingNumber: string) => ({
  carrier: "INPOST",
  trackingNumber,
  trackingUrl: `https://inpost.pl/sledzenie-przesylek?number=${trackingNumber}`
});

describe("parcels of a purchase order (#851)", () => {
  test("are added, changed and removed in one save, in the order they were added", async () => {
    const f = await setup();
    const orderId = await f.ordered();
    const link = "https://track.example/a?b=1";
    await f.save(orderId, {
      added: [
        { carrier: "INPOST", trackingNumber: "600 1" },
        { carrier: "OTHER", trackingNumber: "", trackingUrl: link },
        { carrier: "GLS", trackingNumber: "A&b=1" }
      ]
    });
    assert.deepEqual(await f.parcelsOf(orderId), [
      inpost("6001"),
      { carrier: "OTHER", trackingNumber: null, trackingUrl: link },
      { carrier: "GLS", trackingNumber: "A&b=1", trackingUrl: "https://gls-group.com/PL/pl/sledzenie-paczek/?match=A%26b%3D1" }
    ]);

    const [first, second] = (await f.read(orderId)).parcels;
    await f.save(orderId, {
      added: [{ carrier: "UPS", trackingNumber: "1Z" }],
      changed: [{ ...seen(first!), set: { carrier: "INPOST", trackingNumber: "6002" } }],
      removed: [seen(second!)]
    });
    assert.deepEqual((await f.parcelsOf(orderId)).map(({ carrier, trackingNumber }) => `${carrier} ${trackingNumber}`), [
      "INPOST 6002",
      "GLS A&b=1",
      "UPS 1Z"
    ]);
  });

  test("one that somebody else changed or removed is not overwritten, and nothing of the save is kept", async () => {
    const f = await setup();
    const orderId = await f.ordered();
    await f.save(orderId, { added: [{ carrier: "INPOST", trackingNumber: "1" }, { carrier: "INPOST", trackingNumber: "2" }] });
    const [first, second] = (await f.read(orderId)).parcels;
    await f.save(orderId, { changed: [{ ...seen(first!), set: { carrier: "INPOST", trackingNumber: "11" } }], removed: [seen(second!)] });

    const refusals = await refusedWith(
      f.save(orderId, {
        added: [{ carrier: "DPD", trackingNumber: "3" }],
        changed: [{ ...seen(first!), set: { carrier: "INPOST", trackingNumber: "12" } }],
        removed: [seen(second!)]
      })
    );
    assert.ok(Array.isArray(refusals));
    assert.deepEqual(refusals.map(({ on, code }) => [on, code]).sort(), [
      ["parcel", "changed-meanwhile"],
      ["parcel", "parcel-not-found"]
    ]);
    assert.deepEqual(await f.parcelsOf(orderId), [inpost("11")]);
  });

  test("each that cannot be saved is named", async () => {
    const f = await setup();
    const orderId = await f.ordered();
    const refusals = await refusedWith(
      f.save(orderId, {
        added: [
          { carrier: "DPD" },
          { carrier: "OTHER", trackingUrl: "javascript:alert(1)" },
          { carrier: "PIGEON", trackingNumber: "1" },
          { carrier: "GLS", trackingNumber: "1" }
        ]
      })
    );
    assert.deepEqual(refusals, [
      { on: "parcel", list: "added", index: 0, fields: ["trackingNumber"], code: "missing-tracking-number" },
      { on: "parcel", list: "added", index: 1, fields: ["trackingUrl"], code: "invalid-tracking-url" },
      { on: "parcel", list: "added", index: 2, fields: ["carrier"], code: "invalid-parcel-carrier" }
    ]);
    assert.deepEqual(await f.parcelsOf(orderId), []);
  });

  test("a draft and a cancelled order take none; a partly received, a received and a closed one do", async () => {
    const f = await setup();
    const added = [{ carrier: "DPD", trackingNumber: "1" }];
    const codeOf = async (orderId: string) => {
      const refusals = await refusedWith(f.save(orderId, { added }));
      assert.ok(Array.isArray(refusals));
      const viaApi = await refusedWith(updatePurchaseOrder({ workspaceId: f.workspaceId, orderId, parcels: added }));
      assert.deepEqual([...new Set(refusals.map(({ code }) => code))], [viaApi]);
      return viaApi;
    };

    assert.equal(await codeOf(await f.draft()), "parcels-not-on-draft");
    const cancelled = await f.ordered();
    await f.save(cancelled, { added });
    await cancelOrder({ workspaceId: f.workspaceId, orderId: cancelled });
    assert.equal(await codeOf(cancelled), "order-cancelled");
    assert.equal((await f.parcelsOf(cancelled)).length, 1);

    const [partly, received, closed] = [await f.ordered(), await f.ordered(), await f.ordered()];
    await f.receive(partly, "2");
    await f.receive(received, "5");
    await f.receive(closed, "2");
    await closeOrder({ workspaceId: f.workspaceId, orderId: closed });
    for (const [orderId, status] of [[partly, "ORDERED"], [received, "RECEIVED"], [closed, "CLOSED"]] as const) {
      await f.save(orderId, { added });
      await updatePurchaseOrder({ workspaceId: f.workspaceId, orderId, parcels: [...added, { carrier: "UPS", trackingNumber: "2" }] });
      const detail = await f.read(orderId);
      assert.deepEqual([detail.status, detail.parcels.length], [status, 2]);
    }
  });

  test("an order that is a draft again keeps its parcels, and gives them back when it is placed", async () => {
    const f = await setup();
    const orderId = await f.ordered();
    await f.save(orderId, { added: [{ carrier: "INPOST", trackingNumber: "1" }] });
    await revertOrderToDraft({ workspaceId: f.workspaceId, orderId });
    const [parcel] = (await f.read(orderId)).parcels;
    const refusals = await refusedWith(f.save(orderId, { removed: [seen(parcel!)] }));
    assert.ok(Array.isArray(refusals) && refusals[0]?.code === "parcels-not-on-draft");
    // Sent back as they were read, they change nothing.
    await updatePurchaseOrder({ workspaceId: f.workspaceId, orderId, notes: "n", parcels: [parcel!] });
    await markOrdered({ workspaceId: f.workspaceId, orderId });
    assert.deepEqual((await f.read(orderId)).parcels, [parcel]);
  });

  test("change neither the order's status, its receipts and items, nor the stock", async () => {
    const f = await setup();
    const orderId = await f.ordered();
    await f.receive(orderId, "2");
    const rest = async () => {
      const order = { ...(await f.read(orderId)), parcels: null, updatedAt: null };
      const part = await prisma.part.findUniqueOrThrow({ where: { id: f.part.id }, omit: { updatedAt: true } });
      const entries = await prisma.inventoryEntry.findMany({ where: { workspaceId: f.workspaceId } });
      return { order, part, entries };
    };
    const before = await rest();
    await f.save(orderId, { added: [{ carrier: "INPOST", trackingNumber: "1" }] });
    assert.deepEqual(await rest(), before);
    const [parcel] = (await f.read(orderId)).parcels;
    await f.save(orderId, { changed: [{ ...seen(parcel!), set: { carrier: "DPD", trackingNumber: "2" } }] });
    assert.deepEqual(await rest(), before);
    await updatePurchaseOrder({ workspaceId: f.workspaceId, orderId, parcels: [] });
    assert.deepEqual(await rest(), before);
    assert.deepEqual(await f.parcelsOf(orderId), []);
  });

  test("the list shows them, and its search finds an order by a number, also typed with spaces", async () => {
    const f = await setup();
    const [orderId, other] = [await f.ordered(), await f.ordered()];
    await f.save(orderId, { added: [{ carrier: "INPOST", trackingNumber: "6Ab0 1234 5678" }] });
    await f.save(other, { added: [{ carrier: "INPOST", trackingNumber: "999" }] });
    for (const searchQuery of ["6Ab012345678", "b0123", "6ab0 1234 56"]) {
      const { items } = await getPurchaseOrders(f.workspaceId, { searchQuery });
      assert.deepEqual(items.map(({ id }) => id), [orderId], searchQuery);
      assert.equal(items[0]?.parcels[0]?.trackingUrl, inpost("6Ab012345678").trackingUrl);
    }
  });

  test("go with the order when it is deleted", async () => {
    const f = await setup();
    const orderId = await f.ordered();
    await f.save(orderId, { added: [{ carrier: "INPOST", trackingNumber: "1" }] });
    await deletePurchaseOrder({ workspaceId: f.workspaceId, orderId });
    assert.equal(await prisma.purchaseOrderParcel.count({ where: { workspaceId: f.workspaceId } }), 0);
  });

  test("the app's action saves them", async () => {
    const f = await setup();
    const orderId = await f.ordered();
    const cookie = await signInAsOwner(f.workspaceId);
    const result = await runInRequest(cookie, () =>
      savePurchaseOrderForWorkspace({
        workspaceSlug: f.workspace.slug,
        order: { id: orderId },
        parcels: { added: [{ carrier: "INPOST", trackingNumber: "1" }] }
      })
    );
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(await f.parcelsOf(orderId), [inpost("1")]);
  });
});

describe("parcels in REST and MCP (#851)", () => {
  const url = (orderId: string) => `http://localhost/api/v1/purchase-orders/${orderId}`;

  test("REST replaces the whole list, keeps those that stay, and names each it cannot take", async () => {
    const f = await setup();
    const orderId = await f.ordered();
    const { value: token } = await createTestToken(f.owner.id, f.workspaceId, { access: "read-write" });
    const { value: reader } = await createTestToken(f.owner.id, f.workspaceId, { access: "read-only" });
    const context = { params: Promise.resolve({ orderId }) };
    const patch = async (body: unknown, by = token) => {
      const response = await patchOrder(
        new Request(url(orderId), {
          method: "PATCH",
          headers: { ...bearer(by), "content-type": "application/json" },
          body: JSON.stringify(body)
        }),
        context
      );
      return { status: response.status, body: await response.json() };
    };

    const first = await patch({ parcels: [{ carrier: "INPOST", trackingNumber: "1" }, { carrier: "INPOST", trackingNumber: "2" }] });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.parcels, [inpost("1"), inpost("2")]);
    const [, kept] = (await f.read(orderId)).parcels;

    // What was read goes back with one more.
    const second = await patch({ parcels: [first.body.parcels[1], { carrier: "DPD", trackingNumber: "3" }] });
    assert.deepEqual(second.body.parcels.map((parcel: { trackingNumber: string }) => parcel.trackingNumber), ["2", "3"]);
    assert.equal((await f.read(orderId)).parcels[0]?.id, kept?.id);

    // Without `parcels` they stay, and another field changes.
    assert.equal((await patch({ notes: "late" })).body.parcels.length, 2);

    const refused = await patch({ parcels: [{ carrier: "DPD", trackingNumber: "3" }, { carrier: "DPD" }, { carrier: "OTHER", trackingUrl: "ftp://x" }] });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error.code, "missing-tracking-number");
    assert.match(JSON.stringify(refused.body), /parcels\.1\.trackingNumber.*parcels\.2\.trackingUrl.*invalid-tracking-url/);
    assert.equal((await patch({ parcels: [{ carrier: "PIGEON", trackingNumber: "3" }] })).status, 400);

    assert.equal((await patch({ parcels: [] }, reader)).body.error.code, "permission-denied");
    const read = await getOrder(new Request(url(orderId), { headers: bearer(reader) }), context);
    assert.equal(((await read.json()) as { parcels: unknown[] }).parcels.length, 2);

    const draftId = await f.draft();
    const onDraft = await patchOrder(
      new Request(url(draftId), {
        method: "PATCH",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify({ parcels: [{ carrier: "DPD", trackingNumber: "3" }] })
      }),
      { params: Promise.resolve({ orderId: draftId }) }
    );
    assert.equal(onDraft.status, 409);
    assert.equal(((await onDraft.json()) as { error: { code: string } }).error.code, "parcels-not-on-draft");
  });

  test("MCP takes them with update_purchase_order", async () => {
    const f = await setup();
    const orderId = await f.ordered();
    const { value: token } = await createTestToken(f.owner.id, f.workspaceId, { access: "read-write" });
    const client = new Client({ name: "oso-integration-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
        requestInit: { headers: bearer(token) },
        fetch: (input, init) => mcpPost(new Request(input, init))
      })
    );
    const updated = await client.callTool({
      name: "update_purchase_order",
      arguments: { orderId, parcels: [{ carrier: "INPOST", trackingNumber: "1" }] }
    });
    assert.ok(!updated.isError, JSON.stringify(updated));
    const read = await client.callTool({ name: "get_purchase_order", arguments: { orderId } });
    assert.deepEqual((read.structuredContent as { parcels: unknown }).parcels, [inpost("1")]);
    await client.close();
  });
});
