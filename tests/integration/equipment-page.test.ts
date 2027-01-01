// First, before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { addDaysToDay, EQUIPMENT_STATES, type EquipmentSortField } from "../../src/lib/equipment";
import type { PermissionKey } from "../../src/server/access-control/permissions";
import {
  changeEquipmentState,
  countWarrantiesEndingSoon,
  createEquipment,
  listEquipment,
  type EquipmentFields
} from "../../src/server/equipment/equipment";
import {
  changeEquipmentStateAction,
  countWarrantiesEndingSoonAction,
  createEquipmentAction,
  deleteEquipmentAction,
  getEquipmentAtLocationAction,
  getEquipmentDetailAction,
  getEquipmentNamesAction,
  getEquipmentPageAction,
  updateEquipmentAction
} from "../../src/server/equipment/equipmentActions";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";
import { signInAsOwner } from "./signedInOwner";

/** What the Equipment page asks beyond the API (#894), and its actions with the rights of who is signed in. */

const TODAY = "2027-01-01";

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const workspaceId = workspace.id;
  const add = async (name: string, fields: EquipmentFields = {}) =>
    (await createEquipment({ workspaceId, userId: owner.id, name, ...fields })).id;
  const addLocation = (name: string, parentId?: string) =>
    prisma.storageLocation.create({
      data: { workspaceId, name, normalizedName: name.toLowerCase(), isAssignable: true, parentId }
    });
  const become = (id: string, state: "SOLD" | "RETIRED" | "LENT" | "BROKEN") =>
    changeEquipmentState({ workspaceId, userId: owner.id, id, state, lentTo: state === "LENT" ? "Ola" : null });

  return { workspaceId, slug: workspace.slug, owner, add, addLocation, become };
}

const names = (page: { items: Array<{ name: string }> }) => page.items.map(({ name }) => name);

/** The cookie of a member who may do just this. */
async function signInWith(workspaceId: string, permissions: PermissionKey[]) {
  const cookie = await signInAsOwner(workspaceId);
  const member = await prisma.workspaceMember.findFirstOrThrow({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    include: { roles: true }
  });
  const role = await prisma.role.create({
    data: {
      workspaceId,
      name: `some-${uniqueSuffix()}`,
      isSystem: false,
      permissions: { create: permissions.map((permissionKey) => ({ permissionKey })) }
    }
  });
  await prisma.workspaceMemberRole.deleteMany({ where: { workspaceMemberId: member.id } });
  await prisma.workspaceMemberRole.create({ data: { workspaceMemberId: member.id, roleId: role.id } });
  return cookie;
}

describe("warranties that end soon", () => {
  test("the menu's number and the filter agree at every edge: from today to the sixtieth day", async () => {
    const { workspaceId, add, become } = await setup("eqp-warranty");
    await add("yesterday", { warrantyEndsOn: "2026-12-31" });
    await add("today", { warrantyEndsOn: TODAY });
    await add("in 60 days", { warrantyEndsOn: "2027-03-02" });
    await add("in 61 days", { warrantyEndsOn: "2027-03-03" });
    await add("unknown");
    await become(await add("sold", { warrantyEndsOn: "2027-01-15" }), "SOLD");
    await become(await add("retired", { warrantyEndsOn: "2027-01-15" }), "RETIRED");
    const returned = await add("returned", { warrantyEndsOn: "2027-01-15" });
    await prisma.equipment.update({ where: { id: returned }, data: { state: "RETURNED" } });
    await become(await add("lent", { warrantyEndsOn: "2027-01-15", quantity: 5 }), "LENT");
    await become(await add("broken", { warrantyEndsOn: "2027-01-16" }), "BROKEN");
    const soon = ["broken", "in 60 days", "lent", "today"];

    const filtered = await listEquipment({ workspaceId, warrantyEndsSoonAsOf: TODAY });
    assert.deepEqual(names(filtered), soon);
    assert.equal(filtered.filteredCount, soon.length);
    assert.equal(await countWarrantiesEndingSoon({ workspaceId, today: TODAY }), soon.length, "records, not pieces");
    // What is gone stays out even where the State filter asks for it.
    assert.deepEqual(
      names(await listEquipment({ workspaceId, warrantyEndsSoonAsOf: TODAY, states: [...EQUIPMENT_STATES] })),
      soon
    );
    // The next day another one begins and one has ended; both move together.
    const tomorrow = addDaysToDay(TODAY, 1);
    assert.deepEqual(names(await listEquipment({ workspaceId, warrantyEndsSoonAsOf: tomorrow })), [
      "broken",
      "in 60 days",
      "in 61 days",
      "lent"
    ]);
    assert.equal(await countWarrantiesEndingSoon({ workspaceId, today: tomorrow }), 4);
  });

  test("a day that is none is refused by both", async () => {
    const { workspaceId } = await setup("eqp-no-day");

    await assert.rejects(countWarrantiesEndingSoon({ workspaceId, today: "2027-02-30" }), /invalid-date/);
    await assert.rejects(listEquipment({ workspaceId, warrantyEndsSoonAsOf: "soon" }), /invalid-date/);
  });
});

describe("the page's list", () => {
  test("it sorts by any column over several pages, with what has no value last both ways", async () => {
    const { workspaceId, add, addLocation, become } = await setup("eqp-sort");
    const room = await addLocation("Room");
    const shelf = await addLocation("Shelf", room.id);
    const bench = await addLocation("Bench");
    const supplier = await prisma.organization.create({
      data: { workspaceId, name: "Shop", normalizedName: "shop", roles: { create: { role: "supplier" } } }
    });
    await add("A", { model: "M10", locationId: shelf.id, quantity: 3, manufacturerName: "Rigol" });
    await add("B", { model: "M9", locationId: bench.id, purchase: { supplierId: supplier.id, purchasedOn: "2026-05-01" } });
    await add("C", { quantity: 10, warrantyEndsOn: "2028-01-01", manufacturerName: "Fluke" });
    await become(await add("D", { warrantyEndsOn: "2027-06-01" }), "LENT");

    const sorted = async (sortBy: EquipmentSortField, sortDir: "asc" | "desc") => {
      const found: string[] = [];
      let cursor: string | null = null;
      do {
        const page: Awaited<ReturnType<typeof listEquipment>> = await listEquipment({
          workspaceId,
          sortBy,
          sortDir,
          pageSize: 3,
          cursor
        });
        assert.deepEqual([page.filteredCount, page.totalCount], [4, 4]);
        found.push(...names(page));
        cursor = page.nextCursor;
      } while (cursor);
      return found.join("");
    };

    assert.deepEqual([await sorted("name", "asc"), await sorted("name", "desc")], ["ABCD", "DCBA"]);
    assert.deepEqual([await sorted("model", "asc"), await sorted("model", "desc")], ["BACD", "ABCD"]);
    assert.deepEqual([await sorted("location", "asc"), await sorted("location", "desc")], ["BACD", "ABCD"]);
    assert.deepEqual([await sorted("manufacturer", "asc"), await sorted("manufacturer", "desc")], ["CABD", "ACBD"]);
    assert.deepEqual([await sorted("quantity", "asc"), await sorted("quantity", "desc")], ["BDAC", "CABD"]);
    assert.deepEqual([await sorted("warrantyEndsOn", "asc"), await sorted("warrantyEndsOn", "desc")], ["DCAB", "CDAB"]);
    assert.equal(await sorted("lentTo", "asc"), "DABC");
    assert.equal(await sorted("state", "desc"), "DABC");
    assert.equal(await sorted("supplier", "desc"), "BACD");
  });

  test("it finds what has no category, location or warranty", async () => {
    const { workspaceId, add, addLocation } = await setup("eqp-without");
    const shelf = await addLocation("Shelf");
    await add("All", { category: "Meters", locationId: shelf.id, warrantyEndsOn: TODAY });
    await add("Nothing");
    await add("Placed", { locationId: shelf.id });

    const without = async (...fields: Array<"category" | "locationId" | "warrantyEndsOn">) =>
      names(await listEquipment({ workspaceId, without: fields }));
    assert.deepEqual(await without("category"), ["Nothing", "Placed"]);
    assert.deepEqual(await without("locationId"), ["Nothing"]);
    assert.deepEqual(await without("warrantyEndsOn", "category"), ["Nothing", "Placed"]);
  });
});

describe("the page's actions", () => {
  test("a record is added, edited, moved, lent, taken back, retired and deleted, each step in its history", async () => {
    const { workspaceId, slug: workspaceSlug, addLocation } = await setup("eqp-life");
    const cookie = await signInAsOwner(workspaceId);
    const [shelf, drawer] = [await addLocation("Shelf"), await addLocation("Drawer")];
    const done = async <T>(call: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>) => {
      const result = await runInRequest(cookie, call);
      assert.ok(result.ok, JSON.stringify(result));
      return result.data;
    };

    const { id } = await done(() =>
      createEquipmentAction({
        workspaceSlug,
        name: "Scope",
        category: "Oscilloscopes",
        manufacturerName: "Rigol",
        locationId: shelf.id,
        purchase: { price: "1499", currency: "PLN" }
      })
    );
    await done(() => updateEquipmentAction({ workspaceSlug, id, model: "DS1054Z" }));
    await done(() => updateEquipmentAction({ workspaceSlug, id, locationId: drawer.id, changeNote: "More room" }));
    await done(() =>
      changeEquipmentStateAction({ workspaceSlug, id, state: "LENT", lentTo: "Ola", lentUntil: "2099-01-01" })
    );
    await done(() => changeEquipmentStateAction({ workspaceSlug, id, state: "WORKING" }));
    await done(() => changeEquipmentStateAction({ workspaceSlug, id, state: "RETIRED", changeNote: "No display" }));

    const { equipment, history } = await done(() => getEquipmentDetailAction({ workspaceSlug, id }));
    assert.deepEqual(
      [equipment.state, equipment.model, equipment.locationId, equipment.purchase?.price],
      ["RETIRED", "DS1054Z", null, "1499"]
    );
    assert.deepEqual(
      history.map(({ toState, lentTo, toLocationPath, note }) => [toState, lentTo, toLocationPath, note]),
      [
        ["RETIRED", null, null, "No display"],
        ["WORKING", null, null, null],
        ["LENT", "Ola", null, null],
        [null, null, "Drawer", "More room"],
        ["WORKING", null, "Shelf", null]
      ]
    );
    assert.deepEqual(await done(() => getEquipmentNamesAction({ workspaceSlug })), {
      categories: ["Oscilloscopes"],
      manufacturers: ["Rigol"]
    });

    await done(() => deleteEquipmentAction({ workspaceSlug, id }));
    assert.deepEqual(await runInRequest(cookie, () => getEquipmentDetailAction({ workspaceSlug, id })), {
      ok: false,
      error: "equipment-not-found"
    });
  });

  test("a location's view has what is kept there, below it only when asked, and says so when there is nothing", async () => {
    const { workspaceId, slug: workspaceSlug, add, addLocation, become } = await setup("eqp-location");
    const cookie = await signInAsOwner(workspaceId);
    const room = await addLocation("Room");
    const shelf = await addLocation("Shelf", room.id);
    const empty = await addLocation("Empty");
    await add("In the room", { locationId: room.id });
    // Lent equipment still belongs there.
    await become(await add("On the shelf", { locationId: shelf.id }), "LENT");
    await become(await add("Sold", { locationId: room.id }), "SOLD");

    const at = async (locationId: string, includeSublocations?: boolean) => {
      const result = await runInRequest(cookie, () =>
        getEquipmentAtLocationAction({ workspaceSlug, locationId, includeSublocations })
      );
      return result.ok ? names({ items: result.data }) : result.error;
    };
    assert.deepEqual(await at(room.id), ["In the room"]);
    assert.deepEqual(await at(room.id, true), ["In the room", "On the shelf"]);
    assert.deepEqual(await at(empty.id, true), []);
    assert.equal(await at("no-such-location"), "location-not-found");
  });

  test("each action asks for its right, and a purchase is not shown nor told by the order without its own", async () => {
    const { workspaceId, slug: workspaceSlug, add, addLocation } = await setup("eqp-rights");
    const shelf = await addLocation("Shelf");
    const bought = (purchasedOn: string, category: string) => ({
      locationId: shelf.id,
      category,
      purchase: { purchasedOn, price: "5", currency: "EUR" },
      manufacturerName: "Rigol"
    });
    const id = await add("First", bought("2026-09-01", "Meters"));
    await add("Second", bought("2026-01-01", "Scopes"));
    const reader = await signInWith(workspaceId, ["equipment:read"]);
    const nobody = await signInWith(workspaceId, ["parts:read", "inventory:read", "locations:read"]);

    const reads = [
      () => getEquipmentPageAction({ workspaceSlug }),
      () => getEquipmentDetailAction({ workspaceSlug, id }),
      () => getEquipmentAtLocationAction({ workspaceSlug, locationId: shelf.id }),
      () => countWarrantiesEndingSoonAction({ workspaceSlug, today: TODAY }),
      () => getEquipmentNamesAction({ workspaceSlug })
    ];
    const writes = [
      () => createEquipmentAction({ workspaceSlug, name: "x" }),
      () => updateEquipmentAction({ workspaceSlug, id, name: "x" }),
      () => changeEquipmentStateAction({ workspaceSlug, id, state: "BROKEN" }),
      () => deleteEquipmentAction({ workspaceSlug, id })
    ];
    const outcomes = async (cookie: string, calls: Array<() => Promise<{ ok: boolean; error?: string }>>) => {
      const answers = [];
      for (const call of calls) {
        const result = await runInRequest(cookie, call);
        answers.push(result.ok ? "ok" : result.error);
      }
      return [...new Set(answers)];
    };
    assert.deepEqual(await outcomes(reader, reads), ["ok"]);
    assert.deepEqual(await outcomes(reader, writes), ["workspace-permission-denied"]);
    assert.deepEqual(await outcomes(nobody, [...reads, ...writes]), ["workspace-permission-denied"]);

    const page = await runInRequest(reader, () => getEquipmentPageAction({ workspaceSlug, sortBy: "purchasedOn" }));
    const detail = await runInRequest(reader, () => getEquipmentDetailAction({ workspaceSlug, id }));
    const there = await runInRequest(reader, () => getEquipmentAtLocationAction({ workspaceSlug, locationId: shelf.id }));
    const suggested = await runInRequest(reader, () => getEquipmentNamesAction({ workspaceSlug }));
    assert.ok(page.ok && detail.ok && there.ok && suggested.ok);
    assert.deepEqual(names(page.data), ["First", "Second"]);
    assert.deepEqual(
      [...page.data.items, detail.data.equipment, ...there.data].map(({ purchase }) => purchase),
      Array(5).fill(null)
    );
    assert.deepEqual(suggested.data, { categories: ["Meters", "Scopes"], manufacturers: [] });
  });
});
