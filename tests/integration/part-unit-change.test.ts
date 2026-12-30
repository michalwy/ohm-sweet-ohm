// Before any module that loads Next.js: server actions need its request scope (isolation/requestScope.ts).
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { PATCH as updatePart } from "../../src/app/api/v1/parts/[id]/route";
import { uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture, partRequest, withId, withMcp } from "./partScreenFixture";

/**
 * Changing the unit of a part that has stock (#709, the owner's decision of 2026-12-25): allowed once
 * confirmed, and the number stays the same. On the parts screen, over REST and over MCP.
 */

type Refusal = { error: { code: string; details: Record<string, string> } };

async function setup(label: string) {
  const fixture = await createPartScreenFixture(label);
  const metre = await prisma.unit.findFirstOrThrow({ where: { workspaceId: fixture.workspace.id, symbol: "m" } });
  const piece = await prisma.unit.findUniqueOrThrow({ where: { id: fixture.unitId } });

  async function part(stock: number) {
    const created = await fixture.screenCreate(`UC-${uniqueSuffix()}`);
    assert.ok(created.ok);
    await prisma.part.update({ where: { id: created.part.id }, data: { currentStock: stock } });
    return created.part;
  }

  return { ...fixture, metre, piece, part };
}

async function stored(id: string) {
  const part = await prisma.part.findUniqueOrThrow({ where: { id } });
  return { unitId: part.unitId, stock: part.currentStock.toString(), description: part.description };
}

describe("changing the unit of a part with stock (#709)", () => {
  test("the part dialog is told what would happen, and saves once it is confirmed", async () => {
    const { screenUpdate, metre, piece, part } = await setup("unit-change-screen");
    const stocked = await part(100);

    const refused = await screenUpdate(stocked, { unitId: metre.id, description: "Wire", manufacturerName: "New maker" });
    assert.ok(!refused.ok);
    assert.equal(refused.error, "unit-change-not-confirmed");
    assert.deepEqual(refused.unitChange, { stock: "100", unit: piece.symbol, newUnit: "m", minimumStock: null, uses: [] });
    assert.deepEqual(await stored(stocked.id), { unitId: piece.id, stock: "100", description: null });
    assert.equal(
      await prisma.organization.count({ where: { workspaceId: piece.workspaceId, name: "New maker" } }),
      0,
      "nothing is saved, not even the manufacturer"
    );

    // Any other change needs no confirmation: the dialog always sends the unit.
    const other = await screenUpdate(stocked, { description: "Wire" });
    assert.ok(other.ok);

    const confirmed = await screenUpdate(stocked, { unitId: metre.id, description: "Wire", confirmUnitChange: "true" });
    assert.ok(confirmed.ok);
    assert.deepEqual(await stored(stocked.id), { unitId: metre.id, stock: "100", description: "Wire" });
  });

  test("a part without stock changes its unit without a question", async () => {
    const { screenUpdate, metre, part } = await setup("unit-change-empty");
    const empty = await part(0);

    assert.ok((await screenUpdate(empty, { unitId: metre.id })).ok);
    assert.equal((await stored(empty.id)).unitId, metre.id);
  });

  test("REST and MCP need confirmUnitChange", async () => {
    const { token, metre, piece, part } = await setup("unit-change-api");
    const stocked = await part(100);
    const patch = (body: unknown) =>
      updatePart(partRequest(`/parts/${stocked.id}`, token, "PATCH", body), withId(stocked.id));

    for (const body of [{ unitId: metre.id }, { unitId: metre.id, confirmUnitChange: false }]) {
      const refused = await patch(body);
      const { error } = (await refused.json()) as Refusal;
      assert.deepEqual([refused.status, error.code], [409, "unit-change-not-confirmed"]);
      assert.deepEqual([error.details.stock, error.details.unit, error.details.newUnit], ["100", piece.symbol, "m"]);
      assert.match(error.details.suggestion, /confirmUnitChange/);
    }

    assert.equal((await patch({ unitId: piece.id, description: "Same unit" })).status, 200);
    assert.equal((await patch({ unitId: metre.id, confirmUnitChange: true })).status, 200);
    assert.deepEqual(await stored(stocked.id), { unitId: metre.id, stock: "100", description: "Same unit" });

    await withMcp(token, async (call) => {
      const refused = await call("update_part", { id: stocked.id, unitId: piece.id });
      assert.equal(refused.error, "unit-change-not-confirmed");
      assert.equal((await stored(stocked.id)).unitId, metre.id);

      const confirmed = await call("update_part", { id: stocked.id, unitId: piece.id, confirmUnitChange: true });
      assert.equal(confirmed.error, undefined);
      assert.deepEqual(await stored(stocked.id), { unitId: piece.id, stock: "100", description: "Same unit" });
    });
  });
});
