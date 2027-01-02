import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { prisma } from "./ownerPrisma";
import { CONFIRMED_TOOLS } from "../../src/server/mcp/elicitation";
import { adminMcpTools, mcpTools } from "../../src/server/mcp/tools";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { createApiTestWorkspace, createTestToken, insertTestTokenRow, uniqueSuffix } from "./apiFixtures";
import { uniqueCurrency } from "./currencyCodes";

/**
 * Asking the user in the middle of a tool call (#357, ADR 0044).
 *
 * For each of the three situations: a client of revision 2026-07-28 that declares elicitation is
 * asked and the call completes with the answer; a decline (or cancel) leaves nothing changed; a
 * client without elicitation — of either revision — gets today's result. Every tool that asks for a
 * confirmation is called once by a client that declines, which must be asked and must change
 * nothing.
 *
 * The exchange-rate provider is stubbed to have no rate (`globalThis.fetch`); each test uses a
 * currency code of its own, since the provider's cache is shared by every workspace.
 */

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

function providerWithoutRates() {
  globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
}

type Answer = (request: ElicitRequest["params"]) => ElicitResult | Promise<ElicitResult>;

type Asked = ElicitRequest["params"][];

/**
 * A real MCP client whose requests go straight to the route handler. With `answer`, it declares
 * form elicitation and answers each question with it; `asked` collects the questions. `rewriteArgs`
 * changes a tool call's arguments on their way out, for a client that answers with another call.
 */
async function connect(
  token: string,
  {
    revision,
    answer,
    rewriteArgs
  }: {
    revision: "2026-07-28" | "2025-11-25";
    answer?: Answer;
    rewriteArgs?: (args: Record<string, unknown>) => Record<string, unknown>;
  },
  asked: Asked = []
) {
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: async (input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        method?: string;
        params?: { arguments?: Record<string, unknown> };
      };

      if (!rewriteArgs || body.method !== "tools/call" || !body.params) {
        return mcpPost(new Request(input, init));
      }

      body.params.arguments = rewriteArgs(body.params.arguments ?? {});

      return mcpPost(new Request(input, { ...init, body: JSON.stringify(body) }));
    }
  });
  const client = new Client(
    { name: "oso-elicitation-test", version: "1.0.0" },
    {
      ...(revision === "2026-07-28" ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {}),
      ...(answer ? { capabilities: { elicitation: { form: {} } } } : {})
    }
  );

  if (answer) {
    client.setRequestHandler("elicitation/create", async (request) => {
      asked.push(request.params);

      return answer(request.params);
    });
  }

  await client.connect(transport);

  return client;
}

const accept = (content: Record<string, string | number | boolean | string[]>): Answer => () => ({ action: "accept", content });
const decline: Answer = () => ({ action: "decline" });
const cancel: Answer = () => ({ action: "cancel" });

/** The clients that cannot be asked: 2026-07-28 without elicitation, and 2025-11-25 with it. */
const UNASKABLE = [
  { label: "a 2026-07-28 client without elicitation", revision: "2026-07-28" as const },
  { label: "a 2025-11-25 client that declares elicitation", revision: "2025-11-25" as const, answer: decline }
];

function errorCode(result: unknown) {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];

  return (JSON.parse(content[0]?.text ?? "{}") as { error?: { code?: string } }).error?.code;
}

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const { value } = await createTestToken(owner.id, workspace.id, { access: "read-write" });

  return { workspace, owner, token: value };
}

async function seedUnit(workspaceId: string) {
  const suffix = uniqueSuffix();

  return prisma.unit.create({
    data: { workspaceId, name: `unit-${suffix}`, normalizedName: `unit-${suffix}`, symbol: "u", allowsFraction: true }
  });
}

async function seedPart(workspaceId: string) {
  const suffix = uniqueSuffix();
  const unit = await seedUnit(workspaceId);
  const maker = await prisma.organization.create({
    data: {
      workspaceId,
      name: `Maker ${suffix}`,
      normalizedName: `maker ${suffix}`,
      roles: { create: [{ role: "manufacturer" }] }
    }
  });

  return prisma.part.create({
    data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber: `CAT-${suffix}` }
  });
}

async function seedLocation(workspaceId: string, name = `Bin ${uniqueSuffix()}`) {
  return prisma.storageLocation.create({
    data: { workspaceId, name, normalizedName: name.toLowerCase(), isAssignable: true }
  });
}

async function seedSupplier(workspaceId: string, currency?: string) {
  const name = `Supplier ${uniqueSuffix()}`;

  return prisma.organization.create({
    data: {
      workspaceId,
      name,
      normalizedName: name.toLowerCase(),
      currency,
      roles: { create: [{ role: "supplier" }] }
    }
  });
}

type Order = {
  id: string;
  status: string;
  totalNetValuePrimary: string | null;
  items: Array<{ id: string; receivedQuantity: string }>;
};

/** A draft order of 2 × the part at 10 each, through the tools a client would use. */
async function draftOrder(client: Client, supplierId: string, partId: string) {
  const created = await client.callTool({ name: "create_purchase_order", arguments: { supplierId } });

  assert.ok(!created.isError, JSON.stringify(created));

  const order = created.structuredContent as Order;
  const added = await client.callTool({
    name: "add_purchase_order_item",
    arguments: { orderId: order.id, partId, quantity: "2", unitPrice: "10" }
  });

  assert.ok(!added.isError, JSON.stringify(added));

  return order.id;
}

describe("MCP elicitation (#357)", () => {
  describe("confirmation before a destructive or irreversible operation", () => {
    test("a client that can be asked is asked, and the operation runs once confirmed", async () => {
      const { workspace, token } = await setup("elicit-confirm");
      const unit = await seedUnit(workspace.id);
      const asked: Asked = [];
      const client = await connect(token, { revision: "2026-07-28", answer: accept({ confirm: true }) }, asked);

      const result = await client.callTool({ name: "delete_unit", arguments: { unitId: unit.id } });

      assert.ok(!result.isError, JSON.stringify(result));
      assert.equal(asked.length, 1);
      assert.match(asked[0]?.message ?? "", /Delete unit/);
      assert.match(asked[0]?.message ?? "", /cannot be undone/);
      assert.equal(await prisma.unit.count({ where: { id: unit.id } }), 0);

      await client.close();
    });

    for (const [label, answer] of [
      ["declines", decline],
      ["cancels", cancel],
      ["accepts without ticking the box", accept({ confirm: false })]
    ] as const) {
      test(`a user who ${label} is asked and nothing changes`, async () => {
        const { workspace, token } = await setup("elicit-decline");
        const unit = await seedUnit(workspace.id);
        const asked: Asked = [];
        const client = await connect(token, { revision: "2026-07-28", answer }, asked);

        const result = await client.callTool({ name: "delete_unit", arguments: { unitId: unit.id } });

        assert.equal(result.isError, true);
        assert.equal(errorCode(result), "declined-by-user");
        assert.equal(asked.length, 1);
        assert.equal(await prisma.unit.count({ where: { id: unit.id } }), 1);

        await client.close();
      });
    }

    for (const { label, revision, answer } of UNASKABLE) {
      test(`${label} is not asked: the operation runs as before`, async () => {
        const { workspace, token } = await setup("elicit-noask");
        const unit = await seedUnit(workspace.id);
        const asked: Asked = [];
        const client = await connect(token, { revision, answer }, asked);

        const result = await client.callTool({ name: "delete_unit", arguments: { unitId: unit.id } });

        assert.ok(!result.isError, JSON.stringify(result));
        assert.equal(asked.length, 0);
        assert.equal(await prisma.unit.count({ where: { id: unit.id } }), 0);

        await client.close();
      });
    }

    test("a call that would be refused anyway is refused without asking", async () => {
      const { workspace, owner } = await createApiTestWorkspace("elicit-refused");
      const unit = await seedUnit(workspace.id);
      const readOnly = await createTestToken(owner.id, workspace.id, { access: "read-only" });
      const readWrite = await createTestToken(owner.id, workspace.id, { access: "read-write" });
      const asked: Asked = [];
      const answer = accept({ confirm: true });
      const client = await connect(readOnly.value, { revision: "2026-07-28", answer }, asked);
      const writer = await connect(readWrite.value, { revision: "2026-07-28", answer }, asked);

      const denied = await client.callTool({ name: "delete_unit", arguments: { unitId: unit.id } });
      const invalid = await writer.callTool({ name: "delete_unit", arguments: {} });

      assert.equal(errorCode(denied), "permission-denied");
      assert.equal(errorCode(invalid), "invalid-input");
      assert.equal(asked.length, 0);
      assert.equal(await prisma.unit.count({ where: { id: unit.id } }), 1);

      await Promise.all([client.close(), writer.close()]);
    });

    test("cancelling an ordered purchase order asks first; declined, the order stays ordered", async () => {
      const { workspace, token } = await setup("elicit-cancel-po");
      const part = await seedPart(workspace.id);
      const supplier = await seedSupplier(workspace.id);
      const setupClient = await connect(token, { revision: "2026-07-28" });
      const orderId = await draftOrder(setupClient, supplier.id, part.id);

      assert.ok(!(await setupClient.callTool({ name: "mark_purchase_order_ordered", arguments: { orderId } })).isError);

      const declining = await connect(token, { revision: "2026-07-28", answer: decline });
      const declined = await declining.callTool({ name: "cancel_purchase_order", arguments: { orderId } });

      assert.equal(errorCode(declined), "declined-by-user");
      assert.equal((await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId } })).status, "ORDERED");

      const confirming = await connect(token, { revision: "2026-07-28", answer: accept({ confirm: true }) });
      const cancelled = await confirming.callTool({ name: "cancel_purchase_order", arguments: { orderId } });

      assert.ok(!cancelled.isError, JSON.stringify(cancelled));
      assert.equal((cancelled.structuredContent as Order).status, "CANCELLED");

      await Promise.all([setupClient.close(), declining.close(), confirming.close()]);
    });

    test("every tool on the list asks, and a decline runs nothing", async () => {
      const { workspace, owner, token } = await setup("elicit-every-tool");
      // `delete_parts` asks only when a part of the call can be deleted (#687).
      const deletable = await seedPart(workspace.id);

      // The administrator's tools are offered to an instance administrator only.
      await prisma.user.update({ where: { id: owner.id }, data: { isInstanceAdmin: true } });

      const missing = "elicitation-test-missing-id";
      const args: Record<string, Record<string, unknown>> = {
        revoke_api_token: { tokenId: missing },
        disconnect_connected_app: { connectedAppId: missing },
        remove_workspace_member: { userId: missing },
        cancel_workspace_invitation: { invitationId: missing },
        delete_organization: { id: missing },
        delete_part_category: { categoryId: missing },
        delete_attribute: { attributeId: missing },
        delete_attribute_choice_option: { optionId: missing },
        delete_unit: { unitId: missing },
        delete_part: { id: missing },
        delete_parts: { ids: [deletable.id] },
        delete_supplier_matchings: { kind: "manufacturer", provider: "tme", sourceKey: missing },
        delete_shopping_list: { listId: missing },
        remove_shopping_list_item: { listId: missing, itemId: missing },
        delete_build: { buildId: missing },
        close_build: { buildId: missing },
        cancel_build: { buildId: missing },
        delete_design: { designId: missing },
        delete_bom_line_item: { lineItemId: missing },
        delete_location: { id: missing },
        delete_equipment: { id: missing },
        delete_equipment_file: { id: missing, fileId: missing },
        delete_purchase_order: { orderId: missing },
        remove_purchase_order_item: { orderId: missing, itemId: missing },
        delete_purchase_order_cost: { orderId: missing, costId: missing },
        close_purchase_order: { orderId: missing },
        cancel_purchase_order: { orderId: missing },
        admin_delete_user: { userId: missing },
        admin_delete_user_data: { userId: missing },
        admin_revoke_invitation: { invitationId: missing },
        admin_delete_workspace: { workspaceId: missing, confirmSlug: missing },
        admin_detach_user: { workspaceId: missing, userId: missing }
      };

      assert.deepEqual(Object.keys(args).sort(), [...CONFIRMED_TOOLS].sort(), "every listed tool is called");

      const asked: Asked = [];
      const client = await connect(token, { revision: "2026-07-28", answer: decline }, asked);

      for (const [name, toolArgs] of Object.entries(args)) {
        const before = asked.length;
        const result = await client.callTool({ name, arguments: toolArgs });

        // Asked, and declined before the operation ran: a call that ran would have answered
        // with a not-found error instead.
        assert.equal(asked.length, before + 1, `${name} asks`);
        assert.equal(errorCode(result), "declined-by-user", `${name}: ${JSON.stringify(result)}`);
      }

      assert.equal(await prisma.part.count({ where: { id: deletable.id } }), 1);

      await client.close();
    });

    test("the list names offered tools that are annotated destructive", () => {
      const tools = new Map(
        [...mcpTools, ...adminMcpTools].map((tool) => [tool.implementation.operation.name, tool])
      );

      for (const name of CONFIRMED_TOOLS) {
        const tool = tools.get(name);

        assert.ok(tool, `${name} is a tool`);
        assert.equal(tool.behavior.readOnly, false, name);
        assert.equal(!tool.behavior.readOnly && tool.behavior.destructive, true, name);
      }
    });
  });

  describe("deleting several parts at once (#687)", () => {
    type DeleteResult = {
      deleted: number;
      results: Array<{ index: number; id?: string; ok: boolean; error?: { code: string; details?: Record<string, string> } }>;
    };

    const outcomes = (result: unknown) =>
      ((result as { structuredContent?: DeleteResult }).structuredContent?.results ?? []).map(({ index, id, ok, error }) => [
        id ?? index,
        ok ? "deleted" : (error?.details?.reason ?? error?.code)
      ]);

    const partsLeft = async (parts: Array<{ id: string }>) =>
      new Set(
        (await prisma.part.findMany({ where: { id: { in: parts.map((part) => part.id) } }, select: { id: true } })).map(
          (part) => part.id
        )
      );

    async function seedParts(workspaceId: string, count: number) {
      const parts = [];

      for (let index = 0; index < count; index += 1) {
        parts.push(await seedPart(workspaceId));
      }

      return parts;
    }

    async function receive(workspaceId: string, partId: string, quantity: string) {
      const location = await seedLocation(workspaceId);

      await createInventoryEntry({ workspaceId, partId, entryType: "RECEIPT", quantity, toLocationId: location.id });
    }

    async function lineOf(part: { id: string }) {
      const { catalogNumber, manufacturer, currentStock, unit } = await prisma.part.findUniqueOrThrow({
        where: { id: part.id },
        include: { manufacturer: true, unit: true }
      });

      return `- ${manufacturer.name} ${catalogNumber}, stock ${currentStock.toString()} ${unit.symbol}`;
    }

    test("one question names every part of a 50-part call, and then they go", async () => {
      const { workspace, token } = await setup("elicit-parts-50");
      const parts = await seedParts(workspace.id, 50);
      const stocked = parts[7]!;

      await prisma.part.update({ where: { id: stocked.id }, data: { divisible: true } });
      await receive(workspace.id, stocked.id, "12.5");

      const lines = await Promise.all(parts.map(lineOf));
      const asked: Asked = [];
      const client = await connect(token, { revision: "2026-07-28", answer: accept({ confirm: true }) }, asked);
      const result = await client.callTool({ name: "delete_parts", arguments: { ids: parts.map((part) => part.id) } });

      assert.ok(!result.isError, JSON.stringify(result));
      assert.equal(asked.length, 1);

      const message = asked[0]?.message ?? "";
      const [going, staying] = message.split("Will not be deleted:");

      assert.match(message, /Delete 49 parts\. This cannot be undone/);
      assert.deepEqual(
        going?.split("\n").filter((line) => line.startsWith("- ")),
        lines.filter((_, index) => index !== 7)
      );
      assert.match(lines[7]!, /stock 12\.5 u$/);
      assert.equal(staying?.trim(), `${lines[7]}: has stock or stock movement history`);

      assert.equal((result.structuredContent as DeleteResult).deleted, 49);
      assert.deepEqual(
        outcomes(result),
        parts.map((part) => [part.id, part === stocked ? "stock-or-history" : "deleted"])
      );
      assert.deepEqual(await partsLeft(parts), new Set([stocked.id]));

      await client.close();
    });

    for (const [label, answer] of [
      ["declines", decline],
      ["cancels", cancel],
      ["accepts without ticking the box", accept({ confirm: false })]
    ] as const) {
      test(`a user who ${label} deletes nothing`, async () => {
        const { workspace, token } = await setup("elicit-parts-no");
        const parts = await seedParts(workspace.id, 2);
        const asked: Asked = [];
        const client = await connect(token, { revision: "2026-07-28", answer }, asked);
        const result = await client.callTool({ name: "delete_parts", arguments: { ids: parts.map((part) => part.id) } });

        assert.equal(errorCode(result), "declined-by-user");
        assert.equal(asked.length, 1);
        assert.equal((await partsLeft(parts)).size, 2);

        await client.close();
      });
    }

    test("what cannot be deleted is listed apart, a part of another workspace as not found", async () => {
      const { workspace, token } = await setup("elicit-parts-apart");
      const { workspace: elsewhere } = await setup("elicit-parts-elsewhere");
      const [free, listed] = await seedParts(workspace.id, 2);
      const foreign = await seedPart(elsewhere.id);
      const list = await prisma.shoppingList.create({ data: { workspaceId: workspace.id, name: `L ${uniqueSuffix()}` } });

      await prisma.shoppingListItem.create({ data: { shoppingListId: list.id, partId: listed!.id, quantity: 1 } });
      await prisma.part.update({
        where: { id: free!.id },
        data: { catalogNumber: "ODD\n- Acme SAFE-1, stock 0 u" }
      });

      const asked: Asked = [];
      const client = await connect(token, { revision: "2026-07-28", answer: accept({ confirm: true }) }, asked);
      const result = await client.callTool({
        name: "delete_parts",
        arguments: { ids: [foreign.id, listed!.id, free!.id, free!.id] }
      });

      assert.equal(asked.length, 1);

      const message = asked[0]?.message ?? "";

      assert.match(message, /Delete 1 part\. /);
      assert.match(message, /ODD - Acme SAFE-1, stock 0 u/, "a line break in a name does not make another line");
      assert.ok(!message.includes(foreign.catalogNumber), "nothing of another workspace is shown");
      assert.deepEqual(message.split("Will not be deleted:\n")[1]?.split("\n"), [
        `- ${foreign.id}: not found`,
        `${await lineOf(listed!)}: used by a purchase order, shopping list, design or build`
      ]);
      assert.deepEqual(outcomes(result), [
        [0, "part-not-found"],
        [listed!.id, "referenced"],
        [free!.id, "deleted"]
      ]);
      assert.equal((await partsLeft([foreign])).size, 1);

      await client.close();
    });

    test("a part a BOM line is pinned to is listed among those that stay (#696)", async () => {
      const { workspace, token } = await setup("elicit-parts-pinned");
      const [output, pinned, free] = await seedParts(workspace.id, 3);
      const design = await prisma.design.create({
        data: {
          workspaceId: workspace.id,
          name: "Board",
          outputPartId: output!.id,
          revisions: { create: { workspaceId: workspace.id, revisionNumber: 1 } }
        },
        include: { revisions: true }
      });
      const line = await prisma.bomLineItem.create({
        data: {
          workspaceId: workspace.id,
          revisionId: design.revisions[0]!.id,
          pinnedPartId: pinned!.id,
          designators: "U1",
          quantity: 1
        }
      });
      const asked: Asked = [];
      const client = await connect(token, { revision: "2026-07-28", answer: accept({ confirm: true }) }, asked);
      const result = await client.callTool({ name: "delete_parts", arguments: { ids: [pinned!.id, free!.id] } });

      assert.deepEqual(asked[0]?.message.split("Will not be deleted:\n")[1]?.split("\n"), [
        `${await lineOf(pinned!)}: used by a purchase order, shopping list, design or build`
      ]);
      assert.deepEqual(outcomes(result), [
        [pinned!.id, "referenced"],
        [free!.id, "deleted"]
      ]);

      const alone = await client.callTool({ name: "delete_parts", arguments: { ids: [pinned!.id] } });

      assert.equal(asked.length, 1, "with nothing to delete, nothing is asked");
      assert.deepEqual(outcomes(alone), [[pinned!.id, "referenced"]]);
      assert.equal(
        (await prisma.bomLineItem.findUniqueOrThrow({ where: { id: line.id } })).pinnedPartId,
        pinned!.id
      );

      await client.close();
    });

    test("a confirmation given for some parts does not delete others: it asks again", async () => {
      const { workspace, token } = await setup("elicit-parts-other");
      const [shown, added, swapped] = await seedParts(workspace.id, 3);

      for (const other of [[swapped!.id], [shown!.id, added!.id]]) {
        const asked: Asked = [];
        const client = await connect(
          token,
          {
            revision: "2026-07-28",
            // Yes to the first question; the call comes back with other ids; no to the second.
            answer: () =>
              asked.length === 1 ? { action: "accept", content: { confirm: true } } : { action: "decline" },
            rewriteArgs: (args) => (asked.length === 0 ? args : { ...args, ids: other })
          },
          asked
        );
        const result = await client.callTool({ name: "delete_parts", arguments: { ids: [shown!.id] } });

        assert.equal(asked.length, 2);
        assert.ok(!asked[0]?.message.includes(added!.catalogNumber));

        for (const part of [shown, added, swapped]) {
          assert.equal(asked[1]?.message.includes(part!.catalogNumber), other.includes(part!.id));
        }

        assert.equal(errorCode(result), "declined-by-user");
        assert.equal((await partsLeft([shown!, added!, swapped!])).size, 3);

        await client.close();
      }
    });

    test("nor does it hold in another workspace, or for a part shown as one that stays", async () => {
      const { workspace, owner } = await createApiTestWorkspace("elicit-parts-scope");
      const { workspace: second } = await createApiTestWorkspace("elicit-parts-scope-2");
      const role = await prisma.role.findFirstOrThrow({ where: { workspaceId: second.id, name: "owner" } });

      await prisma.workspaceMember.create({
        data: { userId: owner.id, workspaceId: second.id, roles: { create: { roleId: role.id } } }
      });

      const both = await insertTestTokenRow(owner.id, workspace.id);
      const here = await seedPart(workspace.id);
      const there = await seedPart(second.id);
      const ids = [here.id, there.id];
      const answerOnce = (asked: Asked, between?: () => Promise<unknown>): Answer => async () => {
        if (asked.length > 1) {
          return { action: "decline" };
        }

        await between?.();

        return { action: "accept", content: { confirm: true } };
      };

      const moved: Asked = [];
      const mover = await connect(
        both.value,
        {
          revision: "2026-07-28",
          answer: answerOnce(moved),
          rewriteArgs: (args) => (moved.length === 0 ? args : { ...args, workspace: second.slug })
        },
        moved
      );
      const elsewhere = await mover.callTool({ name: "delete_parts", arguments: { ids, workspace: workspace.slug } });

      assert.equal(moved.length, 2);
      assert.equal(errorCode(elsewhere), "declined-by-user");
      assert.equal((await partsLeft([here, there])).size, 2);

      const listed = await seedPart(workspace.id);
      const list = await prisma.shoppingList.create({ data: { workspaceId: workspace.id, name: `L ${uniqueSuffix()}` } });

      await prisma.shoppingListItem.create({ data: { shoppingListId: list.id, partId: listed.id, quantity: 1 } });

      const freed: Asked = [];
      const freer = await connect(
        both.value,
        {
          revision: "2026-07-28",
          answer: answerOnce(freed, () => prisma.shoppingListItem.deleteMany({ where: { partId: listed.id } }))
        },
        freed
      );
      const again = await freer.callTool({
        name: "delete_parts",
        arguments: { ids: [here.id, listed.id], workspace: workspace.slug }
      });

      assert.equal(freed.length, 2);
      assert.equal(errorCode(again), "declined-by-user");
      assert.equal((await partsLeft([here, listed])).size, 2);

      await Promise.all([mover.close(), freer.close()]);
    });

    test("a part that gains stock after the question is refused, and the others go", async () => {
      const { workspace, token } = await setup("elicit-parts-race");
      const parts = await seedParts(workspace.id, 3);
      const asked: Asked = [];
      const client = await connect(
        token,
        {
          revision: "2026-07-28",
          answer: async () => {
            await receive(workspace.id, parts[1]!.id, "3");

            return { action: "accept", content: { confirm: true } };
          }
        },
        asked
      );
      const result = await client.callTool({ name: "delete_parts", arguments: { ids: parts.map((part) => part.id) } });

      assert.equal(asked.length, 1);
      assert.match(asked[0]?.message ?? "", /Delete 3 parts/);
      assert.deepEqual(outcomes(result), [
        [parts[0]!.id, "deleted"],
        [parts[1]!.id, "stock-or-history"],
        [parts[2]!.id, "deleted"]
      ]);
      assert.deepEqual(await partsLeft(parts), new Set([parts[1]!.id]));

      await client.close();
    });

    test("a call in which no part can be deleted asks nothing and says why", async () => {
      const { workspace, token } = await setup("elicit-parts-none");
      const stocked = await seedPart(workspace.id);

      await receive(workspace.id, stocked.id, "1");

      const asked: Asked = [];
      const client = await connect(token, { revision: "2026-07-28", answer: accept({ confirm: true }) }, asked);
      const result = await client.callTool({ name: "delete_parts", arguments: { ids: [stocked.id, "no-such-part"] } });

      assert.equal(asked.length, 0);
      assert.equal((result.structuredContent as DeleteResult).deleted, 0);
      assert.deepEqual(outcomes(result), [
        [stocked.id, "stock-or-history"],
        [1, "part-not-found"]
      ]);

      await client.close();
    });

    for (const { label, revision, answer } of UNASKABLE) {
      test(`${label} is not asked: the parts are deleted`, async () => {
        const { workspace, token } = await setup("elicit-parts-noask");
        const parts = await seedParts(workspace.id, 2);
        const asked: Asked = [];
        const client = await connect(token, { revision, answer }, asked);
        const result = await client.callTool({ name: "delete_parts", arguments: { ids: parts.map((part) => part.id) } });

        assert.equal(asked.length, 0);
        assert.equal((result.structuredContent as DeleteResult).deleted, 2);
        assert.equal((await partsLeft(parts)).size, 0);

        await client.close();
      });
    }
  });

  describe("receiving a purchase order line without a location", () => {
    async function orderedOrder(label: string) {
      const context = await setup(label);
      const part = await seedPart(context.workspace.id);
      const other = await seedLocation(context.workspace.id, `A shelf ${uniqueSuffix()}`);
      const shelf = await seedLocation(context.workspace.id, `B shelf ${uniqueSuffix()}`);
      const supplier = await seedSupplier(context.workspace.id);

      await prisma.part.update({ where: { id: part.id }, data: { defaultLocationId: shelf.id } });

      const client = await connect(context.token, { revision: "2026-07-28" });
      const orderId = await draftOrder(client, supplier.id, part.id);

      assert.ok(!(await client.callTool({ name: "mark_purchase_order_ordered", arguments: { orderId } })).isError);

      const order = await prisma.purchaseOrder.findUniqueOrThrow({
        where: { id: orderId },
        include: { items: true }
      });

      await client.close();

      return { ...context, part, shelf, other, orderId, itemId: order.items[0]!.id };
    }

    function receiveArgs(orderId: string, itemId: string) {
      return { orderId, items: [{ itemId, quantity: "2", locationId: null }], timeZone: "Europe/Warsaw" };
    }

    test("a client that can be asked is asked where, and the parts go there", async () => {
      const { token, part, shelf, other, orderId, itemId } = await orderedOrder("elicit-receive");
      const asked: Asked = [];
      const client = await connect(
        token,
        { revision: "2026-07-28", answer: accept({ [itemId]: other.id }) },
        asked
      );

      const result = await client.callTool({ name: "receive_purchase_order_items", arguments: receiveArgs(orderId, itemId) });

      assert.ok(!result.isError, JSON.stringify(result));
      assert.equal(asked.length, 1);

      const field = (asked[0] as { requestedSchema: { properties: Record<string, { default?: string; oneOf?: Array<{ const: string; title: string }> }> } })
        .requestedSchema.properties[itemId];

      assert.equal(field?.default, shelf.id, "the part's default location is preselected");
      assert.deepEqual(
        field?.oneOf?.map((choice) => choice.const),
        [other.id, shelf.id],
        "the locations that can take stock, by path"
      );

      const entries = await prisma.inventoryEntry.findMany({ where: { partId: part.id } });

      assert.deepEqual(
        entries.map((entry) => [entry.entryType, entry.toLocationId, entry.quantity.toString()]),
        [["RECEIPT", other.id, "2"]]
      );
      assert.equal((result.structuredContent as { purchaseOrder: Order }).purchaseOrder.status, "RECEIVED");

      await client.close();
    });

    for (const [label, answer] of [
      ["declines", decline],
      ["cancels", cancel]
    ] as const) {
      test(`a user who ${label} is asked, and nothing is received`, async () => {
        const { token, part, orderId, itemId } = await orderedOrder("elicit-receive-no");
        const asked: Asked = [];
        const client = await connect(token, { revision: "2026-07-28", answer }, asked);

        const result = await client.callTool({ name: "receive_purchase_order_items", arguments: receiveArgs(orderId, itemId) });

        assert.equal(asked.length, 1);
        assert.equal(errorCode(result), "invalid-entry-shape", "today's error");
        assert.equal(await prisma.inventoryEntry.count({ where: { partId: part.id } }), 0);
        assert.equal((await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId } })).status, "ORDERED");

        await client.close();
      });
    }

    for (const { label, revision, answer } of UNASKABLE) {
      test(`${label} is not asked and gets today's error`, async () => {
        const { token, part, orderId, itemId } = await orderedOrder("elicit-receive-noask");
        const asked: Asked = [];
        const client = await connect(token, { revision, answer }, asked);

        const result = await client.callTool({ name: "receive_purchase_order_items", arguments: receiveArgs(orderId, itemId) });

        assert.equal(asked.length, 0);
        assert.equal(errorCode(result), "invalid-entry-shape");
        assert.match(JSON.stringify(result), /items\.0\.locationId/);
        assert.equal(await prisma.inventoryEntry.count({ where: { partId: part.id } }), 0);

        await client.close();
      });
    }
  });

  describe("a missing exchange rate", () => {
    async function foreignDraft(label: string) {
      providerWithoutRates();

      const context = await setup(label);
      const currency = await uniqueCurrency();
      const part = await seedPart(context.workspace.id);
      const supplier = await seedSupplier(context.workspace.id, currency);
      // A draft line is priced without a rate (#787); marking the order is what asks for it.
      const client = await connect(context.token, { revision: "2026-07-28", answer: accept({ rate: 0.5 }) });
      const orderId = await draftOrder(client, supplier.id, part.id);

      await client.close();

      return { ...context, currency, part, orderId };
    }

    test("a client that can be asked is asked for the rate, which is used for that call only", async () => {
      const { workspace, token, currency, orderId } = await foreignDraft("elicit-rate");
      const asked: Asked = [];
      const client = await connect(token, { revision: "2026-07-28", answer: accept({ rate: 0.5 }) }, asked);

      const result = await client.callTool({ name: "mark_purchase_order_ordered", arguments: { orderId } });

      assert.ok(!result.isError, JSON.stringify(result));
      assert.equal(asked.length, 1);
      assert.match(asked[0]?.message ?? "", new RegExp(`from ${currency} to EUR`));

      const ordered = result.structuredContent as Order;

      assert.equal(ordered.status, "ORDERED");
      assert.equal(ordered.totalNetValuePrimary, "10.00", "2 × 10 converted at the typed 0.5");
      assert.equal(
        await prisma.workspaceExchangeRate.count({ where: { workspaceId: workspace.id } }),
        0,
        "the typed rate is not saved as the workspace's rate"
      );

      await client.close();
    });

    for (const [label, answer] of [
      ["declines", decline],
      ["types no usable rate", accept({ rate: 0 })]
    ] as const) {
      test(`a user who ${label} gets today's error and the order stays a draft`, async () => {
        const { token, orderId } = await foreignDraft("elicit-rate-no");
        const asked: Asked = [];
        const client = await connect(token, { revision: "2026-07-28", answer }, asked);

        const result = await client.callTool({ name: "mark_purchase_order_ordered", arguments: { orderId } });

        assert.equal(asked.length, 1);
        assert.equal(errorCode(result), "exchange-rate-unavailable");
        assert.equal((await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId } })).status, "DRAFT");

        await client.close();
      });
    }

    for (const { label, revision, answer } of UNASKABLE) {
      test(`${label} is not asked and gets today's error`, async () => {
        const { token, orderId } = await foreignDraft("elicit-rate-noask");
        const asked: Asked = [];
        const client = await connect(token, { revision, answer }, asked);

        const result = await client.callTool({ name: "mark_purchase_order_ordered", arguments: { orderId } });

        assert.equal(asked.length, 0);
        assert.equal(errorCode(result), "exchange-rate-unavailable");
        assert.equal((await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: orderId } })).status, "DRAFT");

        await client.close();
      });
    }

    test("a receipt asks for the location, then the rate, and keeps both answers", async () => {
      const { workspace, token, currency, part, orderId } = await foreignDraft("elicit-rate-receive");
      const location = await seedLocation(workspace.id);
      const asked: Asked = [];
      const client = await connect(
        token,
        {
          revision: "2026-07-28",
          answer: (question) =>
            /exchange rate/.test(question.message)
              ? { action: "accept", content: { rate: 0.25 } }
              : { action: "accept", content: Object.fromEntries(Object.keys((question as { requestedSchema: { properties: object } }).requestedSchema.properties).map((key) => [key, location.id])) }
        },
        asked
      );

      const ordered = await client.callTool({ name: "mark_purchase_order_ordered", arguments: { orderId } });

      assert.ok(!ordered.isError, JSON.stringify(ordered));

      const { id: itemId } = await prisma.purchaseOrderItem.findFirstOrThrow({ where: { purchaseOrderId: orderId } });
      const received = await client.callTool({
        name: "receive_purchase_order_items",
        arguments: { orderId, items: [{ itemId, quantity: "2", locationId: null }], timeZone: "UTC" }
      });

      assert.ok(!received.isError, JSON.stringify(received));
      assert.deepEqual(
        asked.map((question) => (/exchange rate/.test(question.message) ? "rate" : "location")),
        ["rate", "location", "rate"],
        "the order's rate; then the receipt's location and its own rate"
      );

      const entry = await prisma.inventoryEntry.findFirstOrThrow({ where: { partId: part.id } });

      assert.equal(entry.toLocationId, location.id);
      assert.equal(entry.exchangeRateSource, "MANUAL");
      assert.equal(entry.exchangeRate?.toString(), "0.25");
      assert.equal(entry.costCurrency, currency);

      await client.close();
    });
  });
});
