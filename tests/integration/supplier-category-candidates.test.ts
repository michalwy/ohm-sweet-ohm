import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { POST as fromSupplier } from "../../src/app/api/v1/parts/from-supplier/route";
import {
  forgetSupplierMatchingForWorkspace,
  getSupplierMatchingSuggestionsForWorkspace
} from "../../src/server/integrations/matching";
import { setWorkspaceActiveSupplierProvider } from "../../src/server/integrations/providerSettings";
import { upsertWorkspaceTmeIntegration } from "../../src/server/integrations/tme";
import { attachOrOverrideCategoryAttribute, createAttribute } from "../../src/server/parts/attributeMutations";
import { createPartCategory } from "../../src/server/parts/categories";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture, partRequest, withMcp } from "./partScreenFixture";

/**
 * One supplier category with several workspace categories (#765): the last used one is proposed with
 * the others beside it, and a part created through the API without a category is refused. TME is a
 * stub of `fetch` that records every request.
 */

const SOURCE_CATEGORY = "THT universal diodes";
const SOURCE_KEY = "tht universal diodes";
const SYMBOLS = ["1N4001", "1N4148", "1N5819"];

const realFetch = globalThis.fetch;
const requests: string[] = [];

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const symbol = url.searchParams.get("phrase") ?? url.searchParams.getAll("symbols[]")[0];
    const answers: Record<string, unknown> = {
      "/auth/token": { access_token: "tme-access-token" },
      "/products/categories/list": {
        status: "OK",
        data: { elements: [{ id: 1, parent_id: null, name: SOURCE_CATEGORY }] }
      },
      "/products/search": {
        status: "OK",
        data: {
          products: {
            elements: SYMBOLS.filter((known) => known === symbol).map((known) => ({
              symbol: known,
              producer: "DC COMPONENTS",
              description: "Diode",
              category: { id: 1 }
            }))
          },
          parameters: { elements: [] },
          counters: { total: 1 }
        }
      },
      "/products/parameters": {
        status: "OK",
        data: {
          elements: [{ symbol, parameters: { elements: [{ name: "Case", values: [{ value: "DO41" }] }] } }]
        }
      }
    };

    requests.push(url.href);

    return new Response(JSON.stringify(answers[url.pathname] ?? {}), {
      status: url.pathname in answers ? 200 : 500,
      headers: { "content-type": "application/json" }
    });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

type Provider = "tme" | "digikey";
type Candidate = { id: string; path: string; timesAccepted: number; lastUsedAt: string | null };
type FromSupplier = {
  partId: string | null;
  part: { primaryCategoryId: string | null; attributeValues: Record<string, string> };
  warnings: Array<{ reason: string }>;
  error?: { code: string; details?: Record<string, string> };
};

async function createDiodeWorkspace(label: string) {
  const ws = await createPartScreenFixture(label);
  const workspaceId = ws.workspace.id;
  const category = async (name: string, parentId: string | null = null) =>
    (await createPartCategory({ workspaceId, parentId, name, isAssignable: true })).id;
  const diodes = await category("Diodes");
  const rectifiers = await category("Rectifiers", diodes);
  const switching = await category("Switching", diodes);
  const text = async (name: string, categoryId: string) => {
    const attribute = await createAttribute({ workspaceId, name, type: "TEXT" });

    await attachOrOverrideCategoryAttribute({
      workspaceId,
      categoryId,
      attributeId: attribute.id,
      sortOrder: 0,
      defaultValue: null,
      isPrimary: false
    });

    return attribute.id;
  };
  const body = await text("Body", rectifiers);
  const packageId = await text("Package", switching);

  await upsertWorkspaceTmeIntegration({ workspaceId, clientId: "tme-client", clientSecret: "tme-secret" });
  await setWorkspaceActiveSupplierProvider({ workspaceId, provider: "tme" });

  /** A row as releases before #765 stored it: the count of uses and the day of the last one. */
  const store = (targetCategoryId: string, score: number, day: number, provider: Provider = "tme") =>
    prisma.supplierCategoryMappingStat.create({
      data: {
        workspaceId,
        provider,
        sourceCategoryKey: SOURCE_KEY,
        targetCategoryId,
        score,
        lastUsedAt: new Date(Date.UTC(2026, 10, day))
      }
    });
  const mapCase = (targetCategoryId: string, targetAttributeId: string) =>
    prisma.supplierAttributeMappingStat.create({
      data: {
        workspaceId,
        provider: "tme",
        sourceCategoryKey: SOURCE_KEY,
        targetCategoryScopeKey: targetCategoryId,
        sourceAttributeKey: "case::",
        targetAttributeId,
        score: 1
      }
    });
  /** What the matching dialog asks for. */
  const suggest = async (targetCategoryId: string | null = null, provider: Provider = "tme") => {
    const result = await ws.asScreenUser(() =>
      getSupplierMatchingSuggestionsForWorkspace({
        workspaceSlug: ws.workspace.slug,
        provider,
        sourceCategory: SOURCE_CATEGORY,
        sourceAttributes: [{ sourceAttribute: "Case", sourceValue: "DO41" }],
        targetCategoryId
      })
    );

    assert.ok(result.ok);
    return result.payload;
  };
  const candidateIds = async () => (await suggest()).categoryCandidates.map((candidate) => candidate.id);
  const stored = async () =>
    (
      await prisma.supplierCategoryMappingStat.findMany({
        where: { workspaceId },
        select: { targetCategoryId: true, score: true }
      })
    )
      .map((row) => [row.targetCategoryId, row.score] as const)
      .sort((left, right) => left[0].localeCompare(right[0]));
  const create = async (catalogNumber: string, input: Record<string, unknown> = {}) => {
    requests.length = 0;

    const response = await fromSupplier(
      partRequest("/parts/from-supplier", ws.token, "POST", { catalogNumber, unitId: ws.unitId, ...input })
    );

    return {
      status: response.status,
      body: (await response.json()) as FromSupplier,
      // The access token and the category list may be cached, so only the product requests count.
      requests: requests.filter((url) => /\/products\/(search|parameters|data)/.test(url))
    };
  };
  const partCount = () => prisma.part.count({ where: { workspaceId } });

  return {
    ...ws,
    workspaceId,
    diodes,
    rectifiers,
    switching,
    body,
    packageId,
    category,
    store,
    mapCase,
    suggest,
    candidateIds,
    stored,
    create,
    partCount
  };
}

const sorted = (rows: Array<readonly [string, number]>) =>
  [...rows].sort((left, right) => left[0].localeCompare(right[0]));

describe("the workspace categories of a supplier category (#765)", () => {
  test("none, one and several, stored before the change, the last used first", async () => {
    const ws = await createDiodeWorkspace("candidates-order");
    const none = await ws.suggest();

    assert.deepEqual(
      [none.suggestedTargetCategoryId, none.categoryCandidates, none.categoryUnavailable],
      [null, [], false]
    );

    await ws.store(ws.rectifiers, 10, 1);

    const one = await ws.suggest();
    const rectifiers: Candidate = {
      id: ws.rectifiers,
      path: "Diodes » Rectifiers",
      timesAccepted: 10,
      lastUsedAt: "2026-11-01T00:00:00.000Z"
    };

    assert.equal(one.suggestedTargetCategoryId, ws.rectifiers);
    assert.deepEqual(one.categoryCandidates, [rectifiers]);

    await ws.store(ws.switching, 1, 2);

    const several = await ws.suggest();
    const expected = [
      { id: ws.switching, path: "Diodes » Switching", timesAccepted: 1, lastUsedAt: "2026-11-02T00:00:00.000Z" },
      rectifiers
    ];

    assert.equal(several.suggestedTargetCategoryId, ws.switching, "last used, though the other was used more");
    assert.deepEqual(several.categoryCandidates, expected);

    // The MCP tool answers the same.
    await withMcp(ws.token, async (call) => {
      const { data } = await call("get_supplier_matching_suggestions", {
        provider: "tme",
        sourceCategory: SOURCE_CATEGORY,
        sourceAttributes: []
      });
      const answer = data as Record<string, unknown>;

      assert.equal(answer.suggestedTargetCategoryId, ws.switching);
      assert.deepEqual(answer.categoryCandidates, expected);
      assert.equal("categoryUnavailable" in answer, false);
    });
  });

  test("belong to one supplier and one workspace", async () => {
    const ws = await createDiodeWorkspace("candidates-supplier");
    const other = await createDiodeWorkspace("candidates-other");

    await ws.store(ws.rectifiers, 1, 1);
    await ws.store(ws.switching, 1, 2, "digikey");
    await other.store(other.rectifiers, 5, 3);
    await other.store(other.switching, 5, 4);
    // Even a row that names another workspace's category offers nothing of it.
    await ws.store(other.switching, 9, 9);

    assert.deepEqual(await ws.candidateIds(), [ws.rectifiers]);
    assert.deepEqual(
      (await ws.suggest(null, "digikey")).categoryCandidates.map((candidate) => candidate.id),
      [ws.switching]
    );
    assert.deepEqual(await other.candidateIds(), [other.switching, other.rectifiers]);
  });

  test("a deleted category and one that cannot hold parts are no candidates", async () => {
    const ws = await createDiodeWorkspace("candidates-unavailable");
    const deleted = await ws.category("Deleted");

    await ws.store(ws.rectifiers, 1, 1);
    await ws.store(ws.switching, 1, 2);
    await ws.store(deleted, 1, 3);
    await prisma.partCategory.delete({ where: { id: deleted } });
    await prisma.partCategory.update({ where: { id: ws.switching }, data: { isAssignable: false } });

    assert.deepEqual(await ws.candidateIds(), [ws.rectifiers]);

    // One is left, so nothing is asked.
    const single = await ws.create("1N4001", { dryRun: true });

    assert.equal(single.status, 200, JSON.stringify(single.body));
    assert.equal(single.body.part.primaryCategoryId, ws.rectifiers);

    await prisma.partCategory.update({ where: { id: ws.rectifiers }, data: { isAssignable: false } });

    const none = await ws.suggest();

    assert.deepEqual([none.suggestedTargetCategoryId, none.categoryUnavailable], [null, true]);

    const unavailable = await ws.create("1N4001", { dryRun: true });

    assert.equal(unavailable.body.part.primaryCategoryId, null);
    assert.equal(unavailable.body.warnings[0].reason, "category-unavailable");
  });

  test("each brings its own attribute mappings", async () => {
    const ws = await createDiodeWorkspace("candidates-attributes");

    await ws.store(ws.rectifiers, 1, 1);
    await ws.store(ws.switching, 1, 2);
    await ws.mapCase(ws.rectifiers, ws.body);
    await ws.mapCase(ws.switching, ws.packageId);

    for (const [categoryId, attributeId] of [
      [ws.rectifiers, ws.body],
      [ws.switching, ws.packageId]
    ]) {
      const { attributeRows } = await ws.suggest(categoryId);
      const dry = await ws.create("1N4001", { primaryCategoryId: categoryId, dryRun: true });

      assert.equal(attributeRows[0].suggestedTargetAttributeId, attributeId);
      assert.deepEqual(dry.body.part.attributeValues, { [attributeId]: "DO41" });
    }
  });
});

describe("create_part_from_supplier with several categories (#765)", () => {
  test("creates nothing and names the candidates, unless the caller names the category", async () => {
    const ws = await createDiodeWorkspace("ambiguous-create");

    await ws.store(ws.rectifiers, 10, 1);

    const single = await ws.create("1N4001", { dryRun: true });

    assert.equal(single.status, 200, JSON.stringify(single.body));

    await ws.store(ws.switching, 1, 2);

    const before = await ws.stored();

    for (const dryRun of [true, false]) {
      const refused = await ws.create("1N4001", { dryRun });

      assert.equal(refused.status, 409);
      assert.equal(refused.body.error?.code, "ambiguous-category");
      assert.equal(refused.body.error?.details?.sourceCategory, SOURCE_CATEGORY);
      assert.equal(
        refused.body.error?.details?.categories,
        `Diodes » Switching (${ws.switching}); Diodes » Rectifiers (${ws.rectifiers})`
      );
      assert.match(refused.body.error?.details?.suggestion ?? "", /primaryCategoryId/);
      assert.equal(single.requests.length, 2);
      assert.deepEqual(refused.requests, single.requests, "TME is asked what it is asked for one category");
    }

    assert.equal(await ws.partCount(), 0);
    assert.deepEqual(await ws.stored(), before, "a refusal is no use");

    // A category that is given wins, also `null`.
    const uncategorized = await ws.create("1N4148", { primaryCategoryId: null });

    assert.equal(uncategorized.status, 200, JSON.stringify(uncategorized.body));
    assert.equal(uncategorized.body.part.primaryCategoryId, null);
    assert.deepEqual(await ws.stored(), before);

    const named = await ws.create("1N4001", { primaryCategoryId: ws.rectifiers });

    assert.equal(named.status, 200, JSON.stringify(named.body));
    assert.deepEqual(named.requests, single.requests);
    assert.equal(
      (await prisma.part.findUniqueOrThrow({ where: { id: named.body.partId ?? "" } })).primaryCategoryId,
      ws.rectifiers
    );
    assert.deepEqual(await ws.stored(), sorted([[ws.rectifiers, 11], [ws.switching, 1]]));
    assert.deepEqual(await ws.candidateIds(), [ws.rectifiers, ws.switching], "now the last used");
  });

  test("becomes ambiguous once a part was saved in a second category", async () => {
    const ws = await createDiodeWorkspace("ambiguous-learned");

    await ws.create("1N4001", { primaryCategoryId: ws.rectifiers });
    assert.equal((await ws.create("1N5819", { dryRun: true })).body.part.primaryCategoryId, ws.rectifiers);

    await ws.create("1N4148", { primaryCategoryId: ws.switching });
    assert.equal((await ws.create("1N5819", { dryRun: true })).body.error?.code, "ambiguous-category");
  });

  test("create_parts refuses only such items", async () => {
    const ws = await createDiodeWorkspace("ambiguous-batch");

    await ws.store(ws.rectifiers, 1, 1);
    await ws.store(ws.switching, 1, 2);

    await withMcp(ws.token, async (call) => {
      const { data } = await call("create_parts", {
        items: [
          { fromSupplier: true, catalogNumber: "1N4001", unitId: ws.unitId },
          { fromSupplier: true, catalogNumber: "1N4148", unitId: ws.unitId, primaryCategoryId: ws.switching },
          { catalogNumber: "BY-HAND", manufacturerName: "Acme", unitId: ws.unitId }
        ]
      });
      const { created, results } = data as {
        created: number;
        results: Array<{ ok: boolean; error?: { code: string; details?: Record<string, string> } }>;
      };

      assert.equal(created, 2);
      assert.deepEqual(results.map((result) => [result.ok, result.error?.code]), [
        [false, "ambiguous-category"],
        [true, undefined],
        [true, undefined]
      ]);
      assert.match(results[0].error?.details?.categories ?? "", new RegExp(ws.rectifiers));
    });

    assert.equal(await ws.partCount(), 2);
  });
});

describe("saving and forgetting one of several categories (#765)", () => {
  test("a save adds a category beside the stored ones or replaces them", async () => {
    const ws = await createDiodeWorkspace("candidates-save");

    await ws.store(ws.rectifiers, 3, 1);
    await withMcp(ws.token, async (call) => {
      const save = async (input: Record<string, unknown>) =>
        (
          await call("save_supplier_matching", {
            provider: "tme",
            sourceCategoryKey: SOURCE_CATEGORY,
            targetCategoryId: ws.switching,
            attributeMappings: [],
            ...input
          })
        ).data;

      assert.deepEqual(await save({ addCategory: true }), { saved: 1, removed: 0 });
      assert.deepEqual(await ws.stored(), sorted([[ws.rectifiers, 3], [ws.switching, 0]]));
      assert.deepEqual(
        (await ws.suggest()).categoryCandidates.map(({ id, lastUsedAt }) => [id, lastUsedAt]),
        [
          [ws.rectifiers, "2026-11-01T00:00:00.000Z"],
          [ws.switching, null]
        ],
        "one that was never used is not the last used"
      );
      assert.equal((await ws.create("1N4001", { dryRun: true })).body.error?.code, "ambiguous-category");

      assert.deepEqual(await save({ addCategory: true }), { saved: 1, removed: 0 });
      assert.deepEqual(await save({}), { saved: 1, removed: 1 });
      assert.deepEqual(await ws.stored(), [[ws.switching, 0]]);
    });
  });

  test("Forget removes one, keeps its attribute mappings, and ends the question", async () => {
    const ws = await createDiodeWorkspace("candidates-forget");
    const attributeMappings = () => prisma.supplierAttributeMappingStat.count({ where: { workspaceId: ws.workspaceId } });
    const forget = (scopeCategoryId?: string) =>
      ws.asScreenUser(() =>
        forgetSupplierMatchingForWorkspace({
          workspaceSlug: ws.workspace.slug,
          provider: "tme",
          sourceCategoryKey: SOURCE_KEY,
          scopeCategoryId
        })
      );

    await ws.store(ws.rectifiers, 1, 1);
    await ws.store(ws.switching, 1, 2);
    await ws.mapCase(ws.rectifiers, ws.body);
    await ws.mapCase(ws.switching, ws.packageId);

    assert.deepEqual(await forget(ws.switching), { ok: true, deleted: 1 });
    assert.deepEqual(await ws.stored(), [[ws.rectifiers, 1]]);
    assert.equal(await attributeMappings(), 2);
    assert.equal((await ws.create("1N4001", { dryRun: true })).body.part.primaryCategoryId, ws.rectifiers);

    // A page from before the change names no category: all go, as they did.
    await ws.store(ws.switching, 1, 2);
    assert.deepEqual(await forget(), { ok: true, deleted: 2 });
  });

  test("delete_supplier_matchings removes one category, one with its attributes, or all", async () => {
    const ws = await createDiodeWorkspace("candidates-delete");
    const third = await ws.category("Schottky", ws.diodes);

    await ws.store(ws.rectifiers, 1, 1);
    await ws.store(ws.switching, 1, 2);
    await ws.store(third, 1, 3);
    await ws.mapCase(ws.rectifiers, ws.body);
    await ws.mapCase(ws.switching, ws.packageId);

    await withMcp(ws.token, async (call) => {
      const remove = async (input: Record<string, unknown>) =>
        (await call("delete_supplier_matchings", { provider: "tme", sourceKey: SOURCE_CATEGORY, ...input })).data;

      assert.deepEqual(await remove({ kind: "category", scopeCategoryId: null }), { deleted: 0 });
      assert.deepEqual(await remove({ kind: "category", scopeCategoryId: third }), { deleted: 1 });
      assert.deepEqual(await ws.stored(), sorted([[ws.rectifiers, 1], [ws.switching, 1]]));
      assert.deepEqual(await remove({ kind: "all", scopeCategoryId: ws.switching }), { deleted: 2 });
      assert.deepEqual(await ws.stored(), [[ws.rectifiers, 1]]);
      assert.deepEqual(await remove({ kind: "all" }), { deleted: 2 });
      assert.deepEqual(await ws.stored(), []);
    });
  });
});
