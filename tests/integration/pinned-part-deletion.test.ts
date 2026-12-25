// Before any module that loads Next.js: the web app's delete is a server action.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { bearer, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture } from "./partScreenFixture";

/**
 * A part that a BOM line is pinned to is not deleted (#696): the design would no longer say which part
 * it needs, and the line would match others. The question `delete_parts` asks first is tested in
 * `mcp-elicitation.test.ts`.
 */

type Fixture = Awaited<ReturnType<typeof createPartScreenFixture>>;

/** Calls a tool as a client that cannot be asked; answers its result, or the error it gave. */
async function callTool(token: string, name: string, args: Record<string, unknown>) {
  const client = new Client({ name: "oso-pinned-part-test", version: "1.0.0" });

  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    })
  );

  const result = await client.callTool({ name, arguments: args });

  await client.close();

  return JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as {
    error?: { code: string; details?: Record<string, string> };
    results?: Array<{ ok: boolean; error?: { code: string; details?: Record<string, string> } }>;
  };
}

/** The ways to delete one part: what each answered, null when the part was deleted. */
const WAYS: Record<string, (fixture: Fixture, id: string) => Promise<{ code: string; details?: Record<string, string> } | null>> = {
  "the web app": async (fixture, id) => {
    const result = await fixture.screenDelete({ id });

    return result.ok ? null : { code: result.error };
  },
  delete_part: async (fixture, id) => (await callTool(fixture.token, "delete_part", { id })).error ?? null,
  delete_parts: async (fixture, id) => {
    const { results } = await callTool(fixture.token, "delete_parts", { ids: [id] });

    assert.equal(results?.length, 1);

    return results[0]!.error ?? null;
  }
};

/** A design with one revision, and parts to pin its lines to. */
async function createDesignFixture(label: string) {
  const fixture = await createPartScreenFixture(label);
  const workspaceId = fixture.workspace.id;
  const maker = await prisma.organization.create({
    data: { workspaceId, name: "Acme", normalizedName: "acme", roles: { create: [{ role: "manufacturer" }] } }
  });
  const createPart = () =>
    prisma.part.create({
      data: { workspaceId, unitId: fixture.unitId, manufacturerId: maker.id, catalogNumber: `CAT-${uniqueSuffix()}` }
    });
  const output = await createPart();
  const design = await prisma.design.create({
    data: {
      workspaceId,
      name: "Board",
      outputPartId: output.id,
      revisions: { create: { workspaceId, revisionNumber: 1 } }
    },
    include: { revisions: true }
  });
  const lineData = (pinnedPartId: string) => ({
    workspaceId,
    revisionId: design.revisions[0]!.id,
    pinnedPartId,
    designators: "U1",
    quantity: 1
  });

  return { fixture, createPart, lineData };
}

const partExists = async (id: string) => (await prisma.part.count({ where: { id } })) === 1;
const pinOf = async (id: string) => (await prisma.bomLineItem.findUniqueOrThrow({ where: { id } })).pinnedPartId;

describe("deleting a part a BOM line is pinned to (#696)", () => {
  for (const [way, remove] of Object.entries(WAYS)) {
    test(`${way} refuses it and keeps the pin, until the line is pinned to another part`, async () => {
      const { fixture, createPart, lineData } = await createDesignFixture("pinned-part");
      const [part, other] = [await createPart(), await createPart()];
      const line = await prisma.bomLineItem.create({ data: lineData(part.id) });
      const refused = await remove(fixture, part.id);

      assert.equal(refused?.code, "part-in-use");

      if (way !== "the web app") {
        assert.equal(refused.details?.reason, "referenced");
        assert.match(refused.details?.suggestion ?? "", /archive/i);
      }

      assert.ok(await partExists(part.id));
      assert.equal(await pinOf(line.id), part.id);

      await prisma.bomLineItem.update({ where: { id: line.id }, data: { pinnedPartId: other.id } });

      assert.equal(await remove(fixture, part.id), null);
      assert.equal(await partExists(part.id), false);
      assert.equal(await pinOf(line.id), other.id);
    });
  }

  test("a line pinned while the part is being deleted keeps its pin", async () => {
    const { fixture, createPart, lineData } = await createDesignFixture("pinned-race");
    const part = await createPart();
    let deletion: ReturnType<(typeof WAYS)[string]> | undefined;
    // The line is written but not committed when the deletion starts, so nobody else can see it yet.
    const line = await prisma.$transaction(async (tx) => {
      const created = await tx.bomLineItem.create({ data: lineData(part.id) });

      deletion = WAYS.delete_part!(fixture, part.id);
      await sleep(500);

      return created;
    });

    assert.equal((await deletion)?.code, "part-in-use");
    assert.ok(await partExists(part.id));
    assert.equal(await pinOf(line.id), part.id);
  });
});
