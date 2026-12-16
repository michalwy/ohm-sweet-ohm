import "server-only";

import { implementUserOperation } from "@/server/api/execute";
import { getRegistrationState, setRegistrationOpen, type RegistrationState } from "@/server/auth/registration";

import {
  adminDeleteUserDataOperation,
  adminDeleteUserOperation,
  adminGetStockIntegrityOperation,
  adminGetRegistrationOperation,
  adminGetStorageUsageOperation,
  adminGetUserOperation,
  adminListUsersOperation,
  adminSetRegistrationOpenOperation
} from "./adminOperations";
import { getStorageUsage } from "./adminStorage";
import { deleteAdminUser, deleteAdminUserData, getAdminUser, listAdminUsers, type AdminUser } from "./adminUsers";
import { requireInstanceAdminActor } from "./instanceAdmin";
import { getStockIntegrityReport } from "./stockIntegrity";

/** The admin MCP tools' implementations (#324); each checks the instance administrator first. */

export function toAdminUserOutput(user: AdminUser) {
  return { ...user, createdAt: user.createdAt.toISOString() };
}

export function toRegistrationOutput(state: RegistrationState) {
  return { ...state, updatedAt: state.updatedAt?.toISOString() ?? null };
}

export const adminListUsersImplementation = implementUserOperation(adminListUsersOperation, async (actor) => {
  await requireInstanceAdminActor(actor, { write: false });

  return { users: (await listAdminUsers()).map(toAdminUserOutput) };
});

export const adminGetUserImplementation = implementUserOperation(adminGetUserOperation, async (actor, input) => {
  await requireInstanceAdminActor(actor, { write: false });

  return toAdminUserOutput(await getAdminUser(input.userId));
});

export const adminDeleteUserImplementation = implementUserOperation(
  adminDeleteUserOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    return deleteAdminUser(actor.user.id, input.userId, { deleteData: input.deleteData });
  }
);

export const adminDeleteUserDataImplementation = implementUserOperation(
  adminDeleteUserDataOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    return deleteAdminUserData(actor.user.id, input.userId);
  }
);

export const adminGetStorageUsageImplementation = implementUserOperation(
  adminGetStorageUsageOperation,
  async (actor) => {
    await requireInstanceAdminActor(actor, { write: false });

    return getStorageUsage();
  }
);

export const adminGetRegistrationImplementation = implementUserOperation(
  adminGetRegistrationOperation,
  async (actor) => {
    await requireInstanceAdminActor(actor, { write: false });

    return toRegistrationOutput(await getRegistrationState());
  }
);

export const adminSetRegistrationOpenImplementation = implementUserOperation(
  adminSetRegistrationOpenOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: true });

    return toRegistrationOutput(await setRegistrationOpen(input.open, actor.user.id));
  }
);

export const adminGetStockIntegrityImplementation = implementUserOperation(
  adminGetStockIntegrityOperation,
  async (actor, input) => {
    await requireInstanceAdminActor(actor, { write: false });

    return getStockIntegrityReport({ workspaceId: input.workspaceId });
  }
);
