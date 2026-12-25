import { z } from "zod";

import { defineOperation } from "@/server/api/operations";
import { API_TOKEN_PERMISSION_KEYS } from "@/server/api-tokens/apiTokenPermissions";
import {
  DISPLAY_DATE_FORMATS,
  DISPLAY_TIME_FORMATS
} from "@/server/user/displayPreferenceFormats";
import {
  SUPPORTED_WORKSPACE_CURRENCIES,
  WORKSPACE_CREATION_PRESETS
} from "@/server/workspaces/workspaceOptions";

/**
 * The caller and its workspace (#274, #275), the user's workspaces, the workspace's settings and
 * the user's display preferences (#286). Pure, so unit tests and the OpenAPI document can load it;
 * the implementations are in `workspaceApi.ts`.
 *
 * A token never holds `admin`, while the UI lets only a workspace's administrators change its
 * settings, archive or restore it (#286): those operations need the token's `workspace:write`
 * **and** the user's administrative role in the workspace they act on (`workspace-requires-admin`
 * otherwise). `whoami` and the workspace list describe what a connection reaches (#348).
 */

export const actorUserSchema = z.object({
  id: z.string().describe("The user's id."),
  name: z.string().nullable().describe("The user's display name; null when unset."),
  email: z.string().describe("The user's email address.")
});

export const actorWorkspaceSummarySchema = z.object({
  id: z.string().describe("The workspace's id."),
  name: z.string().describe("The workspace's name."),
  slug: z.string().describe("As in its URL /w/<slug>.")
});

const permissionKeysSchema = z.array(z.enum(API_TOKEN_PERMISSION_KEYS));

export const whoamiOperation = defineOperation({
  name: "whoami",
  description:
    "Who the caller is: the user it acts as, the workspaces this connection reaches and the permissions it holds in each (its own set intersected with the user's roles there). Every other call acts in one of them.",
  permission: null,
  input: z.object({}),
  output: z.object({
    user: actorUserSchema.describe("The user the token acts as."),
    workspace: actorWorkspaceSummarySchema
      .nullable()
      .describe(
        "Where a call without the workspace argument acts: set when the connection reaches exactly one, null when several."
      ),
    permissions: permissionKeysSchema.describe(
      "The keys the caller holds in that workspace, sorted; when workspace is null, the connection's own set before any role. A call needing a key not held in its workspace is refused."
    ),
    allWorkspaces: z
      .boolean()
      .describe(
        "Whether it reaches every workspace of the user, also those created or joined later; false when it reaches chosen ones."
      ),
    workspaces: z
      .array(
        actorWorkspaceSummarySchema.extend({
          permissions: permissionKeysSchema.describe("Permission keys the caller holds in this workspace, sorted.")
        })
      )
      .describe("The active workspaces it reaches now, oldest membership first; name one in a call's workspace argument.")
  })
});

const supplierProviderSchema = z.enum(["DIGIKEY", "MOUSER", "TME"]);

export const workspaceDetailsSchema = z.object({
  id: z.string().describe("The workspace's id."),
  name: z.string().describe("The workspace's name."),
  slug: z.string().describe("As in its URL /w/<slug>."),
  primaryCurrency: z
    .string()
    .describe("ISO 4217 code of the currency prices are reported in, e.g. \"EUR\"."),
  defaultPriceEntryMode: z
    .string()
    .describe("Whether new purchase prices are entered \"net\" or \"gross\" by default."),
  defaultTaxRate: z
    .string()
    .nullable()
    .describe("Default tax rate in percent, as a decimal string (e.g. \"23\"); null when unset."),
  activeSupplierProvider: supplierProviderSchema
    .nullable()
    .describe("Used for part lookups; null when none is active."),
  defaultLocationId: z
    .string()
    .nullable()
    .describe(
      "Preselected where a part's own default location would be (receiving a purchase order, a build's output) when the part has none; null when unset."
    ),
  createdAt: z.iso.datetime().describe("In UTC."),
  updatedAt: z.iso.datetime().describe("In UTC.")
});

export const getWorkspaceOperation = defineOperation({
  name: "get_workspace",
  description: "The workspace of the call, with its general and ordering settings.",
  permission: "workspace:read",
  input: z.object({}),
  output: workspaceDetailsSchema
});

const workspaceIdInput = z
  .string()
  .min(1)
  .describe("The workspace's id, as list_workspaces returns it.");

export const userWorkspaceSchema = z.object({
  id: z.string().describe("The workspace's id."),
  name: z.string().describe("The workspace's name."),
  slug: z.string().describe("As in its URL /w/<slug>."),
  primaryCurrency: z.string().describe("ISO 4217 code of the workspace's primary currency."),
  archivedAt: z.iso
    .datetime()
    .nullable()
    .describe("In UTC; null while it is active."),
  deletionScheduledAt: z.iso
    .datetime()
    .nullable()
    .describe(
      "When its permanent deletion was scheduled (UTC); null when it is not. It can then not be restored."
    ),
  createdAt: z.iso.datetime().describe("In UTC."),
  isTokenWorkspace: z
    .boolean()
    .describe(
      "Whether a call without the workspace argument acts here: only when the connection reaches no other workspace."
    ),
  permissions: permissionKeysSchema.describe(
    "The keys the caller holds here, sorted; empty where it cannot act (archived, or not reached by the connection)."
  )
});

export const listWorkspacesOperation = defineOperation({
  name: "list_workspaces",
  description:
    "List the user's workspaces, oldest membership first: for a connected app, those it was given; for a personal API token, every one, though it acts only in its own (isTokenWorkspace). permissions says what the caller may do in each.",
  permission: "workspace:read",
  input: z.object({
    includeArchived: z
      .boolean()
      .optional()
      .describe("Also archived workspaces; only active ones when omitted.")
  }),
  output: z.object({
    items: z.array(userWorkspaceSchema).describe("The user's workspaces.")
  })
});

export const createWorkspaceOperation = defineOperation({
  name: "create_workspace",
  description:
    "Create a new workspace owned by the user. A connection given all workspaces reaches it at once; one given chosen ones, or a personal API token, does not (the result's permissions are then empty).",
  permission: "workspace:write",
  input: z.object({
    name: z.string().min(1).describe("The workspace's name; its URL slug is derived from it."),
    primaryCurrency: z
      .enum(SUPPORTED_WORKSPACE_CURRENCIES)
      .describe("ISO 4217 code of the currency prices are reported in."),
    preset: z
      .enum(WORKSPACE_CREATION_PRESETS)
      .optional()
      .describe(
        "What the workspace starts with: \"empty\" (the default), \"starter-dictionaries\" (categories, attributes, common manufacturers and suppliers, extra units), or the demo data \"parts-only\" or \"parts-and-orders\"."
      )
  }),
  output: userWorkspaceSchema
});

export const archiveWorkspaceOperation = defineOperation({
  name: "archive_workspace",
  description:
    "Archive a workspace list_workspaces returns: nobody can work in it until it is restored; all its data is kept. Connections stop acting in it. Its administrators only (workspace-requires-admin).",
  permission: "workspace:write",
  input: z.object({ id: workspaceIdInput }),
  output: userWorkspaceSchema
});

export const restoreWorkspaceOperation = defineOperation({
  name: "restore_workspace",
  description:
    "Restore an archived workspace list_workspaces returns. A workspace whose deletion is scheduled cannot be restored (workspace-deletion-scheduled). Its administrators only (workspace-requires-admin).",
  permission: "workspace:write",
  input: z.object({ id: workspaceIdInput }),
  output: userWorkspaceSchema
});

export const updateWorkspaceSettingsOperation = defineOperation({
  name: "update_workspace_settings",
  description:
    "Change the workspace's settings: ordering defaults, default storage location and the supplier catalogue used for part lookups. Fields left out keep their value. Workspace admins only (workspace-requires-admin).",
  permission: "workspace:write",
  input: z.object({
    defaultPriceEntryMode: z
      .enum(["net", "gross"])
      .optional()
      .describe("Whether new purchase prices are entered \"net\" or \"gross\" by default."),
    defaultTaxRate: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Default tax rate in percent, from 0 to below 100, e.g. \"23\"; null clears it."
      ),
    activeSupplierProvider: supplierProviderSchema
      .optional()
      .describe("The supplier catalogue used for part lookups."),
    defaultLocationId: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe(
        "Used when a part has no default location of its own: a location of this workspace, not archived (else invalid-default-location); null clears it."
      )
  }),
  output: workspaceDetailsSchema
});

export const loadStarterDictionariesOperation = defineOperation({
  name: "load_starter_dictionaries",
  description:
    "Add the starter dictionaries: categories, attributes, common manufacturers and suppliers, extra units. Safe to repeat: nothing existing is duplicated or overwritten, no parts or stock are added. Workspace admins only (workspace-requires-admin).",
  permission: "workspace:write",
  input: z.object({}),
  output: z.object({
    attributesCreated: z.number().int().describe("Attributes added."),
    categoriesCreated: z.number().int().describe("Part categories added."),
    organizationsCreated: z.number().int().describe("Manufacturers and suppliers added."),
    unitsCreated: z.number().int().describe("Units added.")
  })
});

export const displayPreferencesSchema = z.object({
  dateFormat: z
    .enum(DISPLAY_DATE_FORMATS)
    .describe(
      "How dates are shown: \"locale\" (the browser's), \"abbr\" (e.g. Mar 5, 2026), \"YMD\", \"DMY\" or \"MDY\"."
    ),
  timeFormat: z
    .enum(DISPLAY_TIME_FORMATS)
    .describe("How times are shown: \"locale\" (the browser's), \"12h\" or \"24h\"."),
  relativeFormat: z
    .boolean()
    .describe("Whether recent dates are shown relative to now (e.g. \"3 days ago\").")
});

export const getDisplayPreferencesOperation = defineOperation({
  name: "get_display_preferences",
  description: "The user's display preferences: how the app shows dates and times to them, in every workspace.",
  permission: "workspace:read",
  input: z.object({}),
  output: displayPreferencesSchema
});

export const updateDisplayPreferencesOperation = defineOperation({
  name: "update_display_preferences",
  description:
    "Change the user's display preferences (they apply in every workspace). Fields left out keep their value.",
  permission: "workspace:write",
  input: z.object({
    dateFormat: displayPreferencesSchema.shape.dateFormat.optional(),
    timeFormat: displayPreferencesSchema.shape.timeFormat.optional(),
    relativeFormat: displayPreferencesSchema.shape.relativeFormat.optional()
  }),
  output: displayPreferencesSchema
});
