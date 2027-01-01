import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildPartsListColumnDefs,
  buildPartsListColumns,
  type PartsListColumnsCopy
} from "@/app/parts-list-columns";
import { PERMISSIONS, type PermissionKey } from "@/server/access-control/permissions";
import { getUnreadablePartFigures, PART_FIGURE_PERMISSIONS, type PartFigure } from "@/server/parts/partFigurePermissions";

/** Planned, on order, in production and balance are columns for those who may read them (#890). */

const FIGURES = Object.keys(PART_FIGURE_PERMISSIONS) as PartFigure[];
const copy = new Proxy({}, { get: (_, key) => String(key) }) as PartsListColumnsCopy;

function shown(unreadableFigures: PartFigure[]) {
  const offered = buildPartsListColumnDefs({ copy, unreadableFigures, workspaceAttributes: [] }).map(({ id }) => id);
  const drawn = buildPartsListColumns({
    mode: "picker",
    copy,
    unreadableFigures,
    workspaceAttributes: [],
    selectedPartIds: new Set(),
    alreadyAddedPartIds: new Set(),
    onToggle: () => {}
  }).map((column) => column.id ?? ("accessorKey" in column ? String(column.accessorKey) : ""));

  return { offered, drawn };
}

test("a figure's column is neither offered nor drawn without the right to read it, the others stay", () => {
  const all = shown([]);

  for (const figure of FIGURES) {
    assert.ok(all.offered.includes(figure) && all.drawn.includes(figure), figure);
    assert.deepEqual(shown([figure]), {
      offered: all.offered.filter((id) => id !== figure),
      drawn: all.drawn.filter((id) => id !== figure)
    });
  }
});

test("each missing right takes its own figures, and the balance needs three", () => {
  const without = (...denied: PermissionKey[]) =>
    getUnreadablePartFigures({
      permissions: new Set(PERMISSIONS.filter((permission) => permission !== "admin" && !denied.includes(permission)))
    });

  assert.deepEqual(getUnreadablePartFigures({ permissions: new Set<PermissionKey>(["admin"]) }), []);
  assert.deepEqual(without(), []);
  assert.deepEqual(without("shopping-lists:read"), ["plannedQuantity"]);
  assert.deepEqual(without("purchase-orders:read"), ["onOrderQuantity", "balanceQuantity"]);
  assert.deepEqual(without("builds:read"), ["inProductionQuantity", "balanceQuantity"]);
  assert.deepEqual(without("inventory:read"), ["balanceQuantity"]);
});
