import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { getBuildDetail } from "../../src/server/builds/builds";
import {
  getBomLineItemsAction,
  updateBomLineItemAction
} from "../../src/server/designs/bomActions";
import type { BomLineItemSummary } from "../../src/server/designs/bomLineItems";
import { updateAttributeForWorkspace } from "../../src/server/parts/attributeActions";
import {
  attachOrOverrideCategoryAttribute,
  createAttribute,
  getEffectiveWorkspaceAttributeConfiguration,
  saveWorkspaceAttributeConfiguration,
  setCategoryValueAttribute
} from "../../src/server/parts/attributeMutations";
import { getEffectivePartCategoryAttributes } from "../../src/server/parts/attributes";
import { createPartCategory } from "../../src/server/parts/categories";
import type { PartsListPageInput } from "../../src/server/parts/getParts";
import { uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture, withMcp } from "./partScreenFixture";

/**
 * A choice is stored by its option's id and shown with the option's label as it is now (#764, ADR
 * 0011): after a rename the new name is everywhere the option is used, and what uses it can be saved
 * again as it is shown. The text stored beside the id keeps the old name, so the parts, defaults and
 * BOM lines of these tests are also those of an option renamed before the fix.
 */

type Shown = { attributeValues: { attributeId: string; displayValue: string }[]; valueDisplayValue: string | null };

/** Two capacitors, `C0G` and `X7R`, a default and a BOM line that ask for `C0G`, and a build of the line. */
async function useOption(label: string) {
  const ws = await createPartScreenFixture(label);
  const workspaceId = ws.workspace.id;
  const workspaceSlug = ws.workspace.slug;
  const category = await createPartCategory({ workspaceId, parentId: null, name: "Capacitors", isAssignable: true });
  const attribute = await createAttribute({
    workspaceId,
    name: "Dielectric",
    type: "CHOICE",
    choiceOptions: [
      { label: "C0G", sortOrder: 0 },
      { label: "X7R", sortOrder: 1 }
    ]
  });
  const [c0g, x7r] = attribute.choiceOptions;

  await attachOrOverrideCategoryAttribute({
    workspaceId,
    categoryId: category.id,
    attributeId: attribute.id,
    sortOrder: 0,
    defaultValue: { rawValue: "C0G" },
    isPrimary: false
  });
  await setCategoryValueAttribute({ workspaceId, categoryId: category.id, attributeId: attribute.id });

  const field = `attributeValue:${attribute.id}`;
  const create = async (catalogNumber: string, value: string) => {
    const result = await ws.screenCreate(catalogNumber, { primaryCategoryId: category.id, [field]: value });
    assert.ok(result.ok, JSON.stringify(result));
    return prisma.part.findFirstOrThrow({
      where: { workspaceId, catalogNumber },
      select: { id: true, catalogNumber: true }
    });
  };
  const part = await create("CAP-1", "C0G");
  await create("CAP-2", "X7R");

  const location = await prisma.storageLocation.create({
    data: { workspaceId, name: "Drawer", normalizedName: "drawer", isAssignable: true },
    select: { id: true }
  });

  const used = await withMcp(ws.token, async (call) => {
    const write = async <T>(name: string, args: Record<string, unknown>) => {
      const { data, error } = await call(name, args);
      assert.equal(error, undefined, `${name} is not refused`);
      return data as T;
    };
    const design = await write<{ revisions: { id: string }[] }>("create_design", { name: `Design ${uniqueSuffix()}` });
    const revisionId = design.revisions[0].id;

    await write("create_bom_line_item", {
      revisionId,
      designators: "C1",
      categoryId: category.id,
      matchers: [{ attributeId: attribute.id, operator: "EQ", rawValue: "C0G" }]
    });

    const build = await write<{ id: string }>("create_build", {
      designRevisionId: revisionId,
      targetQuantity: 1,
      outputLocationId: location.id
    });

    return { revisionId, buildId: build.id };
  });
  const member = await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId }, select: { userId: true } });

  /** The catalog numbers of a list, read one part a page. */
  const list = async (input: PartsListPageInput) => {
    const found: string[] = [];
    let cursor: string | null = null;

    for (let page = 0; page < 5; page += 1) {
      const answer = await ws.screenList({ ...input, pageSize: 1, cursor });
      found.push(...answer.items.map((item) => item.catalogNumber));
      cursor = answer.nextCursor;
      if (!cursor) return found;
    }
    assert.fail("the list did not end");
  };
  const lines = async () => {
    const result = await ws.asScreenUser(() => getBomLineItemsAction({ workspaceSlug, revisionId: used.revisionId }));
    assert.ok(result.ok, JSON.stringify(result));
    return result.data;
  };
  const defaultText = async () => {
    const [effective] = await getEffectivePartCategoryAttributes({ workspaceId, categoryId: category.id });
    return effective.defaultValue?.displayValue ?? null;
  };

  return {
    ...ws,
    ...used,
    workspaceId,
    workspaceSlug,
    userId: member.userId,
    category,
    attribute,
    field,
    c0g,
    x7r,
    part,
    create,
    list,
    lines,
    defaultText
  };
}

type Used = Awaited<ReturnType<typeof useOption>>;

const optionOf = (used: Used, part: Shown) =>
  part.attributeValues.find((value) => value.attributeId === used.attribute.id)?.displayValue ?? null;

/** What the BOM dialog sends when a line is saved as it was opened. */
const asOpened = (line: BomLineItemSummary) => ({
  designators: line.designators,
  categoryId: line.category?.id ?? null,
  pinnedPartId: line.pinnedPart?.id ?? null,
  notes: line.notes,
  quantityPerDesignator: line.quantityPerDesignator,
  matchers: line.matchers.map((matcher) => ({
    attributeId: matcher.attributeId,
    operator: matcher.operator,
    rawValue: matcher.displayValue ?? ""
  }))
});

async function assertShownAs(used: Used, name: string) {
  const { attribute, workspaceId, userId, revisionId, buildId } = used;

  // The parts list, with the Value column.
  const { items } = await used.screenList({ searchQuery: "CAP-1" });
  assert.deepEqual([optionOf(used, items[0]), items[0].valueDisplayValue], [name, name]);

  // Defaults and BOM lines.
  assert.equal(await used.defaultText(), name);
  const [line] = await used.lines();
  assert.deepEqual([line.matchers[0].displayValue, line.matchCount], [name, 1]);

  // A build's line.
  const build = await getBuildDetail({ userId, workspaceId, buildId });
  assert.equal(build?.lines[0].matchSpec?.matchers[0].displayValue, name);

  // What the API answers.
  await withMcp(used.token, async (call) => {
    const read = async <T>(tool: string, args: Record<string, unknown>) => {
      const { data, error } = await call(tool, args);
      assert.equal(error, undefined, tool);
      return data as T;
    };
    const part = await read<Shown>("get_part", { id: used.part.id });
    assert.deepEqual([optionOf(used, part), part.valueDisplayValue], [name, name]);

    type Lines = { items: { matchers: { displayValue: string }[] }[] };
    const bom = await read<Lines>("list_bom_line_items", { revisionId });
    assert.equal(bom.items[0].matchers[0].displayValue, name);

    type Analysis = { lines: { matchers: { displayValue: string; choiceOptionId: string }[] }[] };
    const shortage = await read<Analysis>("analyze_shortage", { revisionId, targetQuantity: 1 });
    const [matcher] = shortage.lines[0].matchers;
    assert.deepEqual([matcher.displayValue, matcher.choiceOptionId], [name, used.c0g.id]);

    const configuration = await read<unknown>("get_category_attributes", { categoryId: used.category.id });
    assert.ok(JSON.stringify(configuration).includes(`"displayValue":"${name}"`));
  });

  assert.deepEqual(await used.list({ attributeFilters: { [attribute.id]: used.c0g.id } }), ["CAP-1"]);
}

const renames: Record<string, (used: Used, label: string) => Promise<void>> = {
  "the attribute's dialog": async (used, label) => {
    const result = await used.asScreenUser(() =>
      updateAttributeForWorkspace({
        workspaceSlug: used.workspaceSlug,
        attributeId: used.attribute.id,
        name: "Dielectric",
        type: "CHOICE",
        choiceOptions: [{ ...used.c0g, label }, used.x7r]
      })
    );
    assert.ok(result.ok, JSON.stringify(result));
  },
  update_attribute_choice_option: (used, label) =>
    withMcp(used.token, async (call) => {
      const { error } = await call("update_attribute_choice_option", { optionId: used.c0g.id, label });
      assert.equal(error, undefined);
    })
};

describe("a renamed choice option (#764)", () => {
  for (const [index, [by, rename]] of Object.entries(renames).entries()) {
    test(`renamed by ${by}, it has its new name everywhere it is used`, async () => {
      const used = await useOption(`option-rename-${index}`);
      const sortBy = `attribute:${used.attribute.id}`;
      const noValue = "DESIGN-0001"; // the design's own part comes last

      await assertShownAs(used, "C0G");
      assert.deepEqual(await used.list({ sortBy }), ["CAP-1", "CAP-2", noValue]);

      // After X7R in the alphabet, so the order shows which text sorts.
      await rename(used, "Z5U");
      await assertShownAs(used, "Z5U");

      // The search and the order go by the new name, and nothing is found by the old one. The page
      // after CAP-1 begins behind its value, so a cursor made of another text would lose a part.
      assert.deepEqual(await used.list({ searchQuery: "z5u" }), ["CAP-1"]);
      assert.deepEqual(await used.list({ searchQuery: "c0g" }), []);
      assert.deepEqual(await used.list({ sortBy }), ["CAP-2", "CAP-1", noValue]);
      assert.deepEqual(await used.list({ sortBy, sortDirection: "desc" }), ["CAP-1", "CAP-2", noValue]);
    });

    test(`renamed by ${by}, what uses it is saved again as it was opened`, async () => {
      const used = await useOption(`option-resave-${index}`);

      await rename(used, "NP0");

      // The part's dialog, with only the description changed.
      const [opened] = (await used.screenList({ searchQuery: "CAP-1" })).items;
      const saved = await used.screenUpdate(used.part, {
        primaryCategoryId: used.category.id,
        description: "Changed",
        [used.field]: optionOf(used, opened) ?? ""
      });
      assert.ok(saved.ok, JSON.stringify(saved));

      // A new part that takes the category's default.
      await used.create("CAP-3", (await used.defaultText()) ?? "");

      // The BOM line.
      const [line] = await used.lines();
      const lineSaved = await used.asScreenUser(() =>
        updateBomLineItemAction({ workspaceSlug: used.workspaceSlug, lineItemId: line.id, lineItem: asOpened(line) })
      );
      assert.ok(lineSaved.ok, JSON.stringify(lineSaved));

      const stored = await prisma.partAttributeValue.findMany({
        where: { attributeId: used.attribute.id, part: { catalogNumber: { in: ["CAP-1", "CAP-3"] } } },
        select: { choiceOptionId: true, displayValue: true }
      });
      const asNow = { choiceOptionId: used.c0g.id, displayValue: "NP0" };
      assert.deepEqual(stored, [asNow, asNow]);
      assert.deepEqual(
        (await used.lines()).map((entry) => [entry.matchers[0].displayValue, entry.matchCount]),
        [["NP0", 2]]
      );
    });
  }

  test("a stored text that was already out of date is right without a rename", async () => {
    const used = await useOption("option-stale");
    const { workspaceId } = used;
    const stale = { where: { workspaceId, choiceOptionId: used.c0g.id }, data: { displayValue: "Old name" } };

    assert.equal((await prisma.partAttributeValue.updateMany(stale)).count, 1);
    assert.equal((await prisma.bomMatcher.updateMany(stale)).count, 1);
    await prisma.categoryAttribute.updateMany({ where: { workspaceId }, data: { defaultDisplayValue: "Old name" } });

    await assertShownAs(used, "C0G");
    assert.deepEqual(await used.list({ searchQuery: "old name" }), []);
    assert.deepEqual(await used.list({ searchQuery: "c0g" }), ["CAP-1"]);
  });

  test("a new option that takes the old name does not take over what used it", async () => {
    const used = await useOption("option-name-reused");

    await renames.update_attribute_choice_option(used, "NP0");
    await prisma.attributeChoiceOption.create({
      data: { attributeId: used.attribute.id, label: "C0G", normalizedLabel: "c0g", sortOrder: 2 }
    });

    await assertShownAs(used, "NP0");
  });

  test("a default for every part follows too", async () => {
    const used = await useOption("option-workspace-default");
    const { workspaceId, attribute } = used;

    await saveWorkspaceAttributeConfiguration({
      workspaceId,
      attributes: [{ attributeId: attribute.id, sortOrder: 0, defaultValue: { rawValue: "C0G" }, isPrimary: false }]
    });
    await renames.update_attribute_choice_option(used, "NP0");

    const [effective] = await getEffectiveWorkspaceAttributeConfiguration({ workspaceId });
    assert.equal(effective.defaultValue?.displayValue, "NP0");
  });
});
