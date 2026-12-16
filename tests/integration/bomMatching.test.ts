import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { randomBytes } from "node:crypto";

import { prisma } from "../../src/server/db/prisma";
import { ensurePermissions } from "../../src/server/workspaces/createWorkspace";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import {
  findMatchingParts,
  findMatchingPartsForSpecs,
  type MatchSpec
} from "../../src/server/designs/matching";

function uniqueSuffix() {
  return randomBytes(4).toString("hex");
}

async function createTestWorkspace(suffix: string) {
  await ensurePermissions();

  const { workspaceId } = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: `bom-test-${suffix}@ohmsweetohm.local`,
        emailVerified: true,
        name: "BOM Test User"
      }
    });

    const workspace = await tx.workspace.create({
      data: { name: `BOM Test Workspace ${suffix}`, slug: `bom-test-${suffix}` }
    });

    const ownerRole = await tx.role.create({
      data: {
        workspaceId: workspace.id,
        name: "owner",
        isSystem: true,
        permissions: { create: [{ permissionKey: "admin" }] }
      }
    });

    const member = await tx.workspaceMember.create({
      data: { userId: user.id, workspaceId: workspace.id },
      select: { id: true }
    });

    await tx.workspaceMemberRole.create({
      data: { workspaceMemberId: member.id, roleId: ownerRole.id }
    });

    return { workspaceId: workspace.id, userId: user.id };
  });

  await ensureDefaultUnitsForWorkspace(prisma, workspaceId);
  const unitId = await getDefaultPartUnitId(prisma, workspaceId);
  assert.ok(unitId, "default unit must exist");

  const manufacturer = await prisma.organization.create({
    data: { workspaceId, name: "ACME", normalizedName: "acme" },
    select: { id: true }
  });

  return { workspaceId, unitId: unitId as string, manufacturerId: manufacturer.id };
}

async function createPartWithResistance({
  workspaceId,
  unitId,
  manufacturerId,
  categoryId,
  attributeId,
  catalogNumber,
  quantityBaseValue
}: {
  workspaceId: string;
  unitId: string;
  manufacturerId: string;
  categoryId: string | null;
  attributeId: string;
  catalogNumber: string;
  quantityBaseValue: string;
}) {
  return prisma.part.create({
    data: {
      workspaceId,
      unitId,
      manufacturerId,
      catalogNumber,
      primaryCategoryId: categoryId,
      attributeValues: {
        create: [
          {
            workspaceId,
            attributeId,
            quantityBaseValue,
            displayValue: `${quantityBaseValue} Ω`
          }
        ]
      }
    },
    select: { id: true }
  });
}

describe("BOM matching", () => {
  test("finds parts satisfying a >= QUANTITY matcher within a category", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, unitId, manufacturerId } = await createTestWorkspace(suffix);

    const resistance = await prisma.attribute.create({
      data: {
        workspaceId,
        name: "Resistance",
        normalizedName: "resistance",
        type: "QUANTITY",
        baseUnitSymbol: "Ω"
      },
      select: { id: true }
    });

    const resistors = await prisma.partCategory.create({
      data: { workspaceId, name: "Resistors" },
      select: { id: true }
    });
    await prisma.partCategoryClosure.create({
      data: { workspaceId, ancestorId: resistors.id, descendantId: resistors.id, depth: 0 }
    });

    const capacitors = await prisma.partCategory.create({
      data: { workspaceId, name: "Capacitors" },
      select: { id: true }
    });
    await prisma.partCategoryClosure.create({
      data: { workspaceId, ancestorId: capacitors.id, descendantId: capacitors.id, depth: 0 }
    });

    const lowResistor = await createPartWithResistance({
      workspaceId,
      unitId,
      manufacturerId,
      categoryId: resistors.id,
      attributeId: resistance.id,
      catalogNumber: "R-100",
      quantityBaseValue: "100"
    });
    const highResistor = await createPartWithResistance({
      workspaceId,
      unitId,
      manufacturerId,
      categoryId: resistors.id,
      attributeId: resistance.id,
      catalogNumber: "R-10000",
      quantityBaseValue: "10000"
    });
    // A capacitor with the same attribute value must be excluded by the category filter.
    await createPartWithResistance({
      workspaceId,
      unitId,
      manufacturerId,
      categoryId: capacitors.id,
      attributeId: resistance.id,
      catalogNumber: "C-10000",
      quantityBaseValue: "10000"
    });

    const matches = await findMatchingParts({
      workspaceId,
      spec: {
        categoryId: resistors.id,
        matchers: [
          {
            attributeId: resistance.id,
            type: "QUANTITY",
            operator: "GTE",
            quantityBaseValue: "1000"
          }
        ]
      }
    });

    const matchedIds = matches.map((part) => part.id).sort();
    assert.deepEqual(matchedIds, [highResistor.id].sort());
    assert.ok(!matchedIds.includes(lowResistor.id));
  });

  test("a pinned part resolves to exactly that part and ignores matchers", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, unitId, manufacturerId } = await createTestWorkspace(suffix);

    const pinned = await prisma.part.create({
      data: { workspaceId, unitId, manufacturerId, catalogNumber: "IC-555" },
      select: { id: true, catalogNumber: true }
    });

    const matches = await findMatchingParts({
      workspaceId,
      spec: { pinnedPartId: pinned.id, matchers: [] }
    });

    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.id, pinned.id);
    assert.equal(matches[0]?.catalogNumber, "IC-555");
  });

  test("archived parts never match, pinned or by matchers (#431)", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, unitId, manufacturerId } = await createTestWorkspace(suffix);

    const resistance = await prisma.attribute.create({
      data: {
        workspaceId,
        name: "Resistance",
        normalizedName: "resistance",
        type: "QUANTITY",
        baseUnitSymbol: "Ω"
      },
      select: { id: true }
    });
    const active = await createPartWithResistance({
      workspaceId,
      unitId,
      manufacturerId,
      categoryId: null,
      attributeId: resistance.id,
      catalogNumber: "R-ACTIVE",
      quantityBaseValue: "1000"
    });
    const archived = await createPartWithResistance({
      workspaceId,
      unitId,
      manufacturerId,
      categoryId: null,
      attributeId: resistance.id,
      catalogNumber: "R-ARCHIVED",
      quantityBaseValue: "1000"
    });
    await prisma.part.update({ where: { id: archived.id }, data: { isArchived: true } });

    const bySpec: MatchSpec = {
      matchers: [
        { attributeId: resistance.id, type: "QUANTITY", operator: "EQ", quantityBaseValue: "1000" }
      ]
    };
    const [matched, pinnedArchived, pinnedActive] = await findMatchingPartsForSpecs({
      workspaceId,
      specs: [
        bySpec,
        { pinnedPartId: archived.id, matchers: [] },
        { pinnedPartId: active.id, matchers: [] }
      ]
    });
    assert.deepEqual(
      matched?.map((part) => part.id),
      [active.id]
    );
    assert.deepEqual(pinnedArchived, []);
    assert.deepEqual(
      pinnedActive?.map((part) => part.id),
      [active.id]
    );
  });

  test("narrowing in the database keeps every matcher's meaning, one spec or many at once (#380)", async () => {
    const suffix = uniqueSuffix();
    const { workspaceId, unitId, manufacturerId } = await createTestWorkspace(suffix);

    const attribute = (name: string, type: "QUANTITY" | "NUMBER" | "TEXT" | "BOOLEAN" | "CHOICE") =>
      prisma.attribute.create({
        data: { workspaceId, name, normalizedName: name.toLowerCase(), type },
        select: { id: true }
      });
    const resistance = await attribute("Resistance", "QUANTITY");
    const pins = await attribute("Pins", "NUMBER");
    const packageName = await attribute("Package", "TEXT");
    const smd = await attribute("SMD", "BOOLEAN");
    const tolerance = await attribute("Tolerance", "CHOICE");
    const onePercent = await prisma.attributeChoiceOption.create({
      data: { attributeId: tolerance.id, label: "1%", normalizedLabel: "1%" },
      select: { id: true }
    });
    const fivePercent = await prisma.attributeChoiceOption.create({
      data: { attributeId: tolerance.id, label: "5%", normalizedLabel: "5%" },
      select: { id: true }
    });

    const category = await prisma.partCategory.create({
      data: { workspaceId, name: "Things" },
      select: { id: true }
    });
    const subcategory = await prisma.partCategory.create({
      data: { workspaceId, name: "Small things", parentId: category.id },
      select: { id: true }
    });
    await prisma.partCategoryClosure.createMany({
      data: [
        { workspaceId, ancestorId: category.id, descendantId: category.id, depth: 0 },
        { workspaceId, ancestorId: category.id, descendantId: subcategory.id, depth: 1 },
        { workspaceId, ancestorId: subcategory.id, descendantId: subcategory.id, depth: 0 }
      ]
    });

    type Values = {
      resistance?: string;
      pins?: string;
      packageName?: string | null;
      smd?: boolean;
      tolerance?: string;
    };
    const ids = new Map<string, string>();
    const part = async (catalogNumber: string, categoryId: string | null, values: Values) => {
      const created = await prisma.part.create({
        data: {
          workspaceId,
          unitId,
          manufacturerId,
          catalogNumber,
          primaryCategoryId: categoryId,
          attributeValues: {
            create: [
              ...(values.resistance !== undefined
                ? [{ workspaceId, attributeId: resistance.id, quantityBaseValue: values.resistance }]
                : []),
              ...(values.pins !== undefined
                ? [{ workspaceId, attributeId: pins.id, numberValue: values.pins }]
                : []),
              ...(values.packageName !== undefined
                ? [{ workspaceId, attributeId: packageName.id, textValue: values.packageName }]
                : []),
              ...(values.smd !== undefined
                ? [{ workspaceId, attributeId: smd.id, booleanValue: values.smd }]
                : []),
              ...(values.tolerance !== undefined
                ? [{ workspaceId, attributeId: tolerance.id, choiceOptionId: values.tolerance }]
                : [])
            ]
          }
        },
        select: { id: true }
      });
      ids.set(catalogNumber, created.id);
    };

    await part("A", category.id, {
      resistance: "1000",
      pins: "8",
      packageName: "SOIC-8",
      smd: true,
      tolerance: onePercent.id
    });
    // Different case and spacing normalize to the same text as "SOIC-8".
    await part("B", subcategory.id, {
      resistance: "0.1",
      pins: "14",
      packageName: "  soic-8 ",
      smd: false,
      tolerance: fivePercent.id
    });
    // Equal to 1000 as a double, though not as an exact decimal.
    await part("C", category.id, { resistance: "1000.00000000000000000001", pins: "8.0" });
    await part("D", category.id, { packageName: "DIP-8", smd: true });
    await part("E", category.id, { packageName: null });
    await part("F", null, { resistance: "1000", packageName: "SOIC-8" });

    const q = (operator: MatchSpec["matchers"][number]["operator"], value: string) => ({
      attributeId: resistance.id,
      type: "QUANTITY" as const,
      operator,
      quantityBaseValue: value
    });
    const cases: Array<{ spec: MatchSpec; expected: string[] }> = [
      { spec: { categoryId: category.id, matchers: [q("EQ", "1000")] }, expected: ["A", "C"] },
      { spec: { categoryId: category.id, matchers: [q("LT", "1000")] }, expected: ["B"] },
      { spec: { categoryId: category.id, matchers: [q("GTE", "0.1")] }, expected: ["A", "B", "C"] },
      { spec: { categoryId: category.id, matchers: [q("NEQ", "1000")] }, expected: ["B", "D", "E"] },
      { spec: { matchers: [q("EQ", "1000")] }, expected: ["A", "C", "F"] },
      { spec: { categoryId: subcategory.id, matchers: [q("GT", "0")] }, expected: ["B"] },
      {
        spec: {
          categoryId: category.id,
          matchers: [{ attributeId: pins.id, type: "NUMBER", operator: "LTE", numberValue: "8" }]
        },
        expected: ["A", "C"]
      },
      {
        spec: {
          categoryId: category.id,
          matchers: [{ attributeId: packageName.id, type: "TEXT", operator: "EQ", textValue: "Soic-8" }]
        },
        expected: ["A", "B"]
      },
      {
        spec: {
          categoryId: category.id,
          matchers: [{ attributeId: packageName.id, type: "TEXT", operator: "NEQ", textValue: "soic-8" }]
        },
        expected: ["C", "D", "E"]
      },
      {
        spec: {
          categoryId: category.id,
          matchers: [{ attributeId: packageName.id, type: "TEXT", operator: "EQ", textValue: "QFN" }]
        },
        expected: []
      },
      {
        spec: {
          categoryId: category.id,
          matchers: [{ attributeId: smd.id, type: "BOOLEAN", operator: "EQ", booleanValue: true }]
        },
        expected: ["A", "D"]
      },
      {
        spec: {
          categoryId: category.id,
          matchers: [
            { attributeId: tolerance.id, type: "CHOICE", operator: "EQ", choiceOptionId: fivePercent.id }
          ]
        },
        expected: ["B"]
      },
      {
        spec: {
          categoryId: category.id,
          matchers: [
            q("EQ", "1000"),
            { attributeId: packageName.id, type: "TEXT", operator: "EQ", textValue: "soic-8" }
          ]
        },
        expected: ["A"]
      },
      { spec: { categoryId: category.id, matchers: [] }, expected: ["A", "B", "C", "D", "E"] },
      { spec: { pinnedPartId: ids.get("F"), matchers: [q("EQ", "0")] }, expected: ["F"] }
    ];

    const catalogNumbers = (parts: { catalogNumber: string }[]) => parts.map((p) => p.catalogNumber);

    for (const { spec, expected } of cases) {
      assert.deepEqual(
        catalogNumbers(await findMatchingParts({ workspaceId, spec })),
        expected,
        JSON.stringify(spec)
      );
    }

    // All at once, with a repeated spec: the same answers, in the same order.
    const specs = [...cases.map((c) => c.spec), cases[0].spec];
    const batched = await findMatchingPartsForSpecs({ workspaceId, specs });
    assert.deepEqual(
      batched.map(catalogNumbers),
      [...cases.map((c) => c.expected), cases[0].expected]
    );
  });
});
