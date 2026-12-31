import "server-only";

import type { PermissionKey } from "@/server/access-control/permissions";
import { actorHasPermission, type WorkspaceActor } from "@/server/access-control/actor";
import { makesPart } from "@/server/builds/buildOutput";
import { workspaceDb } from "@/server/db/prisma";
import { formatBuildLabel } from "@/server/inventory/stockReservedError";
import { getItemOutstanding, sumReplacements } from "@/server/purchase-orders/orderProgress";

/**
 * What a change of a part's unit would give another meaning to (#709, #747): no number is converted,
 * so 100 pieces in stock, on order or on a list become 100 metres there.
 */

/** Where a part's quantities or prices stand, besides its stock and its minimum stock. */
export type UnitChangeUseKind = "purchaseOrders" | "shoppingLists" | "designs" | "builds" | "supplierPrices";

export type UnitChangeUse = {
  kind: UnitChangeUseKind;
  /** The first few records, as they are shown elsewhere; empty when the actor may not read them. */
  names: string[];
  /** How many more there are; 0 when the actor may not read them. */
  more: number;
};

export type UnitChange = {
  stock: string;
  unit: string;
  newUnit: string;
  /** The minimum stock that would keep its number; null when there is none. */
  minimumStock: string | null;
  uses: UnitChangeUse[];
};

const NAMES_SHOWN = 5;

const USE_LABELS: Record<UnitChangeUseKind, string> = {
  purchaseOrders: "purchase orders",
  shoppingLists: "shopping lists",
  designs: "designs",
  builds: "builds",
  supplierPrices: "supplier prices"
};

/** A part with numbers in its old unit would change it without the caller having confirmed it. */
export class UnitChangeNotConfirmedError extends Error {
  readonly change: UnitChange;

  constructor(change: UnitChange) {
    super("unit-change-not-confirmed");
    this.change = change;
  }

  /** Passed on by the API, so a caller learns what would happen and how to confirm it. */
  get details(): Record<string, string> {
    const { stock, unit, newUnit } = this.change;
    const usedIn = formatUsedIn(this.change);
    const example = stock === "0" ? "100" : stock;
    const where = usedIn ? ", in every place usedIn names too" : "";

    return {
      stock,
      unit,
      newUnit,
      ...(usedIn ? { usedIn } : {}),
      suggestion: `The part's numbers stay the same: ${example} ${unit} become ${example} ${newUnit}${where}. Send confirmUnitChange true to change the unit anyway.`
    };
  }
}

/** "minimum stock 5; purchase orders PO-1, PO-2 and 3 more", or empty when it is used nowhere. */
function formatUsedIn({ minimumStock, uses }: UnitChange): string {
  return [
    ...(minimumStock ? [`minimum stock ${minimumStock}`] : []),
    ...uses.map(({ kind, names, more }) =>
      [USE_LABELS[kind], names.join(", "), more > 0 ? `and ${more} more` : ""].filter(Boolean).join(" ")
    )
  ].join("; ");
}

/**
 * Where a quantity or a price of the part stands that is still used: draft orders and ordered ones that
 * wait for the part, shopping lists, BOM lines pinned to it, builds that are not finished (which take
 * it, or make it) and supplier prices. What is received, closed, completed or cancelled is history and
 * does not count. An actor who may not read a kind of record learns that there are some, not which.
 */
export async function getUnitChangeUses(actor: WorkspaceActor, partId: string): Promise<UnitChangeUse[]> {
  const workspaceId = actor.workspace.id;
  const db = workspaceDb(workspaceId);

  const [orderItems, shoppingLists, revisions, builds, prices] = await Promise.all([
    db.purchaseOrderItem.findMany({
      where: { partId, purchaseOrder: { workspaceId, status: { in: ["DRAFT", "ORDERED"] } } },
      orderBy: [{ purchaseOrder: { createdAt: "desc" } }, { id: "asc" }],
      select: {
        id: true,
        quantity: true,
        receivedQuantity: true,
        undeliveredQuantity: true,
        returns: { select: { purchaseOrderItemId: true, replacedQuantity: true, awaitedQuantity: true } },
        purchaseOrder: { select: { id: true, orderNumber: true, status: true } }
      }
    }),
    db.shoppingList.findMany({
      where: { workspaceId, items: { some: { partId } } },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      select: { name: true }
    }),
    db.designRevision.findMany({
      where: { workspaceId, lineItems: { some: { pinnedPartId: partId } } },
      orderBy: [{ design: { name: "asc" } }, { designId: "asc" }, { revisionNumber: "desc" }],
      select: { revisionNumber: true, design: { select: { name: true } } }
    }),
    db.build.findMany({
      where: {
        workspaceId,
        OR: [
          { state: "ALLOCATING", lineItems: { some: { allocations: { some: { partId } } } } },
          {
            state: { in: ["STARTED", "IN_PROGRESS"] },
            lineItems: { some: { assignments: { some: { partId, assembled: false } } } }
          },
          {
            state: { in: ["ALLOCATING", "STARTED", "IN_PROGRESS"] },
            ...makesPart([partId])
          }
        ]
      },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      select: {
        targetQuantity: true,
        designRevision: { select: { revisionNumber: true, design: { select: { name: true } } } }
      }
    }),
    db.partSupplierPrice.findMany({
      where: { workspaceId, partId },
      orderBy: [{ supplier: { name: "asc" } }, { id: "asc" }],
      select: { supplier: { select: { name: true } } }
    })
  ]);

  // An order may hold the part in several lines.
  const orders = new Map(
    orderItems
      .filter(
        (item) =>
          item.purchaseOrder.status === "DRAFT" ||
          getItemOutstanding(item, sumReplacements(item.returns).get(item.id)).total.greaterThan(0)
      )
      .map(({ purchaseOrder }) => [purchaseOrder.id, purchaseOrder.orderNumber ?? purchaseOrder.id.slice(0, 8)])
  );

  const found: Array<{ kind: UnitChangeUseKind; permission: PermissionKey; names: string[] }> = [
    { kind: "purchaseOrders", permission: "purchase-orders:read", names: [...orders.values()] },
    { kind: "shoppingLists", permission: "shopping-lists:read", names: shoppingLists.map((list) => list.name) },
    {
      kind: "designs",
      permission: "designs:read",
      names: revisions.map((revision) => `${revision.design.name} r${revision.revisionNumber}`)
    },
    {
      kind: "builds",
      permission: "builds:read",
      names: builds.map(({ targetQuantity, designRevision }) =>
        formatBuildLabel({
          designName: designRevision.design.name,
          revisionNumber: designRevision.revisionNumber,
          targetQuantity
        })
      )
    },
    { kind: "supplierPrices", permission: "parts:read", names: prices.map((price) => price.supplier.name) }
  ];

  return found
    .filter(({ names }) => names.length > 0)
    .map(({ kind, permission, names }) =>
      actorHasPermission(actor, permission)
        ? { kind, names: names.slice(0, NAMES_SHOWN), more: Math.max(names.length - NAMES_SHOWN, 0) }
        : { kind, names: [], more: 0 }
    );
}
