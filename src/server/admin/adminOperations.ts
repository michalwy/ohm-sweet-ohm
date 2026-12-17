import { z } from "zod";

import { defineOperation } from "@/server/api/operations";

import { ACCOUNT_FILTERS, ACCOUNT_STATES } from "./accountDeletionPolicy";

/**
 * The instance administrator's operations (#324), offered as the `admin_…` MCP tools. Pure, so unit
 * tests can load it; the implementations are in `adminApi.ts`.
 *
 * They are not workspace operations: no workspace permission key describes them, so `permission`
 * is `null` and every implementation checks instead that the token's user is an instance
 * administrator — and, for a tool that changes anything, that the token may write
 * (`requireInstanceAdminActor`). The MCP server lists these tools only to an instance
 * administrator. There are no REST endpoints for them.
 */

const ADMIN_ONLY = "Instance administrators only.";

const userIdInput = z.string().min(1).max(64).describe("The user's id, from admin_list_users.");

export const adminUserWorkspaceSchema = z.object({
  id: z.string().describe("The workspace's id."),
  name: z.string().describe("The workspace's name."),
  slug: z.string().describe("The workspace's slug, as in its URL /w/<slug>."),
  roles: z.array(z.string()).describe("The user's role names in the workspace, sorted."),
  owner: z.boolean().describe("Whether the user holds the owner role in the workspace."),
  solelyOwned: z
    .boolean()
    .describe("Whether the user owns it and no other member does: deleting the user's data deletes it."),
  memberCount: z.number().int().describe("How many members the workspace has, the user included."),
  archived: z.boolean().describe("Whether the workspace is archived.")
});

export const adminUserSchema = z.object({
  id: z.string().describe("The user's id."),
  email: z.string().describe("The user's email address."),
  name: z.string().nullable().describe("The user's display name; null when unset."),
  createdAt: z.iso.datetime().describe("When the account was created (ISO 8601, UTC)."),
  instanceAdmin: z.boolean().describe("Whether the user is an instance administrator."),
  state: z
    .enum(ACCOUNT_STATES)
    .describe("active; deleted (cannot sign in, restorable until purgeAt); purging (no longer restorable)."),
  deletedAt: z.iso.datetime().nullable().describe("When the account was deleted; null when active."),
  purgeAt: z.iso.datetime().nullable().describe("When a deleted account is purged for good; null when active."),
  workspaces: z.array(adminUserWorkspaceSchema).describe("The workspaces the user is a member of.")
});

const workspaceRefSchema = z.object({
  id: z.string().describe("The workspace's id."),
  name: z.string().describe("The workspace's name."),
  slug: z.string().describe("The workspace's slug.")
});

export const adminDeletionResultSchema = z.object({
  deletedWorkspaces: z
    .array(workspaceRefSchema)
    .describe("The workspaces deleted, with everything in them."),
  userDeleted: z.boolean().describe("Whether the account itself is gone for good.")
});

export const registrationStateSchema = z.object({
  open: z.boolean().describe("Whether new accounts may register now."),
  source: z
    .enum(["runtime", "config"])
    .describe("runtime when an administrator set it; config when it is the configuration default."),
  configDefault: z.boolean().describe("The configuration default (OSO_AUTH_ALLOW_SIGN_UP)."),
  updatedAt: z.iso.datetime().nullable().describe("When an administrator last set it; null when never."),
  updatedByUserId: z.string().nullable().describe("Who set it last; null when never.")
});

export const adminListUsersOperation = defineOperation({
  name: "admin_list_users",
  description: `${ADMIN_ONLY} Every account on the instance, oldest first, with its state and the workspaces each belongs to (role, member count, whether the user solely owns it).`,
  permission: null,
  input: z.object({
    state: z.enum(ACCOUNT_FILTERS).default("all").describe("active, deleted (purging included) or all (default).")
  }),
  output: z.object({ users: z.array(adminUserSchema).describe("Every account, oldest first.") })
});

export const adminGetUserOperation = defineOperation({
  name: "admin_get_user",
  description: `${ADMIN_ONLY} One account with the workspaces it belongs to.`,
  permission: null,
  input: z.object({ userId: userIdInput }),
  output: adminUserSchema
});

export const adminDeleteUserOperation = defineOperation({
  name: "admin_delete_user",
  description: `${ADMIN_ONLY} Delete an account. By default softly: it is signed out and its API tokens and connected apps are removed at once, it cannot sign in, and everything else is kept, restorable with admin_restore_user until it is purged 30 days later. With permanently, at once and not restorable: the account, its memberships and every workspace it was the only member of. An administrator cannot delete themselves or another administrator.`,
  permission: null,
  input: z.object({
    userId: userIdInput,
    permanently: z.boolean().default(false).describe("Delete at once, not restorable. Default false.")
  }),
  output: adminDeletionResultSchema.extend({
    purgeAt: z.iso.datetime().nullable().describe("When the soft-deleted account is purged; null when deleted permanently.")
  })
});

export const adminRestoreUserOperation = defineOperation({
  name: "admin_restore_user",
  description: `${ADMIN_ONLY} Restore a deleted account, exactly as it was, until its purge has started. It signs in again and creates new API tokens.`,
  permission: null,
  input: z.object({ userId: userIdInput }),
  output: adminUserSchema
});

export const adminDeleteUserDataOperation = defineOperation({
  name: "admin_delete_user_data",
  description: `${ADMIN_ONLY} Delete a user's data entirely, at once and not restorable: every workspace the user solely owns, with everything in it. The account and co-owned workspaces stay.`,
  permission: null,
  input: z.object({ userId: userIdInput }),
  output: adminDeletionResultSchema
});

export const adminGetStorageUsageOperation = defineOperation({
  name: "admin_get_storage_usage",
  description: `${ADMIN_ONLY} Storage used, in bytes: the whole database, each workspace (its rows), and each user (the sum over the workspaces they are a member of, so a shared workspace counts for each member).`,
  permission: null,
  input: z.object({}),
  output: z.object({
    databaseBytes: z.number().int().describe("The whole database on disk, in bytes."),
    workspaces: z
      .array(workspaceRefSchema.extend({ bytes: z.number().int().describe("Bytes of the workspace's rows.") }))
      .describe("Every workspace, oldest first."),
    users: z
      .array(
        z.object({
          id: z.string().describe("The user's id."),
          email: z.string().describe("The user's email address."),
          bytes: z.number().int().describe("Sum of the bytes of the user's workspaces.")
        })
      )
      .describe("Every account, oldest first.")
  })
});

export const adminGetRegistrationOperation = defineOperation({
  name: "admin_get_registration",
  description: `${ADMIN_ONLY} Whether new accounts may register, and whether that is the configuration default or an administrator's setting.`,
  permission: null,
  input: z.object({}),
  output: registrationStateSchema
});

export const adminSetRegistrationOpenOperation = defineOperation({
  name: "admin_set_registration_open",
  description: `${ADMIN_ONLY} Open or close new-account registration now; it overrides the configuration default until changed again. An instance with no accounts always lets the first one register.`,
  permission: null,
  input: z.object({ open: z.boolean().describe("true opens registration, false closes it.") }),
  output: registrationStateSchema
});

// Short descriptions: these fields are written out in every section of the report (#468).
const integrityWorkspaceSchema = {
  workspaceId: z.string().describe("Workspace id."),
  workspaceName: z.string().describe("Workspace name."),
  workspaceSlug: z.string().describe("Workspace slug.")
};

const integrityPartSchema = {
  ...integrityWorkspaceSchema,
  partId: z.string().describe("Part id."),
  catalogNumber: z.string().describe("Catalog number."),
  manufacturerName: z.string().describe("Manufacturer.")
};

const integrityLocationSchema = {
  ...integrityPartSchema,
  locationId: z.string().describe("Location id."),
  locationName: z.string().describe("Location name.")
};

function integritySection<T extends z.ZodType>(row: T, what: string) {
  return z.object({
    rows: z.array(row).describe(`${what}, at most 500.`),
    total: z.number().int().describe("Rows in all.")
  });
}

export const adminGetStockIntegrityOperation = defineOperation({
  name: "admin_get_stock_integrity",
  description: `${ADMIN_ONLY} Read-only stock integrity report: each stored quantity (part stock, on order, planned, allocated, reserved, in production; stock per location) against the value recomputed from movements, orders, shopping lists and builds, only where they differ; plus negative location balances, orders fully received but not marked received, NaN values, over-reserved locations, reservations without a location, and order items whose received quantity differs from their receipts.`,
  permission: null,
  input: z.object({
    workspaceId: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe("Only this workspace (an id from admin_list_users). Omit for the whole instance.")
  }),
  output: z.object({
    consistent: z.boolean().describe("True when every section is empty."),
    partQuantities: integritySection(
      z.object({
        ...integrityPartSchema,
        field: z
          .enum(["currentStock", "onOrderQty", "plannedQty", "allocatedQty", "reservedQty", "inProductionQty"])
          .describe("The stored quantity that differs."),
        stored: z.string().describe("The stored value, as a decimal string."),
        expected: z.string().describe("The value recomputed from its source, as a decimal string.")
      }),
      "Part quantities whose stored value differs from the recomputed one"
    ),
    locationStock: integritySection(
      z.object({
        ...integrityLocationSchema,
        stored: z.string().describe("The stored balance at the location."),
        expected: z.string().describe("The sum of the movements into and out of the location.")
      }),
      "Per-location balances that differ from their movements"
    ),
    negativeLocationBalances: integritySection(
      z.object({ ...integrityLocationSchema, quantity: z.string().describe("The stored, negative balance.") }),
      "Stored per-location balances below zero"
    ),
    unclosedReceivedOrders: integritySection(
      z.object({
        ...integrityWorkspaceSchema,
        orderId: z.string().describe("Purchase order id."),
        orderNumber: z.string().nullable().describe("The order number; null when it has none."),
        supplierName: z.string().describe("The supplier."),
        status: z.string().describe("The order's status (DRAFT or ORDERED)."),
        itemCount: z.number().int().describe("How many items the order has.")
      }),
      "Orders whose items are all received but that are not marked received"
    ),
    notANumber: integritySection(
      z.object({
        ...integrityWorkspaceSchema,
        record: z.string().describe("The table, e.g. Part."),
        recordId: z.string().describe("The row's id."),
        field: z.string().describe("The column.")
      }),
      "Stored numbers that are NaN"
    ),
    overReservedLocations: integritySection(
      z.object({
        ...integrityLocationSchema,
        reserved: z.string().describe("Reserved there by started builds."),
        stored: z.string().describe("The stored balance there.")
      }),
      "Locations holding less than started builds reserve there"
    ),
    unlocatedReservations: integritySection(
      z.object({
        ...integrityPartSchema,
        buildId: z.string().describe("Build id."),
        reserved: z.string().describe("Reserved without a location.")
      }),
      "Started builds' reservations without a source location"
    ),
    orderItemReceipts: integritySection(
      z.object({
        ...integrityPartSchema,
        orderId: z.string().describe("Purchase order id."),
        orderNumber: z.string().nullable().describe("Order number; null when none."),
        itemId: z.string().describe("Order item id."),
        received: z.string().describe("Its received quantity."),
        booked: z.string().describe("Sum of the receipts naming it.")
      }),
      "Order items whose received quantity differs from the receipts naming them"
    )
  })
});
