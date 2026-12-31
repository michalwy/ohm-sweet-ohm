// Must come first: it installs the query-counting client the app's Prisma module then uses.
import { countQueries, queryCountingPrisma } from "./queryCounter";
// Before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import {
  addBomLine,
  openBomForm,
  placeBomRefusals,
  readBomForm,
  rebaseBomForm,
  setLineField,
  setLineSpec,
  type BomRecord
} from "../../src/lib/bomForm";
import { saveBomAction } from "../../src/server/designs/bomActions";
import {
  createBomLineItem,
  deleteBomLineItem,
  getBomLineItems,
  updateBomLineItem,
  type BomLineItemInput
} from "../../src/server/designs/bomLineItems";
import { saveBom, type BomSaveRefusal, type SaveBomInput, type SeenBomLine } from "../../src/server/designs/bomSave";
import { createDesign, updateDesignRevision } from "../../src/server/designs/designs";
import { SaveRefusedError } from "../../src/server/recordSave";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";
import { signInAsOwner } from "./signedInOwner";

/**
 * The save of a whole bill of materials (#809): a revision's notes and its lines in one step or nothing at
 * all, by the rules of the single calls, with every refused place named and nothing of somebody else's
 * taken back.
 */

after(() => queryCountingPrisma.$disconnect());

async function setup() {
  const { workspace, owner } = await createApiTestWorkspace("bom-save");
  const workspaceId = workspace.id;
  const suffix = uniqueSuffix();
  const named = (name: string) => ({ workspaceId, name: `${name} ${suffix}`, normalizedName: `${name}-${suffix}` });
  const unit = await prisma.unit.create({ data: { ...named("m"), symbol: "m", allowsFraction: true } });
  const maker = await prisma.organization.create({ data: named("maker") });
  const part = (catalogNumber: string, divisible: boolean) =>
    prisma.part.create({ data: { workspaceId, unitId: unit.id, manufacturerId: maker.id, catalogNumber, divisible } });
  const [chip, wire] = [await part("CHIP", false), await part("WIRE", true)];
  const resistors = await prisma.partCategory.create({ data: { workspaceId, name: "Resistors" } });
  const resistance = await prisma.attribute.create({ data: { ...named("resistance"), type: "QUANTITY", baseUnitSymbol: "Ω" } });
  const mounting = await prisma.attribute.create({
    data: {
      ...named("mounting"),
      type: "CHOICE",
      choiceOptions: { create: ["SMD", "THT"].map((label) => ({ label, normalizedLabel: label.toLowerCase() })) }
    }
  });
  const design = await createDesign({
    userId: owner.id,
    workspaceId,
    workspaceName: workspace.name,
    name: "Board",
    catalogNumber: "BOARD",
    unitId: unit.id
  });
  assert.ok(design.ok);
  const { id: revisionId } = await prisma.designRevision.findFirstOrThrow({ where: { workspaceId } });
  return {
    workspace,
    workspaceId,
    userId: owner.id,
    revisionId,
    chip: chip.id,
    wire: wire.id,
    resistors: resistors.id,
    resistance: resistance.id,
    mounting: mounting.id
  };
}

type Fixture = Awaited<ReturnType<typeof setup>>;
type Lines = NonNullable<SaveBomInput["lines"]>;
type NewLine = NonNullable<Lines["added"]>[number];

const save = (f: Fixture, input: Omit<SaveBomInput, "workspaceId" | "userId" | "revision"> & { notes?: { seen: string | null; set: string | null } }) =>
  saveBom({
    workspaceId: f.workspaceId,
    userId: f.userId,
    revision: {
      id: f.revisionId,
      ...(input.notes && { change: { seen: { notes: input.notes.seen }, set: { notes: input.notes.set } } })
    },
    lines: input.lines
  });

const matched = (f: Fixture, ohms: string, mounting?: string): NewLine["spec"] => ({
  categoryId: f.resistors,
  pinnedPartId: null,
  matchers: [
    { attributeId: f.resistance, operator: "GTE", rawValue: ohms },
    ...(mounting ? [{ attributeId: f.mounting, operator: "EQ" as const, rawValue: mounting }] : [])
  ]
});
const pinned = (partId: string): NewLine["spec"] => ({ categoryId: null, pinnedPartId: partId, matchers: [] });
const fresh = (designators: string, spec: NewLine["spec"], more: Partial<NewLine> = {}): NewLine => ({
  designators,
  quantityPerDesignator: "1",
  spec,
  ...more
});

async function read(f: Fixture): Promise<BomRecord> {
  const { id, notes } = await prisma.designRevision.findUniqueOrThrow({ where: { id: f.revisionId } });
  return { revision: { id, notes }, parameters: [], lines: await getBomLineItems({ userId: f.userId, workspaceId: f.workspaceId, revisionId: id }) };
}

const seenOf = (line: BomRecord["lines"][number]): SeenBomLine => ({
  designators: line.designators,
  quantityPerDesignator: line.quantityPerDesignator,
  notes: line.notes,
  spec: {
    categoryId: line.category?.id ?? null,
    pinnedPartId: line.pinnedPart?.id ?? null,
    matchers: line.matchers.map(({ attributeId, operator, displayValue }) => ({ attributeId, operator, value: displayValue }))
  }
});
const change = (line: BomRecord["lines"][number], set: Partial<NewLine>) => ({ id: line.id, seen: seenOf(line), set });

async function shown(f: Fixture) {
  const { revision, lines } = await read(f);
  return [
    revision.notes,
    ...lines.map((line) => [
      line.designators,
      line.quantity,
      line.quantityPerDesignator,
      line.pinnedPart?.catalogNumber ?? line.category?.name ?? null,
      line.matchers.map(({ operator, displayValue }) => `${operator} ${displayValue}`),
      line.notes
    ])
  ];
}

/** Three lines: a matched one, a chip and half a metre of wire each. */
async function fill(f: Fixture) {
  await save(f, {
    notes: { seen: null, set: "First" },
    lines: {
      added: [
        fresh("R1-R4", matched(f, "10k", "smd"), { notes: "metal film" }),
        fresh("U1", pinned(f.chip)),
        fresh("W1, W2", pinned(f.wire), { quantityPerDesignator: "0.5" })
      ]
    }
  });
  return read(f);
}
const FILLED = [
  "First",
  ["R1-R4", 4, "1", "Resistors", ["GTE 10 kΩ", "EQ SMD"], "metal film"],
  ["U1", 1, "1", "CHIP", [], null],
  ["W1, W2", 2, "0.5", "WIRE", [], null]
];

async function refusals(run: Promise<unknown>): Promise<BomSaveRefusal[]> {
  try {
    await run;
  } catch (error) {
    assert.ok(error instanceof SaveRefusedError, String(error));
    return error.refusals;
  }
  throw new assert.AssertionError({ message: "the save was not refused" });
}

describe("saving a whole bill of materials", () => {
  test("notes, added, changed and removed lines go in one step, new ones last and in order", async () => {
    const f = await setup();
    const { lines } = await fill(f);
    assert.deepEqual(await shown(f), FILLED);
    const [first, second, third] = lines;
    await save(f, {
      notes: { seen: "First", set: " " },
      lines: {
        changed: [
          change(first!, { designators: " R1, R2 ", spec: matched(f, "22k") }),
          change(third!, { quantityPerDesignator: "0.75", notes: " red " })
        ],
        removed: [{ id: second!.id, seen: seenOf(second!) }],
        added: [fresh("C1", { categoryId: f.resistors, matchers: [] }), fresh("X1", pinned(f.chip), { quantityPerDesignator: "2" })]
      }
    });
    assert.deepEqual(await shown(f), [
      null,
      ["R1, R2", 2, "1", "Resistors", ["GTE 22 kΩ"], "metal film"],
      ["W1, W2", 2, "0.75", "WIRE", [], "red"],
      ["C1", 1, "1", "Resistors", [], null],
      ["X1", 1, "2", "CHIP", [], null]
    ]);
    // The line stays the same one, which builds refer to.
    assert.equal((await read(f)).lines[0]!.id, first!.id);
  });

  test("it leaves what the single calls leave one after the other", async () => {
    const [f, g] = [await setup(), await setup()];
    const added = (x: Fixture) => [fresh("R9", matched(x, "1k", "THT"), { notes: "last" }), fresh("W3", pinned(x.wire), { quantityPerDesignator: "1.25" })];
    const respec = (x: Fixture) => ({ ...pinned(x.wire), categoryId: x.resistors });

    const [first, second] = (await fill(f)).lines;
    await save(f, {
      lines: { changed: [change(first!, { spec: respec(f) })], removed: [{ id: second!.id, seen: seenOf(second!) }], added: added(f) }
    });

    const base = { userId: g.userId, workspaceId: g.workspaceId };
    const [one, two] = (await fill(g)).lines;
    const whole: BomLineItemInput = { designators: one!.designators, notes: one!.notes, ...respec(g) };
    assert.ok((await deleteBomLineItem({ ...base, lineItemId: two!.id })).ok);
    assert.ok((await updateBomLineItem({ ...base, lineItemId: one!.id, input: whole })).ok);
    for (const { spec, ...line } of added(g)) {
      assert.ok((await createBomLineItem({ ...base, revisionId: g.revisionId, input: { ...line, ...spec } })).ok);
    }
    const stored = async (x: Fixture) =>
      (await prisma.bomLineItem.findMany({ where: { revisionId: x.revisionId }, orderBy: { sortOrder: "asc" }, include: { matchers: { orderBy: { operator: "asc" } } } })).map(
        ({ designators, quantity, quantityPerDesignator, sortOrder, notes, matchers }) => [
          designators,
          quantity,
          quantityPerDesignator.toFixed(),
          sortOrder,
          notes,
          matchers.map(({ operator, quantityBaseValue, displayValue, choiceOptionId }) => [operator, quantityBaseValue?.toFixed(), displayValue, choiceOptionId !== null])
        ]
      );
    assert.deepEqual(await shown(f), await shown(g));
    assert.deepEqual(await stored(f), await stored(g));
  });

  test("one bad line among many refuses them all, and every bad place is named", async () => {
    const f = await setup();
    const { lines } = await fill(f);
    const [first, second, third] = lines;
    const elsewhere = await setup();

    assert.deepEqual(
      await refusals(
        save(f, {
          notes: { seen: "First", set: "typed" },
          lines: { changed: [change(first!, { designators: "R1-R8" }), change(second!, { quantityPerDesignator: "0.5" })], added: [fresh("C1", pinned(f.wire))] }
        })
      ),
      [{ on: "line", list: "changed", index: 1, fields: ["quantityPerDesignator"], code: "fractional-quantity-not-allowed" }]
    );
    assert.deepEqual(
      await refusals(
        save(f, {
          lines: {
            removed: [{ id: second!.id, seen: seenOf(second!) }],
            changed: [
              change(first!, { designators: "R1, R3-R5, R4" }),
              change(second!, { notes: "gone" }),
              // Half a metre each stays, of a part that is not divisible.
              change(third!, { spec: pinned(f.chip) })
            ],
            added: [
              fresh(" ", pinned(elsewhere.chip), { quantityPerDesignator: "0" }),
              fresh("R5-R1", {
                categoryId: elsewhere.resistors,
                pinnedPartId: null,
                matchers: [
                  { attributeId: f.resistance, operator: "EQ", rawValue: "10 V" },
                  { attributeId: f.mounting, operator: "GT", rawValue: "SMD" },
                  { attributeId: f.resistance, operator: "EQ", rawValue: "1k" },
                  { attributeId: elsewhere.mounting, operator: "EQ", rawValue: "SMD" }
                ]
              })
            ]
          }
        })
      ),
      [
        { on: "line", list: "changed", index: 1, fields: [], code: "line-item-not-found" },
        { on: "line", list: "changed", index: 0, fields: ["designators"], code: "duplicate-designator" },
        { on: "line", list: "changed", index: 2, fields: ["quantityPerDesignator"], code: "fractional-quantity-not-allowed" },
        { on: "line", list: "added", index: 0, fields: ["designators"], code: "designators-required" },
        { on: "line", list: "added", index: 0, fields: ["quantityPerDesignator"], code: "invalid-quantity-per-designator" },
        { on: "line", list: "added", index: 0, fields: ["pinnedPart"], code: "part-not-found" },
        { on: "line", list: "added", index: 1, fields: ["designators"], code: "invalid-range" },
        { on: "line", list: "added", index: 1, fields: ["matchers.0"], code: "invalid-quantity-unit" },
        { on: "line", list: "added", index: 1, fields: ["matchers.1"], code: "invalid-operator-for-type" },
        { on: "line", list: "added", index: 1, fields: ["matchers.2"], code: "duplicate-matcher-attribute" },
        { on: "line", list: "added", index: 1, fields: ["matchers.3"], code: "attribute-not-found" },
        { on: "line", list: "added", index: 1, fields: ["category"], code: "category-not-found" }
      ]
    );
    assert.deepEqual(await shown(f), FILLED);

    // Neither another workspace's revision nor a line of another revision.
    assert.deepEqual(await refusals(save({ ...f, revisionId: elsewhere.revisionId }, {})), [
      { on: "revision", fields: [], code: "revision-not-found" }
    ]);
    const other = await prisma.designRevision.findUniqueOrThrow({ where: { id: f.revisionId } });
    const next = await prisma.designRevision.create({ data: { workspaceId: f.workspaceId, designId: other.designId, revisionNumber: 2 } });
    assert.deepEqual(await refusals(save({ ...f, revisionId: next.id }, { lines: { changed: [change(first!, { notes: "x" })] } })), [
      { on: "line", list: "changed", index: 0, fields: [], code: "line-item-not-found" }
    ]);
  });

  test("a line changed by another call while the dialog was open is not written over", async () => {
    const f = await setup();
    const base = { userId: f.userId, workspaceId: f.workspaceId };
    const opened = await fill(f);
    const [first, second, third] = opened.lines;
    let form = setLineField({ ...openBomForm(opened), notes: "Mine" }, first!.id, "designators", "R1");
    form = setLineSpec(form, first!.id, { ...form.lines[0]!.spec, matchers: [] });
    form = setLineField(setLineField(form, second!.id, "notes", "mine"), third!.id, "notes", "mine");

    // Meanwhile: notes, the first line's matchers, the second line's designators; the third is gone, one is new.
    assert.ok((await updateDesignRevision({ ...base, revisionId: f.revisionId, notes: "Theirs" })).ok);
    const theirs = { designators: "R1-R4", notes: "metal film", ...matched(f, "47k") };
    assert.ok((await updateBomLineItem({ ...base, lineItemId: first!.id, input: theirs })).ok);
    assert.ok((await updateBomLineItem({ ...base, lineItemId: second!.id, input: { designators: "U1, U2", ...pinned(f.chip) } })).ok);
    assert.ok((await deleteBomLineItem({ ...base, lineItemId: third!.id })).ok);
    assert.ok((await createBomLineItem({ ...base, revisionId: f.revisionId, input: { designators: "D1", ...pinned(f.chip) } })).ok);
    const before = await shown(f);

    const sent = readBomForm(form);
    const refused = await refusals(saveBom({ ...base, ...sent.input }));
    assert.deepEqual(placeBomRefusals(refused, form, sent.places), [
      { line: null, fields: ["notes"], code: "changed-meanwhile" },
      { line: third!.id, fields: [], code: "line-item-not-found" },
      { line: first!.id, fields: ["spec"], code: "changed-meanwhile" }
    ]);
    assert.deepEqual(await shown(f), before);

    // On the BOM as it is now, what was typed goes in and the rest of theirs stays.
    await saveBom({ ...base, ...readBomForm(rebaseBomForm(form, await read(f))).input });
    assert.deepEqual(await shown(f), [
      "Mine",
      ["R1", 1, "1", "Resistors", [], "metal film"],
      ["U1, U2", 2, "1", "CHIP", [], "mine"],
      ["D1", 1, "1", "CHIP", [], null],
      ["W1, W2", 2, "0.5", "WIRE", [], "mine"]
    ]);

    // What is removed must be as it was seen in every field.
    const seen = await read(f);
    await prisma.attributeChoiceOption.updateMany({ where: { attributeId: f.mounting, label: "SMD" }, data: { label: "Surface" } });
    assert.ok((await updateBomLineItem({ ...base, lineItemId: first!.id, input: { designators: "R1", ...matched(f, "1k", "Surface") } })).ok);
    assert.deepEqual(await refusals(save(f, { lines: { removed: [{ id: first!.id, seen: seenOf(seen.lines[0]!) }] } })), [
      { on: "line", list: "removed", index: 0, fields: ["spec", "notes"], code: "changed-meanwhile" }
    ]);
  });

  test("saves and single calls at once: none is lost without a refusal", async () => {
    const f = await setup();
    const { lines } = await fill(f);
    const base = { userId: f.userId, workspaceId: f.workspaceId };
    const [first, , third] = lines;
    const results = await Promise.allSettled([
      ...["R1", "R2"].map((designators) =>
        save(f, { lines: { changed: [change(first!, { designators }), change(third!, { spec: pinned(f.wire) })], added: [fresh(`Q${designators}`.replace("R", ""), pinned(f.wire), { quantityPerDesignator: "0.5" })] } })
      ),
      updateBomLineItem({ ...base, lineItemId: third!.id, input: { designators: "W1", quantityPerDesignator: "0.5", ...pinned(f.wire) } }),
      createBomLineItem({ ...base, revisionId: f.revisionId, input: { designators: "D1", quantityPerDesignator: "0.5", ...pinned(f.wire) } })
    ]);
    assert.deepEqual(results.slice(0, 2).map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
    for (const result of results.slice(2)) assert.ok(result.status === "fulfilled" && "ok" in result.value && result.value.ok);
    const rows = await prisma.bomLineItem.findMany({ where: { revisionId: f.revisionId }, orderBy: { sortOrder: "asc" } });
    assert.deepEqual(rows.map(({ sortOrder }) => sortOrder), [0, 1, 2, 3, 4]);
  });

  test("the number of statements does not grow with the lines", async () => {
    const count = async (size: number) => {
      const f = await setup();
      const third = Math.floor(size / 3);
      const line = (index: number) => fresh(`R${index + 1}`, index % 2 ? matched(f, `${index + 1}k`, "SMD") : pinned(f.wire));
      await save(f, { lines: { added: Array.from({ length: size }, (_, index) => line(index)) } });
      const { lines } = await read(f);
      return countQueries(() =>
        save(f, {
          notes: { seen: null, set: "typed" },
          lines: {
            removed: lines.slice(0, third).map((one) => ({ id: one.id, seen: seenOf(one) })),
            changed: lines.slice(third).map((one) => change(one, { designators: `${one.designators}, C1`, spec: matched(f, "3k", "THT") })),
            added: Array.from({ length: size }, (_, index) => line(size + index))
          }
        })
      );
    };
    const [few, many] = [await count(6), await count(100)];
    console.log(`save: ${few.queries} statements for 6 lines, ${many.queries} for 100`);
    assert.equal(many.queries, few.queries);
    assert.equal(many.roundTrips, few.roundTrips);
  });

  test("the app's action saves what the dialog sends, and passes every refused place on", async () => {
    const f = await setup();
    const cookie = await signInAsOwner(f.workspaceId);
    const act = (input: Pick<SaveBomInput, "revision" | "lines">) =>
      runInRequest(cookie, () => saveBomAction({ workspaceSlug: f.workspace.slug, ...input }));

    const added = addBomLine(openBomForm(await read(f)));
    const typed = setLineField({ ...added.form, notes: "From the dialog" }, added.key, "designators", "U1");
    const { input } = readBomForm(typed);
    assert.deepEqual(await act(input).then(({ ok }) => ok), true);
    assert.deepEqual(await shown(f), ["From the dialog", ["U1", 1, "1", null, [], null]]);

    // Sent again, its notes are no longer what they were.
    const refused = await act(input);
    assert.ok(!refused.ok);
    assert.equal(refused.error, "changed-meanwhile");
    assert.deepEqual(refused.refusals, [{ on: "revision", fields: ["notes"], code: "changed-meanwhile" }]);
  });
});
