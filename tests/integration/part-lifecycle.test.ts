// Before any module that loads Next.js: server actions need its request scope (isolation/requestScope.ts).
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { GET as listParts, POST as createPart } from "../../src/app/api/v1/parts/route";
import { GET as getPart, PATCH as updatePart } from "../../src/app/api/v1/parts/[id]/route";
import type { PartLifecycleStatus } from "../../src/lib/partLifecycle";
import { uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture, partRequest, withId, withMcp } from "./partScreenFixture";

/**
 * The lifecycle status of a part (#628, the owner's decision of 2026-12-25): one of a fixed list or
 * unknown, set and cleared by hand on the parts screen, over REST and over MCP; it filters the parts
 * list and blocks nothing.
 */

type Part = { id: string; catalogNumber: string; description: string | null; lifecycleStatus: PartLifecycleStatus | null };
type PartsPage = { items: Part[]; filteredCount: number };

const ids = (parts: { id: string }[]) => parts.map((part) => part.id).sort();

async function stored(id: string) {
  return (await prisma.part.findUniqueOrThrow({ where: { id } })).lifecycleStatus;
}

describe("a part's lifecycle status (#628)", () => {
  test("the part dialog sets, keeps and clears it", async () => {
    const { screenCreate, screenUpdate } = await createPartScreenFixture("lifecycle-screen");
    const created = await screenCreate(`LC-${uniqueSuffix()}`, { lifecycleStatus: "NRND" });
    assert.ok(created.ok);
    assert.equal(created.part.lifecycleStatus, "NRND");

    const changed = await screenUpdate(created.part, { lifecycleStatus: "OBSOLETE" });
    assert.ok(changed.ok);
    assert.equal(changed.part.lifecycleStatus, "OBSOLETE");

    // A form without the field leaves the status alone.
    const other = await screenUpdate(created.part, { description: "Changed" });
    assert.ok(other.ok);
    assert.equal(other.part.lifecycleStatus, "OBSOLETE");

    const refused = await screenUpdate(created.part, { lifecycleStatus: "RETIRED" });
    assert.ok(!refused.ok);
    assert.equal(refused.error, "invalid-lifecycle-status");
    assert.equal(await stored(created.part.id), "OBSOLETE");

    const cleared = await screenUpdate(created.part, { lifecycleStatus: "" });
    assert.ok(cleared.ok);
    assert.equal(cleared.part.lifecycleStatus, null);
    assert.equal(await stored(created.part.id), null);
  });

  test("REST sets, keeps and clears it, and refuses a status outside the list", async () => {
    const { token, unitId } = await createPartScreenFixture("lifecycle-rest");
    const response = await createPart(
      partRequest("/parts", token, "POST", {
        catalogNumber: `LC-${uniqueSuffix()}`,
        manufacturerName: "Acme",
        unitId,
        lifecycleStatus: "LAST_TIME_BUY"
      })
    );
    assert.equal(response.status, 200, await response.clone().text());
    const part = (await response.json()) as Part;
    assert.equal(part.lifecycleStatus, "LAST_TIME_BUY");

    async function patch(body: unknown) {
      return updatePart(partRequest(`/parts/${part.id}`, token, "PATCH", body), withId(part.id));
    }

    const kept = (await (await patch({ description: "Changed" })).json()) as Part;
    assert.deepEqual([kept.description, kept.lifecycleStatus], ["Changed", "LAST_TIME_BUY"]);

    const refused = await patch({ lifecycleStatus: "RETIRED" });
    assert.equal(refused.status, 400);
    assert.equal(await stored(part.id), "LAST_TIME_BUY");

    assert.equal(((await (await patch({ lifecycleStatus: null })).json()) as Part).lifecycleStatus, null);
    const read = await getPart(partRequest(`/parts/${part.id}`, token), withId(part.id));
    assert.equal(((await read.json()) as Part).lifecycleStatus, null);
  });

  test("the tools set, clear and filter by it", async () => {
    const { token, unitId } = await createPartScreenFixture("lifecycle-mcp");

    await withMcp(token, async (call) => {
      const created = await call("create_part", {
        catalogNumber: `LC-${uniqueSuffix()}`,
        manufacturerName: "Acme",
        unitId,
        lifecycleStatus: "ACTIVE"
      });
      const { id, lifecycleStatus } = created.data as Part;
      assert.equal(lifecycleStatus, "ACTIVE");

      const listed = async (filter: string) =>
        ids(((await call("list_parts", { lifecycleStatus: filter })).data as PartsPage).items);

      assert.deepEqual(await listed("ACTIVE"), [id]);
      assert.deepEqual(await listed("OBSOLETE"), []);

      const cleared = await call("update_part", { id, lifecycleStatus: null });
      assert.equal((cleared.data as Part).lifecycleStatus, null);
      assert.deepEqual(await listed("ACTIVE"), []);
      assert.deepEqual(await listed("__none__"), [id]);
    });
  });

  test("the list filters by one status or by unknown, on the screen and over REST; without the filter every part is listed", async () => {
    const { workspace, token, screenCreate, screenList } = await createPartScreenFixture("lifecycle-filter");
    const byStatus = new Map<string, string>();

    // A part saved without a status, like every part from before the status existed, is unknown.
    for (const status of ["", "ACTIVE", "NRND", "LAST_TIME_BUY", "OBSOLETE"]) {
      const created = await screenCreate(`LC-${status}-${uniqueSuffix()}`, status ? { lifecycleStatus: status } : {});
      assert.ok(created.ok);
      byStatus.set(status || "__none__", created.part.id);
    }

    for (const [filter, id] of byStatus) {
      const onScreen = await screenList({ lifecycleFilter: filter });
      assert.deepEqual([ids(onScreen.items), onScreen.filteredCount, onScreen.totalCount], [[id], 1, 5], filter);

      const response = await listParts(partRequest(`/parts?lifecycleStatus=${filter}`, token));
      assert.equal(response.status, 200, await response.clone().text());
      assert.deepEqual(ids(((await response.json()) as PartsPage).items), [id], filter);
    }

    // Several at once (#881), a part without a status among them or not.
    for (const filters of [["ACTIVE", "OBSOLETE"], ["NRND", "__none__"]]) {
      const onScreen = await screenList({ lifecycleFilter: filters.join(",") });
      const expected = filters.map((filter) => byStatus.get(filter)).sort();
      assert.deepEqual([ids(onScreen.items).sort(), onScreen.filteredCount, onScreen.totalCount], [expected, 2, 5], filters.join());
    }

    assert.equal((await screenList()).items.length, 5);
    // An address someone edited by hand is no filter on the screen, and an error over REST.
    assert.equal((await screenList({ lifecycleFilter: "RETIRED" })).items.length, 5);
    assert.equal((await listParts(partRequest("/parts?lifecycleStatus=RETIRED", token))).status, 400);

    // An insert that names no status, as the release before this one makes it, stores unknown.
    const template = await prisma.part.findUniqueOrThrow({ where: { id: byStatus.get("ACTIVE") } });
    const old = await prisma.part.create({
      data: {
        workspaceId: workspace.id,
        unitId: template.unitId,
        manufacturerId: template.manufacturerId,
        catalogNumber: `LC-OLD-${uniqueSuffix()}`
      }
    });
    assert.equal(old.lifecycleStatus, null);
  });
});
