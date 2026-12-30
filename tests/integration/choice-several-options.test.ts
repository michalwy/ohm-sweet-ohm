import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { PATCH as patchAttribute } from "../../src/app/api/v1/attributes/[attributeId]/route";
import { PATCH as patchPart } from "../../src/app/api/v1/parts/[id]/route";
import { getBuildDetail } from "../../src/server/builds/builds";
import { getAttributeDictionaryPageForWorkspace, updateAttributeForWorkspace } from "../../src/server/parts/attributeActions";
import { createAttribute, setCategoryValueAttribute, attachOrOverrideCategoryAttribute } from "../../src/server/parts/attributeMutations";
import { createPartCategory } from "../../src/server/parts/categories";
import { FILTER_NONE_SENTINEL, type PartsListPageInput } from "../../src/server/parts/getParts";
import { wipeDomainData } from "../../src/server/workspaces/resetMutations";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture, partRequest, withId, withMcp } from "./partScreenFixture";

/**
 * Choice attributes that let a part have several options (#762, ADR 0011): saved from every place a
 * part is saved from, shown as one text in the option order, and found by each of the options, in the
 * parts list and by a BOM line alike.
 */

type AttributeValues = { attributeId: string; displayValue: string; options?: string[] }[];
type Shown = { id: string; attributeValues: AttributeValues; valueDisplayValue: string | null };

/** Displays with an interface: any of I2C, SPI, UART and the older combined option `8bit BUS, SPI`. */
async function setUp(label: string, allowsSeveralOptions = true) {
  const ws = await createPartScreenFixture(label);
  const workspaceId = ws.workspace.id;
  const category = await createPartCategory({ workspaceId, parentId: null, name: "Displays", isAssignable: true });
  const attribute = await createAttribute({
    workspaceId,
    name: "Interface",
    type: "CHOICE",
    allowsSeveralOptions,
    choiceOptions: ["I2C", "SPI", "UART", "8bit BUS, SPI"].map((option, sortOrder) => ({ label: option, sortOrder }))
  });
  const [i2c, spi, uart, combined] = attribute.choiceOptions;

  await attachOrOverrideCategoryAttribute({
    workspaceId,
    categoryId: category.id,
    attributeId: attribute.id,
    sortOrder: 0,
    defaultValue: null,
    isPrimary: false
  });
  await setCategoryValueAttribute({ workspaceId, categoryId: category.id, attributeId: attribute.id });

  const fields = (value: string | string[]) => ({
    primaryCategoryId: category.id,
    [`attributeValue:${attribute.id}`]: value
  });
  const create = async (catalogNumber: string, value: string | string[] = "") => {
    const result = await ws.screenCreate(catalogNumber, fields(value));
    assert.ok(result.ok, JSON.stringify(result));
    return prisma.part.findFirstOrThrow({ where: { workspaceId, catalogNumber }, select: { id: true, catalogNumber: true } });
  };
  const read = async (part: { id: string }) =>
    withMcp(ws.token, async (call) => {
      const { data, error } = await call("get_part", { id: part.id });
      assert.equal(error, undefined);
      const { attributeValues, valueDisplayValue } = data as Shown;
      const value = attributeValues.find(({ attributeId }) => attributeId === attribute.id);
      assert.equal(value?.displayValue ?? null, valueDisplayValue);
      return value ? [value.displayValue, value.options] : null;
    });
  /** The catalog numbers of a list, read one part a page. */
  const list = async (input: PartsListPageInput) => {
    const found: string[] = [];
    let cursor: string | null = null;

    do {
      const page = await ws.screenList({ categoryFilterId: category.id, ...input, pageSize: 1, cursor });
      found.push(...page.items.map((item) => item.catalogNumber));
      cursor = page.nextCursor;
    } while (cursor && found.length < 20);

    return found;
  };
  /** What the attribute's dialog sends, with the fields given changed. */
  const saveDialog = (changes: Partial<Parameters<typeof updateAttributeForWorkspace>[0]>) =>
    ws.asScreenUser(() =>
      updateAttributeForWorkspace({
        workspaceSlug: ws.workspace.slug,
        attributeId: attribute.id,
        name: "Interface",
        type: "CHOICE",
        choiceOptions: attribute.choiceOptions,
        ...changes
      })
    );

  return { ...ws, workspaceId, category, attribute, i2c, spi, uart, combined, fields, create, read, list, saveDialog };
}

const mcpUpdate = (token: string, id: string, attributeValues: Record<string, unknown>) =>
  withMcp(token, (call) => call("update_part", { id, attributeValues }));

describe("a choice attribute that allows several options (#762)", () => {
  test("several options are saved, changed and cleared from the form, REST and MCP", async () => {
    const used = await setUp("several-save");
    const { attribute } = used;
    const part = await used.create("DOGS164", ["SPI", "I2C"]);

    assert.deepEqual(await used.read(part), ["I2C, SPI", ["I2C", "SPI"]]);

    const saves: Record<string, (value: string[]) => Promise<void>> = {
      form: async (value) => {
        const saved = await used.screenUpdate(part, used.fields(value.length ? value : ""));
        assert.ok(saved.ok, JSON.stringify(saved));
        const shown = saved.part.attributeValues.find(({ attributeId }) => attributeId === attribute.id);
        assert.deepEqual(shown?.options ?? [], value);
      },
      REST: async (value) => {
        const body = { attributeValues: { [attribute.id]: value } };
        const response = await patchPart(partRequest(`/parts/${part.id}`, used.token, "PATCH", body), withId(part.id));
        assert.equal(response.status, 200, await response.clone().text());
      },
      MCP: async (value) => {
        assert.equal((await mcpUpdate(used.token, part.id, { [attribute.id]: value })).error, undefined);
      }
    };

    for (const [by, save] of Object.entries(saves)) {
      await save(["I2C", "SPI", "UART"]);
      assert.deepEqual(await used.read(part), ["I2C, SPI, UART", ["I2C", "SPI", "UART"]], by);
      await save(["SPI", "UART"]);
      assert.deepEqual(await used.read(part), ["SPI, UART", ["SPI", "UART"]], by);
      await save(["UART"]);
      assert.deepEqual(await used.read(part), ["UART", ["UART"]], by);
      await save([]);
      assert.equal(await used.read(part), null, by);
    }

    // One label as before, an option named twice, and a label that holds a comma.
    for (const [value, shown] of [
      ["spi", ["SPI"]],
      [["SPI", " spi ", "I2C"], ["I2C", "SPI"]],
      ["8bit BUS, SPI", ["8bit BUS, SPI"]],
      [["8bit BUS, SPI", "I2C"], ["I2C", "8bit BUS, SPI"]]
    ] as const) {
      assert.equal((await mcpUpdate(used.token, part.id, { [attribute.id]: value })).error, undefined);
      assert.deepEqual(await used.read(part), [shown.join(", "), shown]);
    }

    // A text is never divided, and an unknown label refuses the whole value.
    for (const value of ["I2C, SPI", ["I2C", "CAN"]]) {
      assert.equal((await mcpUpdate(used.token, part.id, { [attribute.id]: value })).error, "invalid-attribute-value");
    }
    assert.deepEqual(await used.read(part), ["I2C, 8bit BUS, SPI", ["I2C", "8bit BUS, SPI"]]);
  });

  test("an attribute that does not allow several works as before", async () => {
    const used = await setUp("several-off", false);
    const { attribute } = used;
    const part = await used.create("ONE", "SPI");

    assert.deepEqual(await used.read(part), ["SPI", undefined]);
    assert.equal((await mcpUpdate(used.token, part.id, { [attribute.id]: ["I2C", "SPI"] })).error, "invalid-attribute-value");
    assert.equal((await used.screenUpdate(part, used.fields(["I2C", "SPI"]))).ok, false);
    assert.equal((await mcpUpdate(used.token, part.id, { [attribute.id]: ["I2C"] })).error, undefined);
    assert.deepEqual(await used.read(part), ["I2C", undefined]);
    assert.equal(await prisma.partAttributeFurtherOption.count({ where: { workspaceId: used.workspaceId } }), 0);
  });

  test("the text, the search and the order follow the options' names and order", async () => {
    const used = await setUp("several-shown");
    const { attribute, i2c, spi, uart, combined } = used;
    const sortBy = `attribute:${attribute.id}`;
    const part = await used.create("A-BOTH", ["I2C", "SPI"]);

    await used.create("B-I2C", "I2C");
    await used.create("C-UART", "UART");
    await used.create("D-NONE");
    assert.deepEqual(await used.list({ sortBy }), ["B-I2C", "A-BOTH", "C-UART", "D-NONE"]);
    assert.deepEqual(await used.list({ sortBy, sortDirection: "desc" }), ["C-UART", "A-BOTH", "B-I2C", "D-NONE"]);
    assert.deepEqual(await used.list({ searchQuery: "spi" }), ["A-BOTH"]);
    assert.deepEqual(await used.list({ searchQuery: "c, s" }), ["A-BOTH"]);
    assert.deepEqual(await used.list({ searchQuery: "SPI, I2C" }), []);

    // SPI moves before I2C and gets another name, with a Polish letter.
    const saved = await used.saveDialog({
      choiceOptions: [{ ...spi, label: "Łącze", sortOrder: 0 }, { ...i2c, sortOrder: 1 }, uart, combined]
    });
    assert.ok(saved.ok, JSON.stringify(saved));
    assert.equal(saved.data.allowsSeveralOptions, true, "a dialog that does not send the setting leaves it");
    assert.deepEqual(await used.read(part), ["Łącze, I2C", ["Łącze", "I2C"]]);
    assert.deepEqual(await used.list({ sortBy }), ["B-I2C", "A-BOTH", "C-UART", "D-NONE"]);
    assert.deepEqual(await used.list({ searchQuery: "łącze, i" }), ["A-BOTH"]);
    assert.deepEqual(await used.list({ searchQuery: "spi" }), []);
  });

  test("the filter, the BOM preview, the shortage analysis and a build's candidates find the same parts", async () => {
    const used = await setUp("several-match");
    const { attribute, category, i2c, spi, uart, workspaceId } = used;
    const byOption = (id: string) => used.list({ attributeFilters: { [attribute.id]: id } });

    await used.create("BOTH", ["I2C", "SPI"]);
    await used.create("NONE");
    await used.create("OLD", "8bit BUS, SPI");
    await used.create("ONE-I2C", "I2C");
    await used.create("ONE-SPI", "SPI");

    assert.deepEqual(await byOption(spi.id), ["BOTH", "ONE-SPI"]);
    assert.deepEqual(await byOption(i2c.id), ["BOTH", "ONE-I2C"]);
    assert.deepEqual(await byOption(uart.id), []);
    assert.deepEqual(await byOption(FILTER_NONE_SENTINEL), ["NONE"]);

    const { id: outputLocationId } = await prisma.storageLocation.create({
      data: { workspaceId, name: "Drawer", normalizedName: "drawer", isAssignable: true },
      select: { id: true }
    });
    const { userId } = await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId }, select: { userId: true } });

    await withMcp(used.token, async (call) => {
      const run = async <T>(name: string, args: Record<string, unknown>) => {
        const { data, error } = await call(name, args);
        assert.equal(error, undefined, name);
        return data as T;
      };
      type Listed = { items: { catalogNumber: string }[] };
      const listed = await run<Listed>("list_parts", { attributeFilters: [`${attribute.id}=${spi.id}`] });
      assert.deepEqual(listed.items.map((item) => item.catalogNumber).sort(), ["BOTH", "ONE-SPI"]);

      for (const [operator, expected] of [
        ["EQ", ["BOTH", "ONE-SPI"]],
        ["NEQ", ["NONE", "OLD", "ONE-I2C"]]
      ] as const) {
        const line = { categoryId: category.id, matchers: [{ attributeId: attribute.id, operator, rawValue: "SPI" }] };
        const design = await run<{ revisions: { id: string }[] }>("create_design", { name: `Design ${operator}` });
        const revisionId = design.revisions[0].id;

        type Preview = { count: number; parts: { catalogNumber: string }[] };
        const preview = await run<Preview>("preview_bom_line_item_matches", line);
        assert.deepEqual(preview.parts.map((part) => part.catalogNumber).sort(), expected, operator);
        assert.equal(preview.count, expected.length);

        await run("create_bom_line_item", { revisionId, designators: "U1", ...line });
        const bom = await run<{ items: { matchCount: number }[] }>("list_bom_line_items", { revisionId });
        assert.equal(bom.items[0].matchCount, expected.length);

        const analysis = await run<unknown>("analyze_shortage", { revisionId, targetQuantity: 1 });
        const text = JSON.stringify(analysis);
        for (const catalogNumber of ["BOTH", "NONE", "OLD", "ONE-I2C", "ONE-SPI"]) {
          assert.equal(text.includes(`"${catalogNumber}"`), (expected as readonly string[]).includes(catalogNumber), catalogNumber);
        }

        const build = await run<{ id: string }>("create_build", { designRevisionId: revisionId, targetQuantity: 1, outputLocationId });
        const detail = await getBuildDetail({ userId, workspaceId, buildId: build.id });
        assert.deepEqual(detail?.lines[0].matchCandidates.map((part) => part.catalogNumber).sort(), expected);
      }
    });
  });

  test("it is switched on without touching a part, and off only when none has several", async () => {
    const used = await setUp("several-switch", false);
    const { attribute } = used;
    const stored = () =>
      prisma.partAttributeValue.findMany({ where: { attributeId: attribute.id }, orderBy: { id: "asc" } });
    const part = await used.create("P-1", "SPI");
    const other = await used.create("P-2", "8bit BUS, SPI");
    const before = await stored();

    const on = await used.saveDialog({ allowsSeveralOptions: true });
    assert.ok(on.ok && on.data.allowsSeveralOptions);
    assert.deepEqual(await stored(), before);
    assert.deepEqual(await used.read(other), ["8bit BUS, SPI", ["8bit BUS, SPI"]]);

    for (const { id } of [part, other]) {
      assert.equal((await mcpUpdate(used.token, id, { [attribute.id]: ["I2C", "UART"] })).error, undefined);
    }
    const refused = await used.saveDialog({ allowsSeveralOptions: false });
    assert.deepEqual(refused, { ...refused, ok: false, error: "attribute-several-options-in-use", details: { parts: "2" } });
    const answer = await patchAttribute(
      partRequest(`/attributes/${attribute.id}`, used.token, "PATCH", { allowsSeveralOptions: false }),
      { params: Promise.resolve({ attributeId: attribute.id }) }
    );
    const { error } = await answer.json();
    assert.deepEqual([error.code, error.details], ["attribute-several-options-in-use", { parts: "2" }]);
    assert.deepEqual(await used.read(part), ["I2C, UART", ["I2C", "UART"]]);

    for (const { id } of [part, other]) {
      assert.equal((await mcpUpdate(used.token, id, { [attribute.id]: "I2C" })).error, undefined);
    }
    await withMcp(used.token, async (call) => {
      const { data, error } = await call("update_attribute", { attributeId: attribute.id, allowsSeveralOptions: false });
      assert.equal(error, undefined);
      assert.equal((data as { allowsSeveralOptions: boolean }).allowsSeveralOptions, false);
    });
    assert.deepEqual(await used.read(part), ["I2C", undefined]);
  });

  test("an option a part has, first or among others, is not deleted", async () => {
    const used = await setUp("several-delete");
    const { i2c, spi, uart } = used;
    const part = await used.create("P-1", ["I2C", "SPI"]);

    await withMcp(used.token, async (call) => {
      for (const { id } of [i2c, spi]) {
        assert.equal((await call("delete_attribute_choice_option", { optionId: id })).error, "choice-option-in-use");
      }
      assert.equal((await call("delete_attribute_choice_option", { optionId: uart.id })).error, undefined);
    });
    const dialog = await used.saveDialog({ choiceOptions: [i2c] });
    assert.equal(!dialog.ok && dialog.error, "choice-option-in-use");
    assert.deepEqual(await used.read(part), ["I2C, SPI", ["I2C", "SPI"]]);
  });

  test("what the version before leaves behind is read as the options it stands for", async () => {
    const used = await setUp("several-older");
    const { attribute, spi, uart } = used;
    const part = await used.create("P-1", ["I2C", "SPI"]);
    const value = { where: { partId_attributeId: { partId: part.id, attributeId: attribute.id } } };

    // It changes the first option only, here to one the part has already.
    await prisma.partAttributeValue.update({ ...value, data: { choiceOptionId: spi.id, displayValue: "SPI" } });
    assert.deepEqual(await used.read(part), ["SPI", ["SPI"]]);

    // Not several, so the attribute goes back to one, and the repeated option goes with it.
    const off = await used.saveDialog({ allowsSeveralOptions: false });
    assert.ok(off.ok, JSON.stringify(off));
    await prisma.partAttributeValue.update({ ...value, data: { choiceOptionId: uart.id, displayValue: "UART" } });
    assert.deepEqual(await used.read(part), ["UART", undefined]);
    assert.deepEqual(await used.list({ attributeFilters: { [attribute.id]: spi.id } }), []);
  });

  test("a value stored before the setting existed is unchanged and found", async () => {
    const used = await setUp("several-before", false);
    const { attribute, spi, workspaceId } = used;
    const part = await used.create("P-1");

    // As the migration finds it: the option and its label, nothing else.
    await prisma.partAttributeValue.create({
      data: { workspaceId, partId: part.id, attributeId: attribute.id, choiceOptionId: spi.id, displayValue: "SPI" }
    });
    for (const allowsSeveralOptions of [false, true]) {
      assert.ok((await used.saveDialog({ allowsSeveralOptions })).ok);
      assert.equal((await used.read(part))?.[0], "SPI");
      assert.deepEqual(await used.list({ attributeFilters: { [attribute.id]: spi.id } }), ["P-1"]);
      assert.deepEqual(await used.list({ searchQuery: "spi" }), ["P-1"]);
    }
  });

  test("an option of another attribute or workspace cannot be named, and a reset empties the workspace", async () => {
    const used = await setUp("several-scope");
    const { attribute, workspaceId } = used;
    const part = await used.create("P-1", ["I2C", "SPI"]);

    await createAttribute({
      workspaceId,
      name: "Bus",
      type: "CHOICE",
      choiceOptions: [{ label: "CAN", sortOrder: 0 }]
    });
    assert.equal((await mcpUpdate(used.token, part.id, { [attribute.id]: ["I2C", "CAN"] })).error, "invalid-attribute-value");

    const page = await used.asScreenUser(() => getAttributeDictionaryPageForWorkspace({ workspaceSlug: used.workspace.slug }));
    assert.ok(page.ok);
    assert.deepEqual(page.data.items.map((item) => [item.name, item.allowsSeveralOptions]), [["Bus", false], ["Interface", true]]);

    await wipeDomainData(workspaceId);
    assert.equal(await prisma.partAttributeFurtherOption.count({ where: { workspaceId } }), 0);
    assert.equal(await prisma.attribute.count({ where: { workspaceId } }), 0);
  });
});
