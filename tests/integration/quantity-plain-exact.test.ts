import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { prisma } from "../../src/server/db/prisma";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/**
 * Quantities are answered as plain decimals and calculated exactly (#495): a tiny quantity never
 * comes back in exponent notation, and a quantity with every digit the database stores is counted,
 * issued and transferred to the last digit.
 */

const TINY = "0.0000001";
const LONG = "1234567.123456789012345678901234567891";

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const token = (await createTestToken(owner.id, workspace.id, { access: "read-write" })).value;
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId: workspace.id, name: `g-${suffix}`, normalizedName: `g-${suffix}`, symbol: "g", allowsFraction: true }
  });
  const maker = await prisma.organization.create({
    data: {
      workspaceId: workspace.id,
      name: `Maker ${suffix}`,
      normalizedName: `maker ${suffix}`,
      roles: { create: [{ role: "manufacturer" }] }
    }
  });
  const parts = await Promise.all(
    ["A", "B", "C"].map((name) =>
      prisma.part.create({
        data: {
          workspaceId: workspace.id,
          unitId: unit.id,
          manufacturerId: maker.id,
          catalogNumber: `${name}-${suffix}`,
          divisible: true
        },
        select: { id: true }
      })
    )
  );
  const [shelf, bin] = await Promise.all(
    ["Shelf", "Bin"].map((name) =>
      prisma.storageLocation.create({
        data: {
          workspaceId: workspace.id,
          name: `${name} ${suffix}`,
          normalizedName: `${name.toLowerCase()} ${suffix}`,
          isAssignable: true
        }
      })
    )
  );

  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-integration-test", version: "1.0.0" });
  await client.connect(transport);

  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, `${name}: ${JSON.stringify(result)}`);
    return result.structuredContent as Record<string, unknown>;
  }

  return { client, call, partIds: parts.map((part) => part.id), shelfId: shelf.id, binId: bin.id };
}

/** Every string in an answer that looks like a number written with an exponent. */
function exponentStrings(value: unknown): string[] {
  const text = JSON.stringify(value);
  return [...text.matchAll(/"(-?\d+(?:\.\d+)?e[+-]?\d+)"/gi)].map((match) => match[1]);
}

describe("quantities are plain and exact (#495)", () => {
  test("a tiny quantity is answered as a plain decimal everywhere and read back", async () => {
    const scope = await setup("plain-tiny");
    const [part] = scope.partIds;

    const entry = await scope.call("create_inventory_entry", {
      partId: part,
      entryType: "RECEIPT",
      quantity: TINY,
      toLocationId: scope.shelfId
    });
    const answers = {
      entry,
      entries: await scope.call("list_inventory_entries", { partId: part }),
      balances: await scope.call("get_part_stock_balances", { partId: part }),
      locationStock: await scope.call("get_location_stock", { id: scope.shelfId }),
      part: await scope.call("get_part", { id: part }),
      stockTake: await scope.call("post_stock_take", {
        id: scope.shelfId,
        counts: [{ partId: part, countedQuantity: TINY }],
        previewOnly: true
      })
    };

    for (const [name, answer] of Object.entries(answers)) {
      assert.deepEqual(exponentStrings(answer), [], `${name} carries exponent notation`);
      assert.ok(JSON.stringify(answer).includes(`"${TINY}"`), `${name} does not answer ${TINY}`);
    }

    // The text the API answered is accepted back as a quantity.
    await scope.call("create_inventory_entry", {
      partId: part,
      entryType: "ISSUE",
      quantity: (entry as { quantity: string }).quantity,
      fromLocationId: scope.shelfId
    });
    const after = await scope.call("get_part_stock_balances", { partId: part });
    assert.deepEqual(exponentStrings(after), []);
    await scope.client.close();
  });

  test("a quantity with every stored digit is counted, issued and transferred exactly", async () => {
    const scope = await setup("plain-long");
    const [counted, issued, moved] = scope.partIds;
    for (const part of scope.partIds) {
      await scope.call("create_inventory_entry", {
        partId: part,
        entryType: "RECEIPT",
        quantity: LONG,
        toLocationId: scope.shelfId
      });
    }

    const take = await scope.call("post_stock_take", {
      id: scope.shelfId,
      counts: [{ partId: counted, countedQuantity: "0", recordedQuantity: LONG }]
    });
    assert.equal(take.posted, true);

    await scope.call("create_inventory_entry", {
      partId: issued,
      entryType: "ISSUE",
      quantity: LONG,
      fromLocationId: scope.shelfId
    });
    await scope.call("create_inventory_entry", {
      partId: moved,
      entryType: "TRANSFER",
      quantity: LONG,
      fromLocationId: scope.shelfId,
      toLocationId: scope.binId
    });

    const stock = await prisma.partLocationStock.findMany({
      where: { partId: { in: scope.partIds } },
      select: { partId: true, locationId: true, quantity: true }
    });
    const at = (partId: string, locationId: string) =>
      stock.find((row) => row.partId === partId && row.locationId === locationId)?.quantity.toFixed() ?? "0";
    assert.equal(at(counted, scope.shelfId), "0");
    assert.equal(at(issued, scope.shelfId), "0");
    assert.equal(at(moved, scope.shelfId), "0");
    assert.equal(at(moved, scope.binId), LONG);

    const parts = await prisma.part.findMany({
      where: { id: { in: scope.partIds } },
      select: { id: true, currentStock: true }
    });
    const onHand = new Map(parts.map((part) => [part.id, part.currentStock.toFixed()]));
    assert.equal(onHand.get(counted), "0");
    assert.equal(onHand.get(issued), "0");
    assert.equal(onHand.get(moved), LONG);
    await scope.client.close();
  });
});
