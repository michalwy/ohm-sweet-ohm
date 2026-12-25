// Before any module that loads Next.js: server actions need its request scope (isolation/requestScope.ts).
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { GET as listParts, POST as createPart } from "../../src/app/api/v1/parts/route";
import {
  DELETE as deletePart,
  GET as getPart,
  PATCH as updatePart
} from "../../src/app/api/v1/parts/[id]/route";
import { uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture, partRequest, withId, withMcp } from "./partScreenFixture";

/**
 * The part that replaces a part (#629, the owner's decisions of 2026-12-25): one per part, of the
 * same workspace, shown from both sides, never a loop, and information only.
 */

type Reference = { id: string; catalogNumber: string; manufacturerName: string };
type Part = Reference & { isArchived: boolean; replacedBy: Reference | null; replaces: Reference[] };
type ErrorBody = { error: { code: string } };

async function createFixture(label: string) {
  const fixture = await createPartScreenFixture(label);
  const { token, unitId } = fixture;

  async function create(name: string, fields: Record<string, unknown> = {}) {
    const response = await createPart(
      partRequest("/parts", token, "POST", {
        catalogNumber: `${name}-${uniqueSuffix()}`,
        manufacturerName: "Acme",
        unitId,
        ...fields
      })
    );
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()) as Part;
  }

  const patch = (id: string, body: unknown) =>
    updatePart(partRequest(`/parts/${id}`, token, "PATCH", body), withId(id));

  async function read(id: string) {
    const response = await getPart(partRequest(`/parts/${id}`, token), withId(id));
    assert.equal(response.status, 200);
    return (await response.json()) as Part;
  }

  async function refusal(response: Response) {
    return [response.status, ((await response.json()) as ErrorBody).error.code];
  }

  return { ...fixture, create, patch, read, refusal };
}

const reference = ({ id, catalogNumber, manufacturerName }: Reference) => ({ id, catalogNumber, manufacturerName });

describe("the part that replaces a part (#629)", () => {
  test("the part dialog sets, keeps and clears it, and the list shows both sides", async () => {
    const { create, screenCreate, screenUpdate, screenList } = await createFixture("replacement-screen");
    const next = await create("NEW");
    const created = await screenCreate(`OLD-${uniqueSuffix()}`, { replacedById: next.id });
    assert.ok(created.ok);
    assert.deepEqual(created.part.replacedBy, reference(next));

    const old = created.part;
    const listed = new Map((await screenList()).items.map((part) => [part.id, part]));
    assert.deepEqual(listed.get(old.id)?.replacedBy, reference(next));
    assert.deepEqual(listed.get(old.id)?.replaces, []);
    assert.deepEqual(listed.get(next.id)?.replaces, [reference(old)]);
    assert.equal(listed.get(next.id)?.replacedBy, null);

    // A form without the field leaves it alone.
    const kept = await screenUpdate(old, { description: "Changed" });
    assert.ok(kept.ok);
    assert.equal(kept.part.replacedBy?.id, next.id);

    const loop = await screenUpdate(next, { replacedById: old.id });
    assert.ok(!loop.ok);
    assert.equal(loop.error, "part-replacement-loop");

    const cleared = await screenUpdate(old, { replacedById: "" });
    assert.ok(cleared.ok);
    assert.equal(cleared.part.replacedBy, null);
  });

  test("REST and the tools set, read from both sides and clear it; several parts may have the same one", async () => {
    const { token, create, patch, read } = await createFixture("replacement-api");
    const next = await create("NEW");
    const first = await create("A", { replacedById: next.id });
    const second = await create("B");
    assert.deepEqual(first.replacedBy, reference(next));

    await withMcp(token, async (call) => {
      const updated = await call("update_part", { id: second.id, replacedById: next.id });
      assert.deepEqual((updated.data as Part).replacedBy, reference(next));

      const seen = (await call("get_part", { id: next.id })).data as Part;
      assert.deepEqual(seen.replaces, [reference(first), reference(second)]);

      const cleared = await call("update_part", { id: second.id, replacedById: null });
      assert.equal((cleared.data as Part).replacedBy, null);
      assert.equal((await call("update_part", { id: next.id, replacedById: next.id })).error, "part-replacement-loop");
    });

    // Another change keeps it, and naming another part replaces the one before.
    await patch(first.id, { description: "Changed" });
    assert.equal((await read(first.id)).replacedBy?.id, next.id);
    await patch(first.id, { replacedById: second.id });
    assert.equal((await read(first.id)).replacedBy?.id, second.id);
    assert.deepEqual((await read(next.id)).replaces, []);
  });

  test("a part cannot replace itself, directly or through a chain", async () => {
    const { create, patch, read, refusal } = await createFixture("replacement-loop");
    const c = await create("C");
    const b = await create("B", { replacedById: c.id });
    const a = await create("A", { replacedById: b.id });

    for (const target of [a, b, c]) {
      assert.deepEqual(await refusal(await patch(c.id, { replacedById: target.id })), [409, "part-replacement-loop"]);
    }

    assert.equal((await read(c.id)).replacedBy, null);
    // A shortcut along the chain is no loop.
    assert.equal((await patch(a.id, { replacedById: c.id })).status, 200);
  });

  test("two changes made at once cannot close a loop between them", async () => {
    const { create, patch, read } = await createFixture("replacement-race");

    for (let round = 0; round < 5; round += 1) {
      const [a, b] = [await create("A"), await create("B")];
      const responses = await Promise.all([
        patch(a.id, { replacedById: b.id }),
        patch(b.id, { replacedById: a.id })
      ]);

      assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
      const sides = [await read(a.id), await read(b.id)];
      assert.equal(sides.filter((part) => part.replacedBy !== null).length, 1);
    }
  });

  test("a part of another workspace, or none at all, is refused, on create and on update", async () => {
    const mine = await createFixture("replacement-mine");
    const other = await createFixture("replacement-other");
    const part = await mine.create("A");
    const foreign = await other.create("B");

    for (const replacedById of [foreign.id, "no-such-part"]) {
      assert.deepEqual(
        await mine.refusal(await mine.patch(part.id, { replacedById })),
        [400, "invalid-replacement-part"]
      );
      const created = await createPart(
        partRequest("/parts", mine.token, "POST", {
          catalogNumber: `C-${uniqueSuffix()}`,
          manufacturerName: "Acme",
          unitId: mine.unitId,
          replacedById
        })
      );
      assert.deepEqual(await mine.refusal(created), [400, "invalid-replacement-part"]);
    }

    assert.equal((await mine.read(part.id)).replacedBy, null);
    assert.deepEqual((await other.read(foreign.id)).replaces, []);
  });

  test("archiving either part keeps the link; deleting either one ends it and keeps the other part", async () => {
    const { token, create, patch, read } = await createFixture("replacement-remove");
    const next = await create("NEW");
    const old = await create("OLD", { replacedById: next.id });
    const older = await create("OLDER", { replacedById: next.id });

    await patch(old.id, { isArchived: true });
    await patch(next.id, { isArchived: true });
    assert.equal((await read(old.id)).replacedBy?.id, next.id);
    assert.deepEqual((await read(next.id)).replaces, [reference(old), reference(older)]);

    const remove = (id: string) =>
      deletePart(partRequest(`/parts/${id}`, token, "DELETE"), withId(id));

    assert.equal((await remove(older.id)).status, 200);
    assert.deepEqual((await read(next.id)).replaces, [reference(old)]);
    assert.equal((await remove(next.id)).status, 200);
    const left = await read(old.id);
    assert.deepEqual([left.replacedBy, left.isArchived], [null, true]);
  });

  test("a workspace whose parts replace one another can be deleted", async () => {
    const { workspace, create } = await createFixture("replacement-workspace");
    const next = await create("NEW");
    await create("OLD", { replacedById: next.id });

    await prisma.part.deleteMany({ where: { workspaceId: workspace.id } });
    assert.equal(await prisma.part.count({ where: { workspaceId: workspace.id } }), 0);
  });

  test("it changes no stock, order or plan of either part", async () => {
    const { token, create, patch } = await createFixture("replacement-info");
    const [next, old] = [await create("NEW"), await create("OLD")];
    const figures = async () =>
      ((await (await listParts(partRequest("/parts", token))).json()) as { items: Record<string, unknown>[] }).items.map(
        (part) => Object.fromEntries(Object.entries(part).filter(([name]) => !name.startsWith("replace")))
      );
    const before = await figures();

    await patch(old.id, { replacedById: next.id });
    assert.deepEqual(await figures(), before);
  });
});
