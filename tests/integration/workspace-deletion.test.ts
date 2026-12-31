import assert from "node:assert/strict";
import { describe, test, before, after } from "node:test";
import { randomBytes } from "node:crypto";

import { PgBoss } from "pg-boss";

import { prisma } from "./ownerPrisma";
import { archiveWorkspace } from "../../src/server/workspaces/archiveMutations";
import { enqueueWorkspaceDeletion } from "../../src/server/workspaces/deletionQueue";
import { executeWorkspaceDeletion } from "../../src/server/workspaces/deletionMutations";
import {
  OWNER_ROLE_NAME,
  defaultWorkspaceRoles
} from "../../src/server/access-control/permissions";
import { ensurePermissions } from "../../src/server/workspaces/createWorkspace";

const connectionString =
  process.env.DATABASE_URL ??
  "postgresql://oso:oso_e2e_password@localhost:5433/ohm_sweet_ohm_e2e?schema=public";

let boss: PgBoss;

before(async () => {
  boss = new PgBoss(connectionString);
  await boss.start();
  // Queue creation is idempotent; ensure it exists for all tests
  await boss.createQueue("workspace-deletion");
});

after(async () => {
  await boss.stop();
  await prisma.$disconnect();
});

function uniqueSuffix() {
  return randomBytes(4).toString("hex");
}

async function createArchivedWorkspace(suffix: string) {
  await ensurePermissions();

  const { workspaceId } = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: `deletion-test-${suffix}@ohmsweetohm.local`,
        emailVerified: true,
        name: "Deletion Test Owner"
      }
    });

    const workspace = await tx.workspace.create({
      data: {
        name: `Deletion Test Workspace ${suffix}`,
        slug: `deletion-test-${suffix}`
      }
    });

    for (const role of defaultWorkspaceRoles) {
      const created = await tx.role.create({
        data: {
          workspaceId: workspace.id,
          name: role.name,
          isSystem: true,
          permissions: {
            create: role.permissions.map((permissionKey) => ({ permissionKey }))
          }
        }
      });

      if (role.name === OWNER_ROLE_NAME) {
        const member = await tx.workspaceMember.create({
          data: { userId: user.id, workspaceId: workspace.id },
          select: { id: true }
        });
        await tx.workspaceMemberRole.create({
          data: { workspaceMemberId: member.id, roleId: created.id }
        });
      }
    }

    return { workspaceId: workspace.id };
  });

  await archiveWorkspace(workspaceId);
  return workspaceId;
}

describe("enqueueWorkspaceDeletion", () => {
  test("sets deletionScheduledAt and returns without error", async () => {
    const workspaceId = await createArchivedWorkspace(uniqueSuffix());

    const before = await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { deletionScheduledAt: true }
    });
    assert.equal(before.deletionScheduledAt, null);

    await enqueueWorkspaceDeletion(workspaceId, "manual", boss);

    const after = await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { deletionScheduledAt: true }
    });
    assert.ok(after.deletionScheduledAt instanceof Date, "deletionScheduledAt should be set");
  });

  test("is idempotent when called twice", async () => {
    const workspaceId = await createArchivedWorkspace(uniqueSuffix());

    await enqueueWorkspaceDeletion(workspaceId, "manual", boss);
    const first = await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { deletionScheduledAt: true }
    });

    await enqueueWorkspaceDeletion(workspaceId, "manual", boss);
    const second = await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { deletionScheduledAt: true }
    });

    assert.deepEqual(first.deletionScheduledAt, second.deletionScheduledAt, "timestamp should not change on second call");
  });

  test("throws when workspace is not archived", async () => {
    await ensurePermissions();

    const workspace = await prisma.workspace.create({
      data: {
        name: `Active Workspace ${uniqueSuffix()}`,
        slug: `active-ws-${uniqueSuffix()}`
      }
    });

    await assert.rejects(
      () => enqueueWorkspaceDeletion(workspace.id, "manual", boss),
      /must be archived/
    );
  });
});

async function populateWorkspace(workspaceId: string) {
  await prisma.$transaction(async (tx) => {
    const unit = await tx.unit.create({
      data: { workspaceId, name: "Piece", normalizedName: "piece", symbol: "pcs", allowsFraction: false }
    });

    const org = await tx.organization.create({
      data: {
        workspaceId,
        name: "ACME Corp",
        normalizedName: "acme corp",
        roles: { create: [{ role: "manufacturer" }] }
      }
    });

    const parentLocation = await tx.storageLocation.create({
      data: { workspaceId, name: "Shelf A", normalizedName: "shelf a" }
    });

    await tx.storageLocation.create({
      data: { workspaceId, parentId: parentLocation.id, name: "Bin 1", normalizedName: "bin 1" }
    });

    const attr = await tx.attribute.create({
      data: { workspaceId, name: "Resistance", normalizedName: "resistance", type: "NUMBER" }
    });

    const parentCategory = await tx.partCategory.create({
      data: { workspaceId, name: "Passives", valueAttributeId: attr.id }
    });

    await tx.partCategory.create({
      data: { workspaceId, parentId: parentCategory.id, name: "Resistors" }
    });

    const part = await tx.part.create({
      data: {
        workspaceId,
        catalogNumber: "R-100",
        unitId: unit.id,
        manufacturerId: org.id
      }
    });

    await tx.inventoryEntry.create({
      data: {
        workspaceId,
        partId: part.id,
        toLocationId: parentLocation.id,
        entryType: "RECEIPT",
        quantity: 10
      }
    });

    const list = await tx.shoppingList.create({
      data: { workspaceId, name: "Buy list" }
    });

    await tx.shoppingListItem.create({
      data: { shoppingListId: list.id, partId: part.id, quantity: 5 }
    });

    await tx.purchaseOrder.create({
      data: { workspaceId, supplierId: org.id, items: { create: [{ partId: part.id, quantity: 5 }] } }
    });

    const choice = await tx.attribute.create({
      data: { workspaceId, name: "Mounting", normalizedName: "mounting", type: "CHOICE", allowsSeveralOptions: true }
    });
    const [smd, tht] = await Promise.all(
      ["SMD", "THT"].map((label) =>
        tx.attributeChoiceOption.create({
          data: { attributeId: choice.id, label, normalizedLabel: label.toLowerCase() }
        })
      )
    );
    await tx.categoryAttribute.create({
      data: { workspaceId, categoryId: parentCategory.id, attributeId: choice.id, defaultChoiceOptionId: smd.id }
    });
    await tx.workspaceAttribute.create({
      data: { workspaceId, attributeId: choice.id, defaultChoiceOptionId: smd.id }
    });
    const value = await tx.partAttributeValue.create({
      data: { workspaceId, partId: part.id, attributeId: choice.id, choiceOptionId: smd.id }
    });
    await tx.partAttributeFurtherOption.create({
      data: { workspaceId, partAttributeValueId: value.id, choiceOptionId: tht.id }
    });

    const [designPart, variantPart] = await Promise.all(
      ["BOARD", "BOARD M=THT"].map((catalogNumber) =>
        tx.part.create({ data: { workspaceId, catalogNumber, unitId: unit.id, manufacturerId: org.id } })
      )
    );
    const design = await tx.design.create({
      data: { workspaceId, name: "Board", outputPartId: designPart.id }
    });
    const parameter = await tx.designParameter.create({
      data: {
        workspaceId,
        designId: design.id,
        name: "Mounting",
        symbol: "M",
        defaultValue: 0,
        attributeId: choice.id,
        defaultChoiceOptionId: smd.id
      }
    });
    const variant = await tx.designVariant.create({
      data: { workspaceId, designId: design.id, outputPartId: variantPart.id, valuesKey: "M=THT" }
    });
    await tx.designVariantValue.create({
      data: { workspaceId, variantId: variant.id, parameterId: parameter.id, value: 0, choiceOptionId: tht.id }
    });
    const revision = await tx.designRevision.create({
      data: { workspaceId, designId: design.id, revisionNumber: 1 }
    });
    const bomLine = await tx.bomLineItem.create({
      data: {
        workspaceId,
        revisionId: revision.id,
        categoryId: parentCategory.id,
        pinnedPartId: part.id,
        designators: "R1",
        quantity: 1,
        matchers: {
          create: [
            {
              workspaceId,
              attributeId: choice.id,
              operator: "EQ",
              choiceOptionId: smd.id,
              parameterId: parameter.id
            }
          ]
        }
      }
    });

    const build = await tx.build.create({
      data: {
        workspaceId,
        designRevisionId: revision.id,
        variantId: variant.id,
        outputLocationId: parentLocation.id,
        targetQuantity: 1
      }
    });
    const buildLine = await tx.buildLineItem.create({
      data: { workspaceId, buildId: build.id, sourceBomLineItemId: bomLine.id, designators: "R1", designatorCount: 1 }
    });
    await tx.buildLineAllocation.create({
      data: {
        workspaceId,
        buildLineItemId: buildLine.id,
        partId: part.id,
        sourceLocationId: parentLocation.id,
        quantity: 1
      }
    });
    await tx.buildDesignatorAssignment.create({
      data: {
        workspaceId,
        buildLineItemId: buildLine.id,
        designator: "R1",
        unitIndex: 0,
        partId: part.id,
        sourceLocationId: parentLocation.id
      }
    });
  });
}

describe("executeWorkspaceDeletion", () => {
  test("deletes the workspace and all cascade data", async () => {
    const workspaceId = await createArchivedWorkspace(uniqueSuffix());
    await enqueueWorkspaceDeletion(workspaceId, "manual", boss);

    const before = await prisma.workspace.findUnique({ where: { id: workspaceId } });
    assert.ok(before !== null, "workspace should exist before deletion");

    await executeWorkspaceDeletion(workspaceId, "manual");

    const after = await prisma.workspace.findUnique({ where: { id: workspaceId } });
    assert.equal(after, null, "workspace should be gone after deletion");
  });

  test("is idempotent when workspace is already deleted", async () => {
    const workspaceId = await createArchivedWorkspace(uniqueSuffix());
    await enqueueWorkspaceDeletion(workspaceId, "manual", boss);
    await executeWorkspaceDeletion(workspaceId, "manual");

    // should not throw when called again on a deleted workspace
    await assert.doesNotReject(() => executeWorkspaceDeletion(workspaceId, "manual"));
  });

  test("deletes a populated workspace with parts, inventory, orders, designs, and builds", async () => {
    const workspaceId = await createArchivedWorkspace(uniqueSuffix());
    await populateWorkspace(workspaceId);
    await enqueueWorkspaceDeletion(workspaceId, "manual", boss);

    await executeWorkspaceDeletion(workspaceId, "manual");

    const after = await prisma.workspace.findUnique({ where: { id: workspaceId } });
    assert.equal(after, null, "populated workspace should be fully deleted");
  });

  test("is a no-op when deletionScheduledAt is null", async () => {
    const workspaceId = await createArchivedWorkspace(uniqueSuffix());

    const before = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    assert.equal(before.deletionScheduledAt, null);

    await executeWorkspaceDeletion(workspaceId, "manual");

    const after = await prisma.workspace.findUnique({ where: { id: workspaceId } });
    assert.ok(after !== null, "workspace should still exist when deletionScheduledAt was null");
  });
});
