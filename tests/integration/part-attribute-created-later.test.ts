// Before any module that loads Next.js: server actions need its request scope (isolation/requestScope.ts).
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createPartCategory } from "../../src/server/parts/categories";
import { uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture } from "./partScreenFixture";

/**
 * An attribute created while the parts page is open (#768). The page read its attributes when it was
 * opened, so the part dialog has no field for the new one and does not send it: the value a part got
 * elsewhere meanwhile must outlive the save.
 */
describe("saving the part dialog on a page older than one of the part's attributes (#768)", () => {
  test("a value the dialog does not send stays; an emptied field clears its value", async () => {
    const { workspace, screenCreate, screenUpdate } = await createPartScreenFixture("attribute-later");
    const workspaceId = workspace.id;
    const known = await prisma.attribute.create({
      data: { workspaceId, name: "Mounting", normalizedName: "mounting", type: "TEXT" }
    });
    const later = await prisma.attribute.create({
      data: { workspaceId, name: "Orientation", normalizedName: "orientation", type: "TEXT" }
    });
    const category = await createPartCategory({ workspaceId, parentId: null, name: "Pin headers", isAssignable: true });
    await prisma.categoryAttribute.createMany({
      data: [known, later].map(({ id }) => ({ workspaceId, categoryId: category.id, attributeId: id }))
    });

    const field = (attribute: { id: string }) => `attributeValue:${attribute.id}`;
    const inCategory = { primaryCategoryId: category.id };
    const created = await screenCreate(`PH-${uniqueSuffix()}`, {
      ...inCategory,
      [field(known)]: "THT",
      [field(later)]: "Straight"
    });
    assert.ok(created.ok, JSON.stringify(created));

    const save = async (fields: Record<string, string>) => {
      const saved = await screenUpdate(created.part, { ...inCategory, ...fields });
      assert.ok(saved.ok, JSON.stringify(saved));
      return Object.fromEntries(saved.part.attributeValues.map((value) => [value.attributeId, value.displayValue]));
    };

    assert.deepEqual(await save({ [field(known)]: "SMD" }), { [known.id]: "SMD", [later.id]: "Straight" });
    // A dialog that knows no attribute of the category at all.
    assert.deepEqual(await save({}), { [known.id]: "SMD", [later.id]: "Straight" });
    assert.deepEqual(await save({ [field(known)]: "", [field(later)]: "Straight" }), { [later.id]: "Straight" });
    assert.deepEqual(await save({ [field(known)]: "", [field(later)]: "" }), {});
  });
});
