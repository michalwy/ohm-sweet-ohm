import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import {
  forgetSupplierMatchingForWorkspace,
  getSupplierMatchingSuggestionsForWorkspace
} from "../../src/server/integrations/matching";
import { setWorkspaceActiveSupplierProvider } from "../../src/server/integrations/providerSettings";
import { upsertWorkspaceTmeIntegration } from "../../src/server/integrations/tme";
import { attachOrOverrideCategoryAttribute, createAttribute } from "../../src/server/parts/attributeMutations";
import { createPartCategory } from "../../src/server/parts/categories";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture, withMcp } from "./partScreenFixture";

/**
 * Remembering which choice option a supplier's value means (#695): learned from the pick in the
 * add-part dialog, used for the next parts in every category, and managed through the API. TME is a
 * stub of `fetch`.
 */

const realFetch = globalThis.fetch;
const requests: string[] = [];
let parameters: Array<{ name: string; values: Array<{ value: string }> }> = [];

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = new URL(url).pathname;
    const answers: Record<string, unknown> = {
      "/auth/token": { access_token: "tme-access-token" },
      "/products/categories/list": { status: "OK", data: { elements: [{ id: 1, parent_id: null, name: "Capacitors" }] } },
      "/products/search": {
        status: "OK",
        data: {
          products: { elements: [{ symbol: "CAP-1", producer: "KEMET", description: "Capacitor", category: { id: 1 } }] },
          parameters: { elements: [] },
          counters: { total: 1 }
        }
      },
      "/products/parameters": {
        status: "OK",
        data: { elements: [{ symbol: "CAP-1", parameters: { elements: parameters } }] }
      }
    };

    requests.push(url);

    return new Response(JSON.stringify(answers[path] ?? {}), {
      status: path in answers ? 200 : 500,
      headers: { "content-type": "application/json" }
    });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

const DIELECTRIC = { sourceAttributeKey: "dielectric::", sourceValue: "C0G (NP0)" };

async function createCapacitorWorkspace(label: string) {
  const ws = await createPartScreenFixture(label);
  const workspaceId = ws.workspace.id;
  const category = async (name: string) =>
    (await createPartCategory({ workspaceId, parentId: null, name, isAssignable: true })).id;
  const [mlcc, film] = [await category("MLCC"), await category("Film")];
  const choice = async (name: string, labels: string[], categoryIds = [mlcc, film]) => {
    const attribute = await createAttribute({
      workspaceId,
      name,
      type: "CHOICE",
      choiceOptions: labels.map((optionLabel, sortOrder) => ({ label: optionLabel, sortOrder }))
    });
    const options = await prisma.attributeChoiceOption.findMany({ where: { attributeId: attribute.id } });

    for (const categoryId of categoryIds) {
      await attachOrOverrideCategoryAttribute({
        workspaceId,
        categoryId,
        attributeId: attribute.id,
        sortOrder: 0,
        defaultValue: null,
        isPrimary: false
      });
    }

    return { id: attribute.id, option: (text: string) => options.find((option) => option.label === text)!.id };
  };
  const dielectric = await choice("Dielectric", ["C0G", "X7R"]);

  await upsertWorkspaceTmeIntegration({ workspaceId, clientId: "tme-client", clientSecret: "tme-secret" });
  await setWorkspaceActiveSupplierProvider({ workspaceId, provider: "tme" });

  /** The add-part dialog saved after a pick in its matching step. */
  const saveDialog = async (
    catalogNumber: string,
    input: { picked: string; saved?: string; categoryId?: string; sourceValue?: string }
  ) => {
    const categoryId = input.categoryId ?? mlcc;
    const result = await ws.screenCreate(catalogNumber, {
      primaryCategoryId: categoryId,
      [`attributeValue:${dielectric.id}`]: input.saved ?? input.picked,
      supplierMatchingPayload: JSON.stringify({
        mode: "create-from-suggestion",
        provider: "tme",
        sourceCategoryKey: "capacitors",
        sourceManufacturerKey: "kemet",
        targetCategoryId: categoryId,
        attributeMappings: [{ sourceAttributeKey: "dielectric::", targetAttributeId: dielectric.id }],
        valueMappings: [
          { ...DIELECTRIC, sourceValue: input.sourceValue ?? DIELECTRIC.sourceValue, targetOptionId: dielectric.option(input.picked) }
        ]
      })
    });

    assert.ok(result.ok, JSON.stringify(result));
  };
  const suggest = async (sourceValue: string, targetCategoryId: string | null = mlcc) => {
    const result = await ws.asScreenUser(() =>
      getSupplierMatchingSuggestionsForWorkspace({
        workspaceSlug: ws.workspace.slug,
        provider: "tme",
        sourceCategory: "Capacitors",
        sourceAttributes: [{ sourceAttribute: "Dielectric", sourceValue }],
        targetCategoryId
      })
    );

    assert.ok(result.ok);
    return result.payload.attributeRows[0].rememberedOptions.map((option) => option.label);
  };
  const stored = () =>
    prisma.supplierValueMappingStat.findMany({
      where: { workspaceId },
      orderBy: [{ sourceValueKey: "asc" }, { score: "desc" }],
      select: { sourceValueKey: true, score: true, targetOption: { select: { label: true } } }
    });
  const rows = async () => (await stored()).map((row) => [row.sourceValueKey, row.targetOption.label, row.score]);

  return { ...ws, workspaceId, mlcc, film, dielectric, choice, saveDialog, suggest, rows };
}

type FromSupplier = {
  partId: string | null;
  part: { attributeValues: Record<string, string> };
  warnings: Array<{ reason: string; source: string }>;
};

describe("a supplier value remembered as a choice option (#695)", () => {
  test("is learned from the pick in the dialog and proposed next time, in every category", async () => {
    const ws = await createCapacitorWorkspace("value-learn");

    assert.deepEqual(await ws.suggest("C0G (NP0)"), []);

    await ws.saveDialog("LEARN-1", { picked: "C0G" });

    assert.deepEqual(await ws.rows(), [["c0g (np0)", "C0G", 1]]);
    assert.deepEqual(await ws.suggest(" c0g  (NP0) "), ["C0G"], "letter case and spaces are ignored");
    assert.deepEqual(await ws.suggest("C0G (NP0)", ws.film), ["C0G"]);
    assert.deepEqual(await ws.suggest("C0G (NP0)", null), ["C0G"]);
    assert.deepEqual(await ws.suggest("X8R"), [], "an unknown value is not guessed");

    // The most accepted option is proposed, and of two accepted as often the one used last.
    await ws.saveDialog("LEARN-2", { picked: "X7R" });
    assert.deepEqual(await ws.suggest("C0G (NP0)"), ["X7R"]);
    await ws.saveDialog("LEARN-3", { picked: "C0G" });
    await ws.saveDialog("LEARN-4", { picked: "C0G" });
    await ws.saveDialog("LEARN-5", { picked: "X7R" });
    assert.deepEqual(await ws.suggest("C0G (NP0)"), ["C0G"]);
  });

  test("is not learned from a pick changed before saving, a value with its own option, or a refused payload", async () => {
    const ws = await createCapacitorWorkspace("value-not-learned");

    await ws.saveDialog("CHANGED", { picked: "C0G", saved: "X7R" });
    await ws.saveDialog("SAME-TEXT", { picked: "X7R", sourceValue: "c0g" });
    await ws.saveDialog("TOO-LONG", { picked: "C0G", sourceValue: "x".repeat(501) });

    // A payload from a page opened before this change, and one that is not what the dialog sends.
    for (const [index, valueMappings] of [undefined, "C0G", [null, { sourceAttributeKey: 1 }]].entries()) {
      const result = await ws.screenCreate(`OLD-PAGE-${index}`, {
        supplierMatchingPayload: JSON.stringify({
          mode: "create-from-suggestion",
          provider: "tme",
          sourceCategoryKey: "capacitors",
          sourceManufacturerKey: "kemet",
          targetCategoryId: null,
          attributeMappings: [],
          valueMappings
        })
      });

      assert.ok(result.ok);
    }

    assert.deepEqual(await ws.rows(), []);
  });

  test("fills the attribute in create_part_from_supplier and create_parts; an option with the value's text wins", async () => {
    const ws = await createCapacitorWorkspace("value-use");

    await ws.saveDialog("TAUGHT", { picked: "C0G" });

    await withMcp(ws.token, async (call) => {
      const create = async (partCatalogNumber: string, args: Record<string, unknown> = {}) => {
        const { data, error } = await call("create_part_from_supplier", {
          catalogNumber: "CAP-1",
          partCatalogNumber,
          unitId: ws.unitId,
          ...args
        });

        assert.equal(error, undefined);
        return data as FromSupplier;
      };

      requests.length = 0;
      parameters = [{ name: "Dielectric", values: [{ value: "X8R" }] }];

      const unknown = await create("UNKNOWN");
      const sent = requests.splice(0).filter((url) => !url.includes("/categories/list"));

      assert.deepEqual(unknown.part.attributeValues, {});
      assert.deepEqual(unknown.warnings, [
        { reason: "invalid-value", source: "Dielectric", value: "X8R", attributeId: ws.dielectric.id }
      ]);

      parameters = [{ name: "Dielectric", values: [{ value: "C0G (NP0)" }] }];

      const dry = await create("KNOWN", { dryRun: true });

      assert.deepEqual(requests.splice(0), sent, "what is sent to TME does not change");
      assert.deepEqual(dry.part.attributeValues, { [ws.dielectric.id]: "C0G" });
      assert.deepEqual(dry.warnings, []);
      assert.deepEqual(await ws.rows(), [["c0g (np0)", "C0G", 1]], "a dry run records nothing");

      const created = await create("KNOWN");
      const [value] = await prisma.partAttributeValue.findMany({ where: { partId: created.partId ?? "" } });

      assert.equal(value.choiceOptionId, ws.dielectric.option("C0G"));
      assert.deepEqual(await ws.rows(), [["c0g (np0)", "C0G", 2]]);

      // The caller's own value wins, and is no acceptance of the remembered one.
      const overridden = await create("OVERRIDDEN", { attributeValues: { [ws.dielectric.id]: "X7R" } });

      assert.deepEqual(overridden.part.attributeValues, { [ws.dielectric.id]: "X7R" });
      await create("NOT-RECORDED", { recordMatching: false });
      assert.deepEqual(await ws.rows(), [["c0g (np0)", "C0G", 2]]);

      const batch = await call("create_parts", {
        items: ["BATCH-1", "BATCH-2"].map((partCatalogNumber) => ({
          fromSupplier: true,
          catalogNumber: "CAP-1",
          partCatalogNumber,
          unitId: ws.unitId,
          primaryCategoryId: ws.mlcc
        }))
      });

      assert.equal((batch.data as { created: number }).created, 2);
      assert.deepEqual(await ws.rows(), [["c0g (np0)", "C0G", 4]]);

      // An option added later with the value's own text is taken from then on.
      const added = await call("create_attribute_choice_option", {
        attributeId: ws.dielectric.id,
        label: "C0G (NP0)",
        sortOrder: 2
      });

      assert.equal(added.error, undefined);
      assert.deepEqual(await ws.suggest("C0G (NP0)"), []);

      const same = await create("SAME-TEXT");

      assert.deepEqual(same.part.attributeValues, { [ws.dielectric.id]: "C0G (NP0)" });
      assert.deepEqual(await ws.rows(), [["c0g (np0)", "C0G", 4]]);
    });
  });

  test("is listed, saved and deleted over the API, and learned by create_part", async () => {
    const ws = await createCapacitorWorkspace("value-manage");
    const other = await createCapacitorWorkspace("value-manage-other");
    const kind = await ws.choice("Kind", ["Aluminum Electrolytic", "Class 1"]);

    await withMcp(ws.token, async (call) => {
      const save = (valueMappings: Array<Record<string, string>>) =>
        call("save_supplier_matching", {
          provider: "tme",
          sourceCategoryKey: "",
          targetCategoryId: null,
          attributeMappings: [],
          valueMappings
        });
      const list = async (args: Record<string, unknown> = {}) =>
        (
          (await call("list_supplier_matchings", { kind: "value", ...args })).data as {
            items: Array<Record<string, unknown>>;
          }
        ).items;
      const remove = async (args: Record<string, unknown>) =>
        (await call("delete_supplier_matchings", { kind: "value", provider: "tme", ...args })).data;

      const saved = await save([
        { sourceAttributeKey: "Dielectric", sourceValue: "C0G (NP0)", targetOptionId: ws.dielectric.option("X7R") },
        { sourceAttributeKey: "Dielectric", sourceValue: "C0G (NP0)", targetOptionId: kind.option("Class 1") },
        { sourceAttributeKey: "Kind", sourceValue: "electrolytic", targetOptionId: kind.option("Aluminum Electrolytic") }
      ]);

      assert.deepEqual(saved.data, { saved: 3, removed: 0 });

      // A correction replaces the option of the same attribute only.
      const corrected = await save([
        { sourceAttributeKey: "dielectric::", sourceValue: "c0g (np0)", targetOptionId: ws.dielectric.option("C0G") }
      ]);

      assert.deepEqual(corrected.data, { saved: 1, removed: 1 });
      assert.deepEqual(
        (await list()).map((row) => [row.sourceKey, row.sourceAttributeKey, row.sourceValue, row.targetName, row.timesAccepted]),
        [
          ["dielectric::", "dielectric::", "c0g (np0)", "Dielectric: C0G", 0],
          ["dielectric::", "dielectric::", "c0g (np0)", "Kind: Class 1", 0],
          ["kind::", "kind::", "electrolytic", "Kind: Aluminum Electrolytic", 0]
        ]
      );
      assert.equal((await list({ provider: "digikey" })).length, 0);

      const suggestions = await call("get_supplier_matching_suggestions", {
        provider: "tme",
        sourceCategory: "Anything",
        sourceAttributes: [{ name: "Kind", value: "Electrolytic", unit: null }]
      });

      assert.deepEqual(
        (suggestions.data as { attributeRows: Array<{ rememberedOptions: unknown }> }).attributeRows[0].rememberedOptions,
        [{ attributeId: kind.id, optionId: kind.option("Aluminum Electrolytic"), label: "Aluminum Electrolytic" }]
      );

      // Another workspace's option cannot be named, by either tool, and nothing is saved.
      const foreign = { sourceAttributeKey: "Kind", sourceValue: "film", targetOptionId: other.dielectric.option("C0G") };

      assert.equal((await save([foreign])).error, "choice-option-not-found");

      const part = {
        catalogNumber: "API-1",
        manufacturerName: "KEMET",
        unitId: ws.unitId,
        primaryCategoryId: ws.mlcc,
        attributeValues: { [ws.dielectric.id]: "X7R" }
      };
      const matching = {
        provider: "tme",
        sourceCategoryKey: "capacitors",
        sourceManufacturerKey: "kemet",
        targetCategoryId: ws.mlcc,
        attributeMappings: []
      };

      assert.equal(
        (await call("create_part", { ...part, supplierMatching: { ...matching, valueMappings: [foreign] } })).error,
        "choice-option-not-found"
      );
      assert.equal(await prisma.part.count({ where: { workspaceId: ws.workspaceId } }), 0);

      const learned = await call("create_part", {
        ...part,
        supplierMatching: {
          ...matching,
          valueMappings: [
            { sourceAttributeKey: "dielectric::", sourceValue: "2X1", targetOptionId: ws.dielectric.option("X7R") }
          ]
        }
      });

      assert.equal(learned.error, undefined);
      assert.deepEqual(await ws.suggest("2X1"), ["X7R"]);
      assert.equal((await list()).length, 4);

      // Deleting a supplier category's whole matching leaves the values, which belong to no category.
      await call("delete_supplier_matchings", { kind: "all", provider: "tme", sourceKey: "capacitors" });
      assert.equal((await list()).length, 4);

      assert.deepEqual(await remove({ sourceKey: "Dielectric", sourceValue: "2x1" }), { deleted: 1 });
      assert.deepEqual(await remove({ sourceKey: "dielectric::" }), { deleted: 2 });
      assert.equal((await list()).length, 1);
    });

    assert.deepEqual(await other.rows(), []);
  });

  test("the dialog's Forget removes one attribute's option; deleting the option or the attribute removes it too", async () => {
    const ws = await createCapacitorWorkspace("value-forget");
    const kind = await ws.choice("Kind", ["Class 1"], []);

    await withMcp(ws.token, async (call) => {
      const teach = async () => {
        const { error } = await call("save_supplier_matching", {
          provider: "tme",
          sourceCategoryKey: "capacitors",
          targetCategoryId: ws.mlcc,
          attributeMappings: [{ sourceAttributeKey: "Dielectric", targetAttributeId: ws.dielectric.id }],
          valueMappings: [
            { ...DIELECTRIC, targetOptionId: ws.dielectric.option("C0G") },
            { ...DIELECTRIC, targetOptionId: kind.option("Class 1") }
          ]
        });

        assert.equal(error, undefined);
      };

      await teach();

      const forgotten = await ws.asScreenUser(() =>
        forgetSupplierMatchingForWorkspace({
          workspaceSlug: ws.workspace.slug,
          provider: "tme",
          sourceCategoryKey: "capacitors",
          ...DIELECTRIC,
          targetAttributeId: ws.dielectric.id
        })
      );

      assert.deepEqual(forgotten, { ok: true, deleted: 1 });
      assert.deepEqual(await ws.rows(), [["c0g (np0)", "Class 1", 0]]);
      assert.equal(
        await prisma.supplierAttributeMappingStat.count({ where: { workspaceId: ws.workspaceId } }),
        1,
        "the attribute's own matching stays"
      );

      await teach();

      const deletedOption = await call("delete_attribute_choice_option", {
        optionId: ws.dielectric.option("C0G")
      });

      assert.equal(deletedOption.error, undefined);
      assert.deepEqual(await ws.rows(), [["c0g (np0)", "Class 1", 0]]);

      assert.equal((await call("delete_attribute", { attributeId: kind.id })).error, undefined);
      assert.deepEqual(await ws.rows(), []);
    });
  });
});
