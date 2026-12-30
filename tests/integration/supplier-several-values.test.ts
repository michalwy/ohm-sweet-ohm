import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import {
  forgetSupplierMatchingForWorkspace,
  getSupplierMatchingSuggestionsForWorkspace
} from "../../src/server/integrations/matching";
import { setWorkspaceActiveSupplierProvider } from "../../src/server/integrations/providerSettings";
import { getSupplierPartAttributesForWorkspace } from "../../src/server/integrations/supplierActions";
import { readSupplierChoice } from "../../src/server/integrations/supplierChoiceValues";
import { upsertWorkspaceTmeIntegration } from "../../src/server/integrations/tme";
import { attachOrOverrideCategoryAttribute, createAttribute, updateAttribute } from "../../src/server/parts/attributeMutations";
import { createPartCategory } from "../../src/server/parts/categories";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture, withMcp } from "./partScreenFixture";

/**
 * One TME field that lists several values, filled into a choice attribute that lets a part have
 * several options (#763): in the add-part dialog and over the API. TME is a stub of `fetch`.
 */

const realFetch = globalThis.fetch;
const requests: string[] = [];
let interfaceValues: string[] = [];

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = new URL(url).pathname;
    const answers: Record<string, unknown> = {
      "/auth/token": { access_token: "tme-access-token" },
      "/products/categories/list": { status: "OK", data: { elements: [{ id: 1, parent_id: null, name: "Displays" }] } },
      "/products/search": {
        status: "OK",
        data: {
          products: { elements: [{ symbol: "LCD-1", producer: "EA", description: "Display", category: { id: 1 } }] },
          parameters: { elements: [] },
          counters: { total: 1 }
        }
      },
      "/products/parameters": {
        status: "OK",
        data: {
          elements: [
            {
              symbol: "LCD-1",
              parameters: { elements: [{ name: "Interface", values: interfaceValues.map((value) => ({ value })) }] }
            }
          ]
        }
      }
    };

    if (!path.endsWith("/categories/list")) {
      requests.push(`${init?.method ?? "GET"} ${url} ${String(init?.body ?? "")}`);
    }

    return new Response(JSON.stringify(answers[path] ?? {}), {
      status: path in answers ? 200 : 500,
      headers: { "content-type": "application/json" }
    });
  }) as typeof fetch;
});

beforeEach(() => {
  requests.length = 0;
});

after(() => {
  globalThis.fetch = realFetch;
});

type FromSupplier = {
  part: { attributeValues: Record<string, string | string[]> };
  warnings: { reason: string; source: string; value: string | null; attributeId: string | null }[];
};

async function setUp(label: string, allowsSeveralOptions = true) {
  const ws = await createPartScreenFixture(label);
  const workspaceId = ws.workspace.id;
  const { id: categoryId } = await createPartCategory({ workspaceId, parentId: null, name: "LCD", isAssignable: true });
  const labels = ["I2C", "SPI", "UART", "Parallel", "I2C / SPI"];
  const attribute = await createAttribute({
    workspaceId,
    name: "Interface",
    type: "CHOICE",
    allowsSeveralOptions,
    choiceOptions: labels.map((option, sortOrder) => ({ label: option, sortOrder }))
  });
  const option = (text: string) => attribute.choiceOptions.find((candidate) => candidate.label === text)!;

  await attachOrOverrideCategoryAttribute({
    workspaceId,
    categoryId,
    attributeId: attribute.id,
    sortOrder: 0,
    defaultValue: null,
    isPrimary: false
  });
  await upsertWorkspaceTmeIntegration({ workspaceId, clientId: "tme-client", clientSecret: "tme-secret" });
  await setWorkspaceActiveSupplierProvider({ workspaceId, provider: "tme" });

  /** What the dialog shows for the field: each value with the option picked for it. */
  const openDialog = async () => {
    const workspaceSlug = ws.workspace.slug;
    const lookup = await ws.asScreenUser(() =>
      getSupplierPartAttributesForWorkspace({ workspaceSlug, catalogNumber: "LCD-1" })
    );
    assert.ok(lookup.ok && lookup.sourceAttributes);
    const sourceAttributes = lookup.sourceAttributes.map((entry) => ({
      sourceAttribute: entry.name,
      sourceValue: entry.value,
      sourceUnit: entry.unit,
      sourceFurtherValues: entry.furtherValues
    }));
    const result = await ws.asScreenUser(() =>
      getSupplierMatchingSuggestionsForWorkspace({
        workspaceSlug,
        provider: "tme",
        sourceCategory: "Displays",
        sourceAttributes,
        targetCategoryId: categoryId
      })
    );
    assert.ok(result.ok);
    const [row] = result.payload.attributeRows;

    return readSupplierChoice({ ...attribute, allowsSeveralOptions }, row).map(
      (choice) => [choice.sourceValue, choice.option?.label ?? null] as const
    );
  };
  /** The dialog saved with an option for each of the field's values, as `picks` names them. */
  const saveDialog = async (catalogNumber: string, picks: Record<string, string>) => {
    const result = await ws.screenCreate(catalogNumber, {
      primaryCategoryId: categoryId,
      [`attributeValue:${attribute.id}`]: Object.values(picks),
      supplierMatchingPayload: JSON.stringify({
        mode: "create-from-suggestion",
        provider: "tme",
        sourceCategoryKey: "displays",
        sourceManufacturerKey: "ea",
        targetCategoryId: categoryId,
        attributeMappings: [{ sourceAttributeKey: "interface::", targetAttributeId: attribute.id }],
        valueMappings: Object.entries(picks)
          .filter(([sourceValue, picked]) => sourceValue !== picked)
          .map(([sourceValue, picked]) => ({
            sourceAttributeKey: "interface::",
            sourceValue,
            targetOptionId: option(picked).id
          }))
      })
    });
    assert.ok(result.ok, JSON.stringify(result));
  };
  const fromSupplier = (partCatalogNumber: string, args: Record<string, unknown> = {}) =>
    withMcp(ws.token, async (call) => {
      const { data, error } = await call("create_part_from_supplier", {
        catalogNumber: "LCD-1",
        partCatalogNumber,
        unitId: ws.unitId,
        ...args
      });
      assert.equal(error, undefined);
      const { part, warnings } = data as FromSupplier;
      return { value: part.attributeValues[attribute.id], warnings };
    });
  const shown = async (catalogNumber: string) => {
    const [part] = (await ws.screenList({ searchQuery: catalogNumber })).items;
    return part.attributeValues.find(({ attributeId }) => attributeId === attribute.id)?.displayValue ?? null;
  };
  const remembered = async () =>
    (
      await prisma.supplierValueMappingStat.findMany({
        where: { workspaceId },
        orderBy: { sourceValueKey: "asc" },
        select: { sourceValueKey: true, score: true, targetOption: { select: { label: true } } }
      })
    ).map((row) => [row.sourceValueKey, row.targetOption.label, row.score]);
  const unknown = (value: string) => ({ reason: "invalid-value", source: "Interface", value, attributeId: attribute.id });

  return { ...ws, workspaceId, categoryId, attribute, option, openDialog, saveDialog, fromSupplier, shown, remembered, unknown };
}

describe("several values of one supplier field (#763)", () => {
  test("a value taught in the dialog for one combination works in every other", async () => {
    const ws = await setUp("values-taught");

    interfaceValues = ["8bit BUS", "I2C", "SPI"];
    assert.deepEqual(await ws.openDialog(), [["8bit BUS", null], ["I2C", "I2C"], ["SPI", "SPI"]]);
    await ws.saveDialog("DOGM204", { "8bit BUS": "Parallel", I2C: "I2C", SPI: "SPI" });
    assert.equal(await ws.shown("DOGM204"), "I2C, SPI, Parallel");
    assert.deepEqual(await ws.remembered(), [["8bit bus", "Parallel", 1]], "a value with its own option is not remembered");

    interfaceValues = ["UART", "8bit BUS"];
    assert.deepEqual(await ws.openDialog(), [["UART", "UART"], ["8bit BUS", "Parallel"]]);
    assert.deepEqual(await ws.fromSupplier("OTHER"), { value: ["UART", "Parallel"], warnings: [] });
    assert.equal(await ws.shown("OTHER"), "UART, Parallel");
    assert.deepEqual(await ws.remembered(), [["8bit bus", "Parallel", 2]]);

    // Over the API, the suggestions name what is remembered for each value.
    await withMcp(ws.token, async (call) => {
      const { data, error } = await call("get_supplier_matching_suggestions", {
        provider: "tme",
        sourceCategory: "Displays",
        sourceAttributes: [{ name: "Interface", value: "UART, 8bit BUS", unit: null }],
        targetCategoryId: ws.categoryId
      });
      assert.equal(error, undefined);
      const [row] = (data as { attributeRows: { rememberedOptions: unknown[]; valueParts: unknown[] }[] }).attributeRows;
      const parallel = { attributeId: ws.attribute.id, optionId: ws.option("Parallel").id, label: "Parallel" };
      assert.deepEqual([row.rememberedOptions, row.valueParts], [
        [],
        [
          { sourceValue: "UART", rememberedOptions: [] },
          { sourceValue: "8bit BUS", rememberedOptions: [parallel] }
        ]
      ]);
    });

    // Forget, for the one value.
    const forgotten = await ws.asScreenUser(() =>
      forgetSupplierMatchingForWorkspace({
        workspaceSlug: ws.workspace.slug,
        provider: "tme",
        sourceCategoryKey: "displays",
        sourceAttributeKey: "interface::",
        sourceValue: "8bit BUS",
        targetAttributeId: ws.attribute.id
      })
    );
    assert.ok(forgotten.ok);
    assert.deepEqual(await ws.openDialog(), [["UART", "UART"], ["8bit BUS", null]]);
  });

  test("an unknown value is named and the known ones are filled in, also in a batch", async () => {
    const ws = await setUp("values-unknown");

    interfaceValues = ["I2C", "SPI"];
    await ws.saveDialog("TAUGHT", { I2C: "I2C", SPI: "SPI" });
    assert.deepEqual(await ws.fromSupplier("DOGS164"), { value: ["I2C", "SPI"], warnings: [] });

    interfaceValues = ["8bit BUS", "I2C", "SPI"];
    assert.deepEqual(await ws.fromSupplier("DOGM204"), { value: ["I2C", "SPI"], warnings: [ws.unknown("8bit BUS")] });
    assert.equal(await ws.shown("DOGM204"), "I2C, SPI");

    interfaceValues = ["CAN", "8bit BUS"];
    assert.deepEqual(await ws.fromSupplier("NOTHING"), {
      value: undefined,
      warnings: [ws.unknown("CAN"), ws.unknown("8bit BUS")]
    });
    assert.deepEqual(await ws.remembered(), []);

    interfaceValues = ["SPI", "8bit BUS", "UART"];
    await withMcp(ws.token, async (call) => {
      const { data, error } = await call("create_parts", {
        items: [{ fromSupplier: true, catalogNumber: "LCD-1", partCatalogNumber: "BATCH", unitId: ws.unitId }]
      });
      assert.equal(error, undefined);
      const { results } = data as { results: { ok: boolean; warnings: unknown }[] };
      assert.deepEqual([results[0].ok, results[0].warnings], [true, [ws.unknown("8bit BUS")]]);
    });
    assert.equal(await ws.shown("BATCH"), "SPI, UART");
  });

  test("values after the fifth are filled in, and one attribute's text keeps the first five", async () => {
    const ws = await setUp("values-many");

    interfaceValues = ["I2C"];
    await ws.saveDialog("TAUGHT", { I2C: "I2C" });
    interfaceValues = ["CAN", "LIN", "I2S", "USB", "I2C", "SPI", "UART"];

    const { value, warnings } = await ws.fromSupplier("MANY");
    assert.deepEqual(value, ["I2C", "SPI", "UART"]);
    assert.deepEqual(warnings.map((warning) => warning.value), ["CAN", "LIN", "I2S", "USB"]);
    assert.deepEqual((await ws.openDialog()).slice(-2), [["SPI", "SPI"], ["UART", "UART"]]);

    await withMcp(ws.token, async (call) => {
      const { data } = await call("get_supplier_part_attributes", { catalogNumber: "LCD-1" });
      assert.deepEqual((data as { sourceAttributes: unknown[] }).sourceAttributes, [
        { name: "Interface", value: "CAN, LIN, I2S, USB, I2C", unit: null, furtherValues: ["SPI", "UART"] }
      ]);
    });
  });

  test("a field that is divided under names of its own is not divided again (#761)", async () => {
    const ws = await setUp("values-divided");

    interfaceValues = ["224B SRAM"];
    await ws.saveDialog("TAUGHT", { "224B SRAM": "UART" });
    interfaceValues = ["224B SRAM", "3500B FLASH"];
    assert.deepEqual(await ws.openDialog(), [["224B SRAM, 3500B FLASH", null]]);
    assert.deepEqual((await ws.fromSupplier("MEMORY")).warnings[0], ws.unknown("224B SRAM, 3500B FLASH"));
  });

  test("an option remembered for the whole text is used until it is forgotten", async () => {
    const ws = await setUp("values-whole", false);

    interfaceValues = ["I2C", "SPI"];
    await ws.saveDialog("OLD", { "I2C, SPI": "I2C / SPI" });
    await updateAttribute({
      workspaceId: ws.workspaceId,
      attributeId: ws.attribute.id,
      name: "Interface",
      type: "CHOICE",
      allowsSeveralOptions: true
    });
    assert.deepEqual(await ws.fromSupplier("WHOLE"), { value: "I2C / SPI", warnings: [] });

    await withMcp(ws.token, async (call) => {
      const { error } = await call("delete_supplier_matchings", {
        kind: "value",
        provider: "tme",
        sourceKey: "interface::",
        sourceValue: "I2C, SPI"
      });
      assert.equal(error, undefined);
    });
    assert.deepEqual(await ws.fromSupplier("DIVIDED"), { value: ["I2C", "SPI"], warnings: [] });
  });

  test("an attribute with one option takes the whole text only, and TME is asked the same", async () => {
    const one = await setUp("values-one", false);
    const several = await setUp("values-several");

    for (const ws of [one, several]) {
      interfaceValues = ["SPI"];
      await ws.saveDialog("TAUGHT", { SPI: "SPI" });
    }

    interfaceValues = ["I2C", "SPI"];
    requests.length = 0;
    assert.deepEqual(await one.fromSupplier("PART"), { value: undefined, warnings: [one.unknown("I2C, SPI")] });
    assert.deepEqual(await one.openDialog(), [["I2C, SPI", null]]);
    const sent = requests.splice(0);

    assert.ok(sent.length > 0);
    assert.deepEqual((await several.fromSupplier("PART")).value, ["I2C", "SPI"]);
    await several.openDialog();
    assert.deepEqual(requests.splice(0), sent, "the setting changes nothing in what is sent to TME");
    assert.deepEqual(
      sent.map((request) => new URL(request.split(" ")[1]).pathname),
      ["/auth/token", "/products/search", "/auth/token", "/products/parameters", "/auth/token", "/products/parameters"]
    );
  });
});
