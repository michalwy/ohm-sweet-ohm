// Must come first: it installs the query-counting client the app's Prisma module then uses.
import { countQueries, queryCountingPrisma, roundTripsSoFar } from "./queryCounter";

import assert from "node:assert/strict";
import { before, describe, test } from "node:test";

import { resolveMemberActor, type WorkspaceActor } from "../../src/server/access-control/actor";
import { getBuildPickList, getBuildsForWorkspace } from "../../src/server/builds/builds";
import { prisma as appPrisma } from "../../src/server/db/prisma";
import { getDesignsForWorkspace } from "../../src/server/designs/designs";
import { countFeedbackWaitingOnReporter } from "../../src/server/feedback/feedbackConversation";
import { countWarrantiesEndingSoon, listEquipment } from "../../src/server/equipment/equipment";
import { getStorageLocations } from "../../src/server/inventory/locationMutations";
import { getOrganizationsForWorkspace } from "../../src/server/organizations/organizations";
import { getEffectivePartCategoryAttributes } from "../../src/server/parts/attributes";
import { getWorkspaceAttributePage, getWorkspaceAttributes } from "../../src/server/parts/attributeMutations";
import { createPartCategory, getPartCategoriesForManagement } from "../../src/server/parts/categories";
import { getPartsList, getPartsListPage } from "../../src/server/parts/getParts";
import { getLowStockPartsPage } from "../../src/server/parts/lowStock";
import { getPartFormData } from "../../src/server/parts/partFormData";
import { getPurchaseOrders } from "../../src/server/purchase-orders/purchaseOrderMutations";
import { getShoppingLists } from "../../src/server/shopping-lists/shoppingListMutations";
import { createIsolationSide, type IsolationSide } from "./isolation/fixture";
import { prisma } from "./ownerPrisma";

/**
 * How many round trips to the database a page's reads take (#579). Counted, not timed: a page that
 * goes back to one transaction per read, or to a query per category, fails here on any machine.
 *
 * The limits are what the reads take today. Raise one when a page really needs to read more; not
 * for reads that could share a transaction (`readWorkspace`) or be one query.
 */

// The world of the isolation suite holds a feedback report too, and feedback is off by default (#546).
process.env.OSO_FEEDBACK_ENABLED = "1";

type PageReads = { roundTrips: number; read: (actor: WorkspaceActor) => Promise<unknown> };

let side: IsolationSide;

const ids = (actor: WorkspaceActor) => ({ userId: actor.user.id, workspaceId: actor.workspace.id });

/** The reads of each page as the page makes them, without the session and the membership. */
const pages: Record<string, PageReads> = {
  parts: { roundTrips: 43, read: (actor) => Promise.all([getPartsList(actor), getPartFormData(actor)]) },
  "part categories": {
    roundTrips: 8,
    read: (actor) => Promise.all([getPartCategoriesForManagement(actor), getWorkspaceAttributes(actor.workspace.id)])
  },
  attributes: { roundTrips: 7, read: (actor) => getWorkspaceAttributePage({ workspaceId: actor.workspace.id }) },
  builds: { roundTrips: 10, read: (actor) => getBuildsForWorkspace(ids(actor)) },
  "pick list": {
    roundTrips: 16,
    read: (actor) => getBuildPickList({ ...ids(actor), buildId: side.ids.startedBuildId })
  },
  designs: { roundTrips: 7, read: (actor) => getDesignsForWorkspace(ids(actor)) },
  "purchase orders": {
    roundTrips: 11,
    read: (actor) => Promise.all([getPurchaseOrders(actor.workspace.id), getStorageLocations(actor.workspace.id)])
  },
  "shopping lists": {
    // As the page asks: the open ones, counted beside all (#868).
    roundTrips: 6,
    read: (actor) => getShoppingLists(actor.workspace.id, { status: "open" })
  },
  organizations: { roundTrips: 6, read: (actor) => getOrganizationsForWorkspace(ids(actor)) },
  locations: { roundTrips: 3, read: (actor) => getStorageLocations(actor.workspace.id) },
  equipment: {
    // Three of them for what came on orders (#895).
    roundTrips: 14,
    read: (actor) =>
      Promise.all([listEquipment({ workspaceId: actor.workspace.id }), getStorageLocations(actor.workspace.id)])
  },
  "low stock": { roundTrips: 7, read: (actor) => getLowStockPartsPage(actor) }
};

async function roundTripsOfPages() {
  const counted: Record<string, number> = {};

  for (const [name, { read }] of Object.entries(pages)) {
    counted[name] = (await countQueries(() => read(side.actor))).roundTrips;
  }

  return counted;
}

before(async () => {
  assert.equal(appPrisma as unknown, queryCountingPrisma, "the app's Prisma client is the counting one");
  side = await createIsolationSide("round-trips");
});

describe("round trips of a page's reads (#579)", () => {
  test("no page takes more than its limit, and none grows with the number of records", async () => {
    const few = await roundTripsOfPages();

    for (const [name, { roundTrips }] of Object.entries(pages)) {
      assert.ok(few[name]! <= roundTrips, `${name}: ${few[name]} round trips, at most ${roundTrips} expected`);
    }

    const { workspaceId, categoryId, attributeId, unitId, manufacturerId } = side.ids;

    for (let index = 0; index < 12; index += 1) {
      const category = await createPartCategory({
        workspaceId,
        parentId: categoryId,
        name: `Round trips ${index}`,
        isAssignable: true
      });

      await prisma.categoryAttribute.create({
        data: { workspaceId, categoryId: category.id, attributeId, sortOrder: index }
      });
      await prisma.part.create({
        data: {
          workspaceId,
          unitId,
          manufacturerId,
          primaryCategoryId: category.id,
          catalogNumber: `ROUND-TRIPS-${index}`
        }
      });
    }

    assert.deepEqual(await roundTripsOfPages(), few);
  });

  test("who is asking, and what they may do, takes seven", async () => {
    const { result, roundTrips } = await countQueries(() =>
      resolveMemberActor({ userId: side.ids.userId, workspace: { slug: side.ids.workspaceSlug } })
    );

    assert.equal(result?.workspace.id, side.ids.workspaceId);
    assert.ok(roundTrips <= 7, `${roundTrips} round trips`);
  });

  test("the menu's number of waiting reports takes one query, and none with feedback off (#654)", async () => {
    const count = () => countFeedbackWaitingOnReporter(side.ids.userId);

    assert.equal((await countQueries(count)).roundTrips, 1);

    delete process.env.OSO_FEEDBACK_ENABLED;
    try {
      const off = await countQueries(count);
      assert.deepEqual([off.result, off.roundTrips], [0, 0]);
    } finally {
      process.env.OSO_FEEDBACK_ENABLED = "1";
    }
  });

  test("the menu's number of ending warranties takes no more than one read (#894)", async () => {
    const { roundTrips } = await countQueries(() =>
      countWarrantiesEndingSoon({ workspaceId: side.ids.workspaceId, today: "2027-01-01" })
    );

    assert.ok(roundTrips <= 3, `${roundTrips} round trips`);
  });

  test("one read takes three, and nobody waits for the last: its COMMIT", async () => {
    let answered = 0;
    const { roundTrips } = await countQueries(async () => {
      const before = roundTripsSoFar();

      await getStorageLocations(side.ids.workspaceId);
      answered = roundTripsSoFar() - before;
    });

    assert.deepEqual({ answered, roundTrips }, { answered: 2, roundTrips: 3 });
  });
});

describe("what shares a transaction keeps its rules (#579)", () => {
  test("a refused permission ends the transaction before the reads it protects", async () => {
    const stranger = { user: { id: "nobody" }, workspace: side.actor.workspace };
    const { roundTrips } = await countQueries(() =>
      assert.rejects(getPartsListPage(stranger, {}), /workspace-permission-denied/)
    );

    assert.equal(roundTrips, 3, "BEGIN with the scope, the permission, ROLLBACK");
  });

  test("a part form shows only the lists its reader may read", async () => {
    const actor = { ...side.actor, permissions: new Set(["parts:read"] as const) };
    const { workspaceId } = side.ids;
    const role = await prisma.role.create({
      data: { workspaceId, name: "round-trips-reader", permissions: { create: [{ permissionKey: "parts:read" }] } }
    });
    const user = await prisma.user.create({
      data: { email: `reader-${role.id}@ohmsweetohm.local`, emailVerified: true, name: "Reader" }
    });

    await prisma.workspaceMember.create({
      data: { workspaceId, userId: user.id, roles: { create: [{ roleId: role.id }] } }
    });

    const data = await getPartFormData({ ...actor, user });

    assert.deepEqual(data.partCategories, []);
    assert.deepEqual(data.categoryAttributesByCategoryId, {});
    assert.deepEqual(data.locations, []);
    assert.ok(data.manufacturerSuggestions.length > 0);
    assert.ok(data.units.length > 0);
  });

  test("the attributes of all categories read together are those of each read alone", async () => {
    const { partCategories, categoryAttributesByCategoryId } = await getPartFormData(side.actor);

    assert.ok(partCategories.length > 1);

    for (const { id, isAssignable } of partCategories) {
      assert.deepEqual(
        categoryAttributesByCategoryId[id],
        isAssignable
          ? await getEffectivePartCategoryAttributes({ workspaceId: side.ids.workspaceId, categoryId: id })
          : []
      );
    }
  });
});
