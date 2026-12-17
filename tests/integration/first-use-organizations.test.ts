import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "../../src/server/db/prisma";
import { resolveMemberActor } from "../../src/server/access-control/actor";
import { executeOperation } from "../../src/server/api/execute";
import { createPartImplementation, updatePartImplementation } from "../../src/server/parts/partsApi";
import { savePricesFromLookup } from "../../src/server/parts/supplierPrices";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";

/**
 * A manufacturer or supplier created on first use is created once however many calls name it at
 * the same moment, and every one of those calls succeeds (#497).
 */

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const suffix = uniqueSuffix();
  const unit = await prisma.unit.create({
    data: { workspaceId: workspace.id, name: `pcs-${suffix}`, normalizedName: `pcs-${suffix}`, symbol: "pcs", allowsFraction: false }
  });
  const actor = await resolveMemberActor({ userId: owner.id, workspace: { id: workspace.id } });
  assert.ok(actor);
  return { workspaceId: workspace.id, unitId: unit.id, actor, suffix };
}

async function organizationsNamed(workspaceId: string, normalizedName: string) {
  return prisma.organization.findMany({
    where: { workspaceId, normalizedName },
    select: { id: true, roles: { select: { role: true } } }
  });
}

describe("organizations created on first use (#497)", () => {
  test("eight create_part calls at once with one new manufacturer all succeed and share it", async () => {
    const s = await setup("first-use-create");
    const name = `Newmaker ${s.suffix}`;
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        executeOperation(s.actor, createPartImplementation, {
          catalogNumber: `NEW-${index}-${s.suffix}`,
          manufacturerName: name,
          unitId: s.unitId
        })
      )
    );
    for (const result of results) {
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    const organizations = await organizationsNamed(s.workspaceId, name.toLowerCase());
    assert.equal(organizations.length, 1);
    assert.deepEqual(organizations[0].roles.map((row) => row.role), ["manufacturer"]);
    assert.equal(await prisma.part.count({ where: { workspaceId: s.workspaceId, manufacturerId: organizations[0].id } }), 8);
  });

  test("four update_part calls at once naming one new manufacturer all succeed and share it", async () => {
    const s = await setup("first-use-update");
    const old = await prisma.organization.create({
      data: {
        workspaceId: s.workspaceId,
        name: `Old ${s.suffix}`,
        normalizedName: `old ${s.suffix}`,
        roles: { create: [{ role: "manufacturer" }] }
      }
    });
    const parts = await Promise.all(
      Array.from({ length: 4 }, (_, index) =>
        prisma.part.create({
          data: { workspaceId: s.workspaceId, unitId: s.unitId, manufacturerId: old.id, catalogNumber: `UPD-${index}-${s.suffix}` },
          select: { id: true }
        })
      )
    );
    const name = `Renamed ${s.suffix}`;
    const results = await Promise.all(
      parts.map((part) => executeOperation(s.actor, updatePartImplementation, { id: part.id, manufacturerName: name }))
    );
    for (const result of results) {
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    const organizations = await organizationsNamed(s.workspaceId, name.toLowerCase());
    assert.equal(organizations.length, 1);
    assert.equal(await prisma.part.count({ where: { workspaceId: s.workspaceId, manufacturerId: organizations[0].id } }), 4);
  });

  test("prices from two lookups saved at the same moment for a new supplier are both saved", async () => {
    const s = await setup("first-use-supplier");
    const maker = await prisma.organization.create({
      data: {
        workspaceId: s.workspaceId,
        name: `Maker ${s.suffix}`,
        normalizedName: `maker ${s.suffix}`,
        roles: { create: [{ role: "manufacturer" }] }
      }
    });
    const parts = await Promise.all(
      ["A", "B"].map((name) =>
        prisma.part.create({
          data: { workspaceId: s.workspaceId, unitId: s.unitId, manufacturerId: maker.id, catalogNumber: `${name}-${s.suffix}` },
          select: { id: true, catalogNumber: true }
        })
      )
    );
    const saved = await Promise.all(
      parts.map((part) =>
        savePricesFromLookup({
          workspaceId: s.workspaceId,
          provider: "DIGIKEY",
          items: [
            {
              manufacturerName: maker.name,
              catalogNumber: part.catalogNumber,
              prices: { currency: "USD", supplierSku: null, breaks: [{ minQuantity: "1", unitPrice: "0.5" }] }
            }
          ]
        })
      )
    );
    assert.deepEqual(saved, parts.map((part) => [part.id]));
    assert.equal(await prisma.organization.count({ where: { workspaceId: s.workspaceId, normalizedName: "digikey" } }), 1);
    assert.equal(await prisma.partSupplierPrice.count({ where: { partId: { in: parts.map((part) => part.id) } } }), 2);
  });
});
