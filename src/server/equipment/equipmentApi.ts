import "server-only";

import { actorHasPermission, type WorkspaceActor } from "@/server/access-control/actor";
import { implementOperation } from "@/server/api/execute";
import {
  changeEquipmentState,
  createEquipment,
  deleteEquipment,
  getEquipment,
  getEquipmentWithHistory,
  listEquipment,
  updateEquipment,
  type EquipmentRecord
} from "@/server/equipment/equipment";
import {
  changeEquipmentStateOperation,
  createEquipmentOperation,
  deleteEquipmentOperation,
  getEquipmentOperation,
  listEquipmentOperation,
  updateEquipmentOperation
} from "@/server/equipment/equipmentOperations";

/**
 * The equipment operations (#893). The purchase — what it cost and where it was bought — goes only to those
 * who may read purchase orders, as everywhere else in the workspace.
 */
export function visibleTo(actor: WorkspaceActor, equipment: EquipmentRecord): EquipmentRecord {
  return actorHasPermission(actor, "purchase-orders:read") ? equipment : { ...equipment, purchase: null };
}

/** One record with its history, and what of it came on orders (#895). */
export function detailVisibleTo(
  actor: WorkspaceActor,
  detail: Awaited<ReturnType<typeof getEquipmentWithHistory>>
): typeof detail {
  return {
    ...detail,
    equipment: visibleTo(actor, detail.equipment),
    orders: actorHasPermission(actor, "purchase-orders:read") ? detail.orders : []
  };
}

const readRecord = async (actor: WorkspaceActor, id: string) =>
  visibleTo(actor, await getEquipment({ workspaceId: actor.workspace.id, id }));

const by = (actor: WorkspaceActor) => ({ workspaceId: actor.workspace.id, userId: actor.user.id });

export const listEquipmentImplementation = implementOperation(listEquipmentOperation, async (actor, input) => {
  const page = await listEquipment({ workspaceId: actor.workspace.id, ...input });

  return { ...page, items: page.items.map((item) => visibleTo(actor, item)) };
});

export const getEquipmentImplementation = implementOperation(getEquipmentOperation, async (actor, { id }) =>
  detailVisibleTo(actor, await getEquipmentWithHistory({ workspaceId: actor.workspace.id, id }))
);

export const createEquipmentImplementation = implementOperation(createEquipmentOperation, async (actor, input) => {
  const { id } = await createEquipment({ ...by(actor), ...input });

  return readRecord(actor, id);
});

export const updateEquipmentImplementation = implementOperation(updateEquipmentOperation, async (actor, input) => {
  await updateEquipment({ ...by(actor), ...input });

  return readRecord(actor, input.id);
});

export const changeEquipmentStateImplementation = implementOperation(
  changeEquipmentStateOperation,
  async (actor, input) => {
    await changeEquipmentState({ ...by(actor), ...input });

    return readRecord(actor, input.id);
  }
);

export const deleteEquipmentImplementation = implementOperation(deleteEquipmentOperation, async (actor, { id }) => {
  await deleteEquipment({ workspaceId: actor.workspace.id, id });

  return { id };
});
