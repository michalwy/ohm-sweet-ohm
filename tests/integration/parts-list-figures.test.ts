import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { test } from "node:test";

import { GET as listParts } from "../../src/app/api/v1/parts/route";
import { GET as getPart } from "../../src/app/api/v1/parts/[id]/route";
import type { PermissionKey } from "../../src/server/access-control/permissions";
import { getPartsListFilterDataForWorkspace } from "../../src/server/parts/listActions";
import type { PartFigure } from "../../src/server/parts/partFigurePermissions";
import { prisma } from "./ownerPrisma";
import { createPartScreenFixture, partRequest, withId, withMcp } from "./partScreenFixture";

/** Each figure of the parts list that comes from other records needs the right to read those. */

type Figures = Record<PartFigure, string | null> & { id: string; currentStock: string | null };
type Page = { items: Figures[] };

const FIGURES: PartFigure[] = ["plannedQuantity", "onOrderQuantity", "inProductionQuantity", "balanceQuantity"];
/** The smallest custom role that can work on the parts screen. */
const PARTS: PermissionKey[] = ["parts:read", "parts:write", "organizations:read"];

const CASES: Array<{ name: string; permissions: PermissionKey[]; readable: PartFigure[] }> = [
  { name: "parts only", permissions: [], readable: [] },
  { name: "shopping lists", permissions: ["shopping-lists:read"], readable: ["plannedQuantity"] },
  { name: "purchase orders", permissions: ["purchase-orders:read"], readable: ["onOrderQuantity"] },
  { name: "builds", permissions: ["builds:read"], readable: ["inProductionQuantity"] },
  {
    name: "purchase orders and builds, not the inventory",
    permissions: ["purchase-orders:read", "builds:read"],
    readable: ["onOrderQuantity", "inProductionQuantity"]
  },
  {
    name: "the inventory, purchase orders and builds",
    permissions: ["inventory:read", "purchase-orders:read", "builds:read"],
    readable: ["onOrderQuantity", "inProductionQuantity", "balanceQuantity"]
  }
];

test("a custom role gets the figures it may read, on the screen, through REST and through MCP", async () => {
  const fixture = await createPartScreenFixture("figures");
  const { workspace, token } = fixture;
  const create = async (catalogNumber: string) => {
    const created = await fixture.screenCreate(catalogNumber);
    assert.ok(created.ok, JSON.stringify(created));
    return created.part.id;
  };
  // By every figure the second comes before the first; by number, the other way.
  const first = await create("A-1");
  const second = await create("B-1");
  await prisma.part.update({
    where: { id: second },
    data: { currentStock: 1, plannedQty: 7, onOrderQty: 30, inProductionQty: 4 }
  });
  const figures: Record<PartFigure, string> = {
    plannedQuantity: "7",
    onOrderQuantity: "30",
    inProductionQuantity: "4",
    balanceQuantity: "35"
  };

  for (const { name, permissions, readable } of CASES) {
    const role = await prisma.role.create({
      data: {
        workspaceId: workspace.id,
        name: `custom ${name}`,
        permissions: { create: [...PARTS, ...permissions].map((permissionKey) => ({ permissionKey })) }
      }
    });
    await prisma.workspaceMemberRole.updateMany({
      where: { workspaceMember: { workspaceId: workspace.id } },
      data: { roleId: role.id }
    });
    const unreadable = FIGURES.filter((figure) => !readable.includes(figure));
    const check = (part: Figures | undefined, where: string) => {
      assert.ok(part, `${name}, ${where}`);
      for (const figure of FIGURES) {
        assert.equal(part[figure], readable.includes(figure) ? figures[figure] : null, `${name}, ${where}: ${figure}`);
      }
    };
    const find = ({ items }: Page) => items.find((part) => part.id === second);

    check(find(await fixture.screenList()), "the screen");
    check(find(await fixture.screenList({ pinnedId: second })), "a part opened by its link");
    const saved = await fixture.screenUpdate({ id: second, catalogNumber: "B-1" }, { description: name });
    assert.ok(saved.ok, JSON.stringify(saved));
    check(saved.part, "a part saved on the screen");
    const filterData = await fixture.asScreenUser(() => getPartsListFilterDataForWorkspace({ workspaceSlug: workspace.slug }));
    assert.ok(filterData.ok);
    assert.deepEqual([...filterData.unreadableFigures].sort(), [...unreadable].sort(), name);

    check(find((await (await listParts(partRequest("/parts", token))).json()) as Page), "GET /parts");
    check((await (await getPart(partRequest(`/parts/${second}`, token), withId(second))).json()) as Figures, "GET /parts/{id}");
    await withMcp(token, async (call) => {
      check(find((await call("list_parts", {})).data as Page), "list_parts");
      check((await call("get_part", { id: second })).data as Figures, "get_part");
    });

    for (const figure of FIGURES) {
      // Without the right the list stays in its own order, whatever stands around the name.
      const order = readable.includes(figure) ? [second, first] : [first, second];
      const ids = ({ items }: Page) => items.map((part) => part.id);
      for (const sortBy of [figure, ` ${figure} `]) {
        assert.deepEqual(ids(await fixture.screenList({ sortBy, sortDirection: "desc" })), order, `${name}: ${sortBy}`);
      }
      const sorted = await listParts(partRequest(`/parts?sortBy=${figure}&sortDir=desc`, token));
      assert.deepEqual(ids((await sorted.json()) as Page), order, `${name}, GET /parts: ${figure}`);
    }
  }
});
