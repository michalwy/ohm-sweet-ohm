import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { prisma } from "./ownerPrisma";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { GET as listRoute, POST as createRoute } from "../../src/app/api/v1/equipment/route";
import {
  DELETE as deleteRoute,
  GET as getRoute,
  PATCH as updateRoute
} from "../../src/app/api/v1/equipment/[id]/route";
import { POST as stateRoute } from "../../src/app/api/v1/equipment/[id]/state/route";
import { DELETE as deleteLocationRoute, PATCH as updateLocationRoute } from "../../src/app/api/v1/locations/[id]/route";
import { DELETE as deleteOrganizationRoute } from "../../src/app/api/v1/organizations/[id]/route";
import type { PermissionKey } from "../../src/server/access-control/permissions";
import { createEquipment } from "../../src/server/equipment/equipment";
import { deleteStorageLocation, patchStorageLocation } from "../../src/server/inventory/locationMutations";
import { deleteOrganizationForWorkspace } from "../../src/server/organizations/organizations";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";

/** Workshop equipment in the REST API and MCP (#893, ADR 0056). */

const base = "http://localhost/api/v1/equipment";

type Equipment = {
  id: string;
  name: string;
  manufacturerId: string | null;
  manufacturerName: string | null;
  model: string | null;
  category: string | null;
  serialNumber: string | null;
  quantity: number;
  state: string;
  lentTo: string | null;
  lentUntil: string | null;
  locationId: string | null;
  locationPath: string | null;
  warrantyEndsOn: string | null;
  manualUrl: string | null;
  notes: string | null;
  purchase: {
    supplierId: string | null;
    supplierName: string | null;
    purchasedOn: string | null;
    netPrice: string | null;
    grossPrice: string | null;
    taxRate: string | null;
    unmarkedPrice: string | null;
    currency: string | null;
    netPricePrimary: string | null;
    grossPricePrimary: string | null;
    orderNumber: string | null;
    purchaseOrderId: string | null;
  } | null;
};
type HistoryEntry = Record<string, string | number | null>;
type Page = { items: Equipment[]; nextCursor: string | null; totalCount: number; filteredCount: number };
type Body = Record<string, unknown>;

const params = (id: string) => ({ params: Promise.resolve({ id }) });

function request(url: string, method: string, token: string, body?: Body) {
  return new Request(url, {
    method,
    headers: { ...bearer(token), "content-type": "application/json" },
    body: body && JSON.stringify(body)
  });
}

/** The answer's body, after checking that the call succeeded. */
async function ok<T>(response: Promise<Response>): Promise<T> {
  const answer = await response;
  const body = await answer.json();
  assert.equal(answer.status, 200, JSON.stringify(body));
  return body as T;
}

async function refused(response: Promise<Response>, status: number, code: string) {
  const answer = await response;
  const body = (await answer.json()) as { error?: { code: string } };
  assert.deepEqual([answer.status, body.error?.code], [status, code]);
}

/** The REST calls of one token. */
function api(token: string) {
  return {
    create: (body: Body) => createRoute(request(base, "POST", token, body)),
    get: (id: string) => getRoute(request(`${base}/${id}`, "GET", token), params(id)),
    list: (query = "") => listRoute(request(`${base}?${query}`, "GET", token)),
    update: (id: string, body: Body) => updateRoute(request(`${base}/${id}`, "PATCH", token, body), params(id)),
    state: (id: string, body: Body) => stateRoute(request(`${base}/${id}/state`, "POST", token, body), params(id)),
    delete: (id: string) => deleteRoute(request(`${base}/${id}`, "DELETE", token), params(id))
  };
}

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const { value: token } = await createTestToken(owner.id, workspace.id, { access: "read-write" });
  const workspaceId = workspace.id;
  const addLocation = (name: string, rest: { parentId?: string; isAssignable?: boolean; isArchived?: boolean } = {}) =>
    prisma.storageLocation.create({
      data: { workspaceId, name, normalizedName: name.toLowerCase(), isAssignable: true, ...rest }
    });
  const addSupplier = (name: string) =>
    prisma.organization.create({
      data: { workspaceId, name, normalizedName: name.toLowerCase(), roles: { create: { role: "supplier" } } }
    });
  const room = await addLocation("Room", { isAssignable: false });
  const shelf = await addLocation("Shelf", { parentId: room.id });
  const drawer = await addLocation("Drawer");

  return { workspaceId, owner, token, calls: api(token), addLocation, addSupplier, room, shelf, drawer };
}

async function tokenWith(userId: string, workspaceId: string, permissions: PermissionKey[]) {
  return (await createTestToken(userId, workspaceId, { access: "custom", permissions })).value;
}

const names = (page: Page) => page.items.map(({ name }) => name);

describe("equipment over REST", () => {
  test("a record keeps what was entered, with its purchase, and its first entry of history", async () => {
    const { calls, shelf, owner, addSupplier, workspaceId } = await setup("eq-create");
    const supplier = await addSupplier("Meter Shop");
    const created = await ok<Equipment>(
      calls.create({
        name: "  Bench   oscilloscope ",
        manufacturerName: "Rigol",
        model: "DS1054Z",
        category: "Oscilloscopes",
        serialNumber: "DS1ZA0001",
        locationId: shelf.id,
        manualUrl: "https://example.com/ds1054z.pdf",
        notes: "Probes in the drawer",
        warrantyMonths: 36,
        purchase: {
          supplierId: supplier.id,
          purchasedOn: "2026-02-28",
          grossPrice: "1599.90",
          taxRate: "23",
          currency: "PLN",
          orderNumber: "A-17"
        }
      })
    );

    assert.equal(created.name, "Bench oscilloscope");
    assert.equal(created.manufacturerName, "Rigol");
    assert.equal(created.state, "WORKING");
    assert.equal(created.quantity, 1);
    assert.equal(created.locationPath, "Room / Shelf");
    assert.equal(created.warrantyEndsOn, "2029-02-28");
    assert.deepEqual(created.purchase, {
      supplierId: supplier.id,
      supplierName: "Meter Shop",
      purchasedOn: "2026-02-28",
      netPrice: "1300.7317",
      grossPrice: "1599.90",
      taxRate: "23",
      unmarkedPrice: null,
      currency: "PLN",
      netPricePrimary: null,
      grossPricePrimary: null,
      orderNumber: "A-17",
      purchaseOrderId: null
    });
    assert.ok(
      await prisma.organizationRole.findFirst({
        where: { organization: { workspaceId, name: "Rigol" }, role: "manufacturer" }
      })
    );

    const { equipment, history } = await ok<{ equipment: Equipment; history: HistoryEntry[] }>(calls.get(created.id));
    assert.deepEqual(equipment, created);
    assert.equal(history.length, 1);
    assert.equal(history[0].authorName, owner.name);
    assert.deepEqual(
      [history[0].fromState, history[0].toState, history[0].fromLocationId, history[0].toLocationId],
      [null, "WORKING", null, shelf.id]
    );
    assert.deepEqual([history[0].fromQuantity, history[0].toQuantity], [null, 1]);
  });

  test("moving, lending, taking back and retiring leave each step in the history, with its day and author", async () => {
    const { calls, shelf, drawer, owner } = await setup("eq-life");
    const { id } = await ok<Equipment>(calls.create({ name: "Multimeter", locationId: shelf.id, quantity: 3 }));

    await ok(calls.update(id, { locationId: drawer.id, quantity: 2, changeNote: "One was lost" }));
    const lent = await ok<Equipment>(
      calls.state(id, { state: "LENT", lentTo: " Alex ", lentUntil: "2099-05-01", happenedOn: "2026-12-20" })
    );
    assert.deepEqual([lent.state, lent.lentTo, lent.lentUntil, lent.locationId], ["LENT", "Alex", "2099-05-01", drawer.id]);

    await refused(calls.state(id, { state: "LENT", lentTo: "Alex", lentUntil: "2099-05-01" }), 409, "equipment-already-in-state");
    const again = await ok<Equipment>(calls.state(id, { state: "LENT", lentTo: "Kim" }));
    assert.deepEqual([again.lentTo, again.lentUntil], ["Kim", null]);

    const back = await ok<Equipment>(calls.state(id, { state: "WORKING" }));
    assert.deepEqual([back.state, back.lentTo, back.lentUntil, back.locationId], ["WORKING", null, null, drawer.id]);
    const retired = await ok<Equipment>(calls.state(id, { state: "RETIRED", changeNote: "Burnt out" }));
    assert.deepEqual([retired.state, retired.locationId], ["RETIRED", null]);

    const { history } = await ok<{ history: HistoryEntry[] }>(calls.get(id));
    assert.ok(history.every((entry) => entry.authorName === owner.name && entry.recordedAt));
    assert.deepEqual(
      history.map(({ happenedOn, fromState, toState, lentTo, lentUntil, note }) => [
        happenedOn, fromState, toState, lentTo, lentUntil, note
      ]),
      [
        [null, "WORKING", "RETIRED", null, null, "Burnt out"],
        [null, "LENT", "WORKING", null, null, null],
        [null, "LENT", "LENT", "Kim", null, null],
        [null, null, null, null, null, "One was lost"],
        [null, null, "WORKING", null, null, null],
        // Entered later, but it happened before the rest.
        ["2026-12-20", "WORKING", "LENT", "Alex", "2099-05-01", null]
      ]
    );
    assert.deepEqual([history[0].fromLocationPath, history[0].toLocationId], ["Drawer", null]);
    assert.deepEqual(
      [history[3].fromLocationPath, history[3].toLocationPath, history[3].fromQuantity, history[3].toQuantity],
      ["Room / Shelf", "Drawer", 3, 2]
    );

    await refused(calls.update(id, { locationId: shelf.id }), 409, "equipment-is-gone");
    await ok(calls.state(id, { state: "WORKING" }));
    assert.equal((await ok<Equipment>(calls.update(id, { locationId: shelf.id }))).locationId, shelf.id);

    await ok(calls.delete(id));
    await refused(calls.get(id), 404, "equipment-not-found");
    assert.equal(await prisma.equipmentHistoryEntry.count({ where: { equipmentId: id } }), 0);
  });

  test("an update changes only what it names, in the purchase too", async () => {
    const { calls, addSupplier } = await setup("eq-update");
    const supplier = await addSupplier("Shop");
    const { id } = await ok<Equipment>(
      calls.create({
        name: "Iron",
        manufacturerName: "Weller",
        model: "WE1010",
        warrantyEndsOn: "2028-01-01",
        purchase: { supplierId: supplier.id, netPrice: "500", currency: "PLN" }
      })
    );

    const changed = await ok<Equipment>(calls.update(id, { model: " ", purchase: { purchasedOn: "2026-01-31" } }));
    assert.deepEqual([changed.model, changed.manufacturerName, changed.warrantyEndsOn], [null, "Weller", "2028-01-01"]);
    assert.deepEqual(
      [changed.purchase?.netPrice, changed.purchase?.supplierId, changed.purchase?.purchasedOn],
      ["500.00", supplier.id, "2026-01-31"]
    );

    // The months count from the day already on record.
    assert.equal((await ok<Equipment>(calls.update(id, { warrantyMonths: 25 }))).warrantyEndsOn, "2028-02-29");
    const cleared = await ok<Equipment>(
      calls.update(id, { purchase: null, warrantyEndsOn: null, manufacturerName: null })
    );
    assert.deepEqual([cleared.purchase, cleared.warrantyEndsOn, cleared.manufacturerName], [null, null, null]);
    assert.equal((await ok<{ history: HistoryEntry[] }>(calls.get(id))).history.length, 1, "no change of state, place or count");
  });

  test("a price is net or gross, and the other follows from the tax rate: the one sent, the supplier's or the workspace's", async () => {
    const { calls, addSupplier, workspaceId } = await setup("eq-tax");
    const supplier = await addSupplier("Taxed");
    const plain = await addSupplier("Plain");
    await prisma.organization.update({ where: { id: supplier.id }, data: { defaultTaxRate: 8 } });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { defaultTaxRate: 23 } });
    const prices = ({ purchase }: Equipment) => [purchase?.netPrice, purchase?.grossPrice, purchase?.taxRate];
    const buy = async (purchase: Body) =>
      ok<Equipment>(calls.create({ name: "Meter", purchase: { currency: "EUR", ...purchase } }));

    assert.deepEqual(prices(await buy({ netPrice: "100", supplierId: supplier.id })), ["100.00", "108.00", "8"]);
    assert.deepEqual(prices(await buy({ netPrice: "100", supplierId: plain.id })), ["100.00", "123.00", "23"]);
    assert.deepEqual(prices(await buy({ grossPrice: "123" })), ["100.00", "123.00", "23"]);
    assert.deepEqual(prices(await buy({ grossPrice: "123", taxRate: "" })), ["123.00", "123.00", null]);

    // A new rate alone keeps the price that was typed.
    const { id } = await buy({ grossPrice: "54", taxRate: "8" });
    assert.deepEqual(prices(await ok(calls.update(id, { purchase: { taxRate: "23" } }))), ["43.9024", "54.00", "23"]);
    assert.deepEqual(prices(await ok(calls.update(id, { purchase: { netPrice: "50" } }))), ["50.00", "61.50", "23"]);
    assert.equal((await ok<Equipment>(calls.update(id, { purchase: { netPrice: null, currency: null } }))).purchase, null);

    const both = { netPrice: "1", grossPrice: "1.23", currency: "EUR" };
    await refused(calls.create({ name: "x", purchase: both }), 400, "invalid-net-and-gross-amounts");
    await refused(calls.create({ name: "x", purchase: { taxRate: "23" } }), 400, "purchase-price-required");
    await refused(calls.update(id, { purchase: { netPrice: "1", currency: "EUR", taxRate: "-1" } }), 400, "invalid-tax-rate");
  });

  test("a price from before net and gross were told apart stays as it is, until it is typed again", async () => {
    const { calls, workspaceId } = await setup("eq-unmarked");
    // As the release before wrote it.
    const { id } = await prisma.equipment.create({
      data: { workspaceId, name: "Old", purchasePrice: "500", purchaseCurrency: "PLN" }
    });
    const read = async () => (await ok<{ equipment: Equipment }>(calls.get(id))).equipment.purchase!;
    const prices = (purchase: NonNullable<Equipment["purchase"]>) =>
      [purchase.unmarkedPrice, purchase.netPrice, purchase.grossPrice, purchase.taxRate];

    assert.deepEqual(prices(await read()), ["500", null, null, null]);
    await ok(calls.update(id, { purchase: { purchasedOn: "2026-01-31" } }));
    assert.deepEqual(prices(await read()), ["500", null, null, null]);
    // A rate alone cannot say which of the two it is.
    await refused(calls.update(id, { purchase: { taxRate: "23" } }), 400, "purchase-price-required");
    await ok(calls.update(id, { purchase: { grossPrice: "500", taxRate: "25" } }));
    assert.deepEqual(prices(await read()), [null, "400.00", "500.00", "25"]);

    // The release before changes the price alone while both run: then neither is known again.
    await prisma.equipment.update({ where: { id }, data: { purchasePrice: "450" } });
    assert.deepEqual(prices(await read()), ["450", null, null, null]);
  });

  test("what cannot be right is refused with a code of its own", async () => {
    const { calls, room, shelf, addLocation, workspaceId } = await setup("eq-refuse");
    const archived = await addLocation("Old", { isArchived: true });
    const { id } = await ok<Equipment>(calls.create({ name: "Supply", locationId: shelf.id }));

    await refused(calls.create({ name: "  " }), 400, "equipment-name-required");
    await refused(calls.create({ name: "x", quantity: 0 }), 400, "invalid-input");
    await refused(calls.create({ name: "x", quantity: 1.5 }), 400, "invalid-input");
    await refused(calls.create({ name: "x", warrantyEndsOn: "2027-02-30" }), 400, "invalid-date");
    await refused(calls.create({ name: "x", locationId: room.id }), 409, "location-not-assignable");
    await refused(calls.create({ name: "x", locationId: archived.id }), 409, "location-archived");
    await refused(calls.create({ name: "x", locationId: "none" }), 404, "location-not-found");
    await refused(calls.create({ name: "x", purchase: { supplierId: "none" } }), 404, "supplier-not-found");
    await refused(calls.create({ name: "x", purchase: { netPrice: "5" } }), 400, "purchase-currency-required");
    await refused(calls.create({ name: "x", purchase: { currency: "EUR" } }), 400, "purchase-price-required");
    await refused(calls.create({ name: "x", purchase: { netPrice: "-5", currency: "EUR" } }), 400, "invalid-purchase-price");
    await refused(calls.create({ name: "x", purchase: { netPrice: "5,50", currency: "EUR" } }), 400, "invalid-purchase-price");
    await refused(calls.create({ name: "x", warrantyMonths: 12 }), 400, "purchase-date-required");
    await refused(
      calls.create({ name: "x", warrantyMonths: 12, warrantyEndsOn: "2028-01-01", purchase: { purchasedOn: "2026-01-01" } }),
      400,
      "invalid-warranty"
    );
    await refused(calls.create({ name: "x", manualUrl: "javascript:alert(1)" }), 400, "invalid-manual-url");

    await refused(calls.update(id, { manufacturerName: "Ghost", name: " " }), 400, "equipment-name-required");
    assert.equal(await prisma.organization.count({ where: { workspaceId, name: "Ghost" } }), 0);
    await refused(calls.update(id, { changeNote: "why" }), 409, "note-without-change");

    await refused(calls.state(id, { state: "RETURNED" }), 400, "invalid-input");
    await refused(calls.state(id, { state: "LENT" }), 400, "lent-to-required");
    await refused(calls.state(id, { state: "BROKEN", lentTo: "Alex" }), 400, "invalid-lent-details");
    await refused(calls.state(id, { state: "LENT", lentTo: "Alex", lentUntil: "2020-01-01" }), 400, "invalid-lent-until");
    await refused(calls.state(id, { state: "BROKEN", happenedOn: "2099-01-01" }), 400, "invalid-date-in-future");
    await refused(calls.state(id, { state: "BROKEN", happenedOn: "2026-02-30" }), 400, "invalid-date");
    await refused(calls.list("warrantyEndsBefore=2027-13-01"), 400, "invalid-date");
    await refused(calls.list("warrantyEndsBefore=soon"), 400, "invalid-input");
    await refused(calls.state(id, { state: "WORKING" }), 409, "equipment-already-in-state");

    await prisma.equipment.update({ where: { id }, data: { state: "RETURNED", locationId: null } });
    await refused(calls.state(id, { state: "WORKING" }), 409, "equipment-returned");
  });

  test("the list finds by text, state, category, location and warranty, and pages by name", async () => {
    const { calls, room, shelf, drawer } = await setup("eq-list");
    const add = async (body: Body) => (await ok<Equipment>(calls.create(body))).id;
    await add({ name: "Analyser", manufacturerName: "Saleae", category: "Logic_analysers", locationId: shelf.id, warrantyEndsOn: "2027-03-01" });
    await add({ name: "łamp", model: "ŻX-1", category: "LogicXanalysers", locationId: drawer.id, warrantyEndsOn: "2027-03-02" });
    const broken = await add({ name: "Meter", serialNumber: "SN-77", notes: "fuse 10A" });
    const sold = await add({ name: "Old scope", warrantyEndsOn: "2020-01-01" });
    await ok(calls.state(broken, { state: "BROKEN" }));
    await ok(calls.state(sold, { state: "SOLD" }));
    const find = async (query: string) => names(await ok<Page>(calls.list(query)));

    const all = await ok<Page>(calls.list());
    assert.deepEqual(names(all), ["Analyser", "łamp", "Meter"]);
    assert.deepEqual([all.totalCount, all.filteredCount], [4, 3]);

    assert.deepEqual(await find("searchQuery=saleae"), ["Analyser"]);
    assert.deepEqual(await find(`searchQuery=${encodeURIComponent("żx")}`), ["łamp"]);
    assert.deepEqual(await find("searchQuery=sn-7"), ["Meter"]);
    assert.deepEqual(await find("searchQuery=FUSE"), ["Meter"]);
    assert.deepEqual(await find("states=SOLD"), ["Old scope"]);
    assert.deepEqual(await find("states=SOLD&states=BROKEN"), ["Meter", "Old scope"]);
    assert.deepEqual(await find("category=logic_ANALYSERS"), ["Analyser"]);
    assert.deepEqual(await find(`locationId=${shelf.id}`), ["Analyser"]);
    assert.deepEqual(await find(`locationId=${room.id}`), []);
    assert.deepEqual(await find(`locationId=${room.id}&includeSublocations=true`), ["Analyser"]);
    await refused(calls.list("locationId=none"), 404, "location-not-found");
    assert.deepEqual(await find("warrantyEndsBefore=2027-03-02"), ["Analyser"]);
    assert.deepEqual(await find("warrantyEndsBefore=2027-03-03"), ["Analyser", "łamp"]);

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = await ok<Page>(calls.list(`pageSize=1&sortDir=desc${cursor ? `&cursor=${cursor}` : ""}`));
      seen.push(...names(page));
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(seen, ["Meter", "łamp", "Analyser"]);
  });
});

describe("who may see and change equipment", () => {
  test("another workspace's record is not found, by any call", async () => {
    const ours = await setup("eq-ours");
    const theirs = await setup("eq-theirs");
    const { id } = await ok<Equipment>(theirs.calls.create({ name: "Secret", locationId: theirs.shelf.id }));

    await refused(ours.calls.get(id), 404, "equipment-not-found");
    await refused(ours.calls.update(id, { name: "Mine" }), 404, "equipment-not-found");
    await refused(ours.calls.state(id, { state: "SOLD" }), 404, "equipment-not-found");
    await refused(ours.calls.delete(id), 404, "equipment-not-found");
    await refused(ours.calls.create({ name: "x", locationId: theirs.shelf.id }), 404, "location-not-found");
    assert.equal((await ok<Page>(ours.calls.list())).totalCount, 0);
    assert.equal((await ok<{ equipment: Equipment }>(theirs.calls.get(id))).equipment.name, "Secret");
  });

  test("reading and writing are two permissions, and the purchase needs that of purchase orders", async () => {
    const { calls, owner, workspaceId } = await setup("eq-rights");
    const { id } = await ok<Equipment>(calls.create({ name: "Meter", purchase: { netPrice: "10", currency: "EUR" } }));
    const reader = api(await tokenWith(owner.id, workspaceId, ["equipment:read"]));
    const writer = api(await tokenWith(owner.id, workspaceId, ["equipment:write"]));
    const buyer = api(await tokenWith(owner.id, workspaceId, ["equipment:read", "purchase-orders:read"]));
    const nobody = api(await tokenWith(owner.id, workspaceId, ["parts:read", "parts:write"]));

    for (const call of [nobody.list(), nobody.get(id), writer.list(), writer.get(id)]) {
      await refused(call, 403, "permission-denied");
    }
    for (const call of [
      reader.create({ name: "x" }),
      reader.update(id, { name: "x" }),
      reader.state(id, { state: "BROKEN" }),
      reader.delete(id)
    ]) {
      await refused(call, 403, "permission-denied");
    }
    assert.equal((await ok<{ equipment: Equipment }>(reader.get(id))).equipment.purchase, null);
    assert.equal((await ok<Page>(reader.list())).items[0].purchase, null);
    assert.equal((await ok<Equipment>(writer.update(id, { name: "Meter 2" }))).purchase, null);
    assert.equal((await ok<{ equipment: Equipment }>(buyer.get(id))).equipment.purchase?.netPrice, "10.00");
  });

  test("the migration gives the roles that exist already their rights, and no role of the owner's making", async () => {
    const { workspaceId } = await setup("eq-migration");
    const own = await prisma.role.create({ data: { workspaceId, name: "viewer", isSystem: false } });
    await prisma.rolePermission.deleteMany({
      where: { role: { workspaceId }, permissionKey: { startsWith: "equipment:" } }
    });
    const migration = readFileSync("prisma/migrations/20270101153000_equipment/migration.sql", "utf8");
    const grants = migration.slice(migration.indexOf('INSERT INTO "RolePermission"'));
    await prisma.$executeRawUnsafe(grants);
    // Running it once more changes nothing.
    await prisma.$executeRawUnsafe(grants);

    const rights = async (where: { name: string } | { id: string }) =>
      (
        await prisma.rolePermission.findMany({
          where: { role: { workspaceId, ...where }, permissionKey: { startsWith: "equipment:" } },
          orderBy: { permissionKey: "asc" }
        })
      ).map(({ permissionKey }) => permissionKey);
    assert.deepEqual(await rights({ name: "reader" }), ["equipment:read"]);
    assert.deepEqual(await rights({ name: "editor" }), ["equipment:read", "equipment:write"]);
    assert.deepEqual(await rights({ name: "owner" }), [], "the owner role holds admin, which covers both");
    assert.deepEqual(await rights({ id: own.id }), []);
  });
});

describe("what equipment keeps from being removed", () => {
  const location = (token: string, id: string) => ({
    archive: () =>
      updateLocationRoute(request(`http://localhost/api/v1/locations/${id}`, "PATCH", token, { isArchived: true }), params(id)),
    group: () =>
      updateLocationRoute(request(`http://localhost/api/v1/locations/${id}`, "PATCH", token, { isAssignable: false }), params(id)),
    delete: () => deleteLocationRoute(request(`http://localhost/api/v1/locations/${id}`, "DELETE", token), params(id))
  });

  test("a location with equipment is neither archived nor deleted; once it is sold, it can be archived", async () => {
    const { calls, token, shelf, drawer } = await setup("eq-location");
    const { id } = await ok<Equipment>(calls.create({ name: "Scope", locationId: shelf.id }));
    const held = location(token, shelf.id);

    await refused(held.archive(), 409, "location-has-equipment");
    await refused(held.group(), 409, "location-has-equipment");
    await refused(held.delete(), 409, "location-has-equipment");
    // Lent equipment still belongs there.
    await ok(calls.state(id, { state: "LENT", lentTo: "Alex" }));
    await refused(held.archive(), 409, "location-has-equipment");

    await ok(calls.state(id, { state: "SOLD" }));
    await refused(held.delete(), 409, "location-in-use");
    await ok(held.archive());
    await ok(location(token, drawer.id).delete());

    // With the record its history goes, and nothing names the location any more.
    await ok(calls.delete(id));
    await ok(held.delete());
  });

  test("an organization named by equipment is not deleted", async () => {
    const { calls, token, addSupplier } = await setup("eq-organization");
    const supplier = await addSupplier("Shop");
    const scope = await ok<Equipment>(
      calls.create({ name: "Scope", manufacturerName: "Rigol", purchase: { supplierId: supplier.id } })
    );
    const remove = (id: string) =>
      deleteOrganizationRoute(request(`http://localhost/api/v1/organizations/${id}`, "DELETE", token), params(id));

    await refused(remove(supplier.id), 409, "referenced-by-equipment");
    await refused(remove(scope.manufacturerId!), 409, "referenced-by-equipment");
    await ok(calls.delete(scope.id));
    await ok(remove(supplier.id));
    await ok(remove(scope.manufacturerId!));
  });

  test("a location or a supplier that goes at the same moment leaves no record without it", async () => {
    const { workspaceId, owner, addLocation, addSupplier } = await setup("eq-race");
    const by = { workspaceId, userId: owner.id };

    for (let round = 0; round < 6; round += 1) {
      const bin = await addLocation(`Bin ${round} ${uniqueSuffix()}`);
      const shop = await addSupplier(`Shop ${round} ${uniqueSuffix()}`);
      const archives = round % 2 === 0;
      const [placed, locationGone, bought, shopGone] = await Promise.allSettled([
        createEquipment({ ...by, name: "Placed", locationId: bin.id }),
        archives
          ? patchStorageLocation({ workspaceId, id: bin.id, isArchived: true })
          : deleteStorageLocation({ workspaceId, locationId: bin.id }),
        createEquipment({ ...by, name: "Bought", purchase: { supplierId: shop.id } }),
        deleteOrganizationForWorkspace({ ...by, id: shop.id })
      ]);

      assert.notEqual(placed.status, locationGone.status, "exactly one of placing and removing the location succeeds");
      assert.equal(shopGone.status, "fulfilled");
      const deleted = shopGone.status === "fulfilled" && shopGone.value.ok;
      assert.equal(bought.status, deleted ? "rejected" : "fulfilled");
      if (bought.status === "rejected") assert.match(String(bought.reason), /supplier-not-found/);
      if (placed.status === "rejected") assert.match(String(placed.reason), /location-(archived|not-found)/);
    }
  });
});

describe("the database holds the same rules", () => {
  test("a write past the app is refused", async () => {
    const { workspaceId, shelf } = await setup("eq-checks");
    const add = (data: Body) => prisma.equipment.create({ data: { workspaceId, name: "x", ...data } });

    await assert.rejects(add({ quantity: 0 }), /Equipment_quantity_positive/);
    await assert.rejects(add({ purchasePrice: -1, purchaseCurrency: "EUR" }), /amount-below-zero/);
    const { id } = await add({ purchasePrice: 1, purchaseCurrency: "EUR" });
    await assert.rejects(
      prisma.$executeRaw`UPDATE "Equipment" SET "purchasePrice" = 'NaN' WHERE id = ${id}`,
      /value-not-a-number|Equipment_numbers_not_nan/
    );
    await assert.rejects(add({ purchasePrice: 1 }), /Equipment_price_with_currency/);
    await assert.rejects(
      add({ purchasePrice: 1, purchaseNetPrice: 1, purchaseCurrency: "EUR" }),
      /Equipment_net_with_gross/
    );
    await assert.rejects(add({ purchaseNetPrice: 1, purchaseGrossPrice: 1 }), /Equipment_net_with_price/);
    await assert.rejects(add({ state: "LENT" }), /Equipment_lent_to_somebody/);
    await assert.rejects(add({ lentTo: "Alex" }), /Equipment_lent_to_somebody/);
    await assert.rejects(add({ state: "SOLD", locationId: shelf.id }), /Equipment_gone_holds_no_location/);
  });
});

describe("equipment over MCP", () => {
  test("the same life of a record, and a question before it is deleted only where one can be asked", async () => {
    const { token, shelf } = await setup("eq-mcp");
    const client = new Client({ name: "oso-integration-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
        requestInit: { headers: bearer(token) },
        fetch: async (input, init) => mcpPost(new Request(input, init))
      })
    );
    const call = async <T>(name: string, args: Body) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, JSON.stringify(result.content));
      return result.structuredContent as T;
    };

    const { id } = await call<Equipment>("create_equipment", { name: "Probe", quantity: 4, locationId: shelf.id });
    await call("update_equipment", { id, category: "Probes", quantity: 3, changeNote: "One broke" });
    assert.equal((await call<Equipment>("change_equipment_state", { id, state: "LENT", lentTo: "Alex" })).lentTo, "Alex");
    await call("change_equipment_state", { id, state: "WORKING" });
    assert.deepEqual(
      names(await call<Page>("list_equipment", { category: "probes", states: ["WORKING"], locationId: shelf.id })),
      ["Probe"]
    );
    const { history } = await call<{ history: HistoryEntry[] }>("get_equipment", { id });
    assert.deepEqual(history.map(({ toState, toQuantity }) => [toState, toQuantity]), [
      ["WORKING", null],
      ["LENT", null],
      [null, 3],
      ["WORKING", 4]
    ]);
    assert.deepEqual(await call("delete_equipment", { id }), { id });
    const gone = await client.callTool({ name: "get_equipment", arguments: { id } });
    assert.equal(gone.isError, true);
    await client.close();
  });
});
