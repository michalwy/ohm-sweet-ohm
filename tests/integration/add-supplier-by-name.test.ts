import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { prisma } from "./ownerPrisma";
import {
  addSupplierByName,
  ensureInternalOrganizationForWorkspace,
  findSupplierToAdd,
  getSupplierOrganizationsForWorkspace
} from "../../src/server/organizations/organizations";
import { createApiTestWorkspace } from "./apiFixtures";

/** A supplier field offers to add a typed name that is no supplier yet (#775). */

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  return { workspaceId: workspace.id, workspaceName: workspace.name, userId: owner.id };
}

async function createOrganization(workspaceId: string, name: string, role: string) {
  return prisma.organization.create({
    data: {
      workspaceId,
      name,
      normalizedName: name.toLowerCase(),
      defaultTaxRate: "8",
      roles: { create: [{ role }] }
    }
  });
}

describe("adding a supplier by its name (#775)", () => {
  test("an unknown name is offered and becomes a supplier that can be chosen", async () => {
    const { workspaceId, userId } = await setup("add-supplier");

    assert.deepEqual(await findSupplierToAdd({ userId, workspaceId, name: "  Corner   Shop " }), {
      name: "Corner Shop",
      organizationExists: false
    });

    const added = await addSupplierByName({ userId, workspaceId, name: "  Corner   Shop " });
    assert.ok(added.ok);
    assert.deepEqual(added.supplier, {
      id: added.supplier.id,
      name: "Corner Shop",
      currency: null,
      defaultPriceEntryMode: null,
      defaultTaxRate: null,
      defaultPlatform: null
    });

    const found = await getSupplierOrganizationsForWorkspace({ userId, workspaceId, searchQuery: "corner" });
    assert.deepEqual(found, [added.supplier]);
  });

  test("a supplier's name in another case or spacing is not offered, and adds nothing", async () => {
    const { workspaceId, userId } = await setup("add-supplier-same");
    const supplier = await createOrganization(workspaceId, "Corner Shop", "supplier");

    assert.equal(await findSupplierToAdd({ userId, workspaceId, name: "CORNER  shop" }), null);
    assert.equal(await findSupplierToAdd({ userId, workspaceId, name: "  " }), null);

    const added = await addSupplierByName({ userId, workspaceId, name: "CORNER  shop" });
    assert.ok(added.ok);
    assert.equal(added.supplier.id, supplier.id);
    assert.equal(added.supplier.name, "Corner Shop");
    assert.equal(await prisma.organization.count({ where: { workspaceId } }), 1);
  });

  test("a manufacturer of that name is offered as a supplier, and keeps its role and defaults", async () => {
    const { workspaceId, userId } = await setup("add-supplier-maker");
    const maker = await createOrganization(workspaceId, "Acme", "manufacturer");

    assert.deepEqual(await findSupplierToAdd({ userId, workspaceId, name: "acme" }), {
      name: "Acme",
      organizationExists: true
    });

    const added = await addSupplierByName({ userId, workspaceId, name: "acme" });
    assert.ok(added.ok);
    assert.equal(added.supplier.id, maker.id);
    assert.equal(added.supplier.defaultTaxRate, "8");

    const roles = await prisma.organizationRole.findMany({ where: { organizationId: maker.id } });
    assert.deepEqual(roles.map(({ role }) => role).sort(), ["manufacturer", "supplier"]);
  });

  test("without organizations:write there is no offer and nothing is added", async () => {
    const { workspaceId, userId } = await setup("add-supplier-denied");
    await prisma.rolePermission.deleteMany({
      where: { role: { workspaceId }, permissionKey: { in: ["organizations:write", "admin"] } }
    });

    await assert.rejects(findSupplierToAdd({ userId, workspaceId, name: "Corner Shop" }), /permission/);
    await assert.rejects(addSupplierByName({ userId, workspaceId, name: "Corner Shop" }), /permission/);
    assert.equal(await prisma.organization.count({ where: { workspaceId } }), 0);
  });

  test("the workspace's internal organization is never made a supplier", async () => {
    const { workspaceId, workspaceName, userId } = await setup("add-supplier-internal");
    await ensureInternalOrganizationForWorkspace({ workspaceId, workspaceName });
    const name = `__internal__${workspaceName}`;

    assert.equal(await findSupplierToAdd({ userId, workspaceId, name }), null);
    assert.deepEqual(await addSupplierByName({ userId, workspaceId, name }), { ok: false, error: "name_taken" });
  });
});
