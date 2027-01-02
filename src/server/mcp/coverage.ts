/**
 * MCP coverage (#276, #353): every server action, and every page, is covered by MCP tools or
 * excluded with the owner's reason.
 *
 * The owner wants MCP to cover everything the app can do (ADR 0030, the decisions of #79; ADR 0032,
 * 2026-12-16). Two inventories keep that true:
 *
 * **Server actions** (#276) — how the UI *does* something. Each exported function of a
 * `"use server"` module has an entry, keyed by its file and export name:
 *
 * - `{ tool }` — the MCP tool (the operation's stable `name`) that does the same thing;
 * - `{ excluded }` — why it has no tool, citing the owner and a date: one of the owner's exclusions
 *   (demo reset, scheduled deletion, sign-up/in/out, DigiKey/TME credentials, creating a token), or
 *   a UI-only helper (dialog data, filter options, "next number" previews) whose data other tools
 *   return;
 * - `{ pending }` — the open issue that will add the tool.
 *
 * **Pages** (#353) — what the UI *shows* without an action: a page reads its data on the server,
 * which the action inventory cannot see (the token list, the connected apps and the supplier status
 * escaped it that way). Each `page.tsx` under `src/app` has an entry, keyed by its file:
 *
 * - `{ tools }` — the MCP tools that return what the page shows;
 * - `{ excluded }` — why it has none, citing the owner and a date (sign-in, sign-up, consent);
 * - `{ showsNoData }` — a page that only redirects and shows nothing of its own;
 * - `{ pending }` — the open issue that will add the tools; no silent gap.
 *
 * `tests/unit/mcpCoverage.test.ts` fails when an action or a page has no entry, when an entry names
 * one that no longer exists, and when an exclusion does not cite the owner with a date;
 * `tests/integration/api-mcp.test.ts` fails when an entry names a tool the registry (`tools.ts`)
 * does not offer. This module is pure data: no `server-only`, so the unit test can read it.
 */

export type ServerActionCoverage =
  | { tool: string }
  | { excluded: string }
  | { pending: `#${number}` };

/** Coverage entries by repository-relative file, then by exported action name. */
export type ServerActionCoverageMap = Record<string, Record<string, ServerActionCoverage>>;

const AUTH = "Sign-up, sign-in and sign-out are not exposed (the owner, 2026-11-24, #79; confirmed 2026-12-16, ADR 0032).";
const CREDENTIALS =
  "DigiKey and TME credentials are never readable or settable through the API or MCP (the owner, 2026-11-24, #79; confirmed 2026-12-16, ADR 0032).";
const NO_TOKEN_CREATION =
  "A token can never create a token: API tokens are created only by the signed-in user in the app (the owner, 2026-12-16, ADR 0032 § 6, #352).";
const GRANTED_WORKSPACE =
  "In external identity mode a workspace is created only with the sign-in provider's grant (the owner, 2026-12-18, ADR 0045 § 6), and a grant is presented only in the browser, so creating a workspace from one has no tool; create_workspace refuses there with workspace-grant-required.";
const UI_HELPER = "the owner, 2026-11-24, ADR 0030: UI-only helpers are not tools unless an agent needs them";
const INVITEE =
  "Accepting or declining a workspace invitation is the invited person's own step in the browser: the owner's scope for MCP and REST is listing, inviting, cancelling, setting roles and removing (the owner, 2026-12-18, #58).";

export const serverActionCoverage: ServerActionCoverageMap = {
  "src/server/admin/adminActions.ts": {
    setRegistrationOpenAction: { tool: "admin_set_registration_open" },
    deleteUserAction: { tool: "admin_delete_user" },
    restoreUserAction: { tool: "admin_restore_user" },
    deleteUserPermanentlyAction: { tool: "admin_delete_user" },
    deleteUserDataAction: { tool: "admin_delete_user_data" },
    updateFeedbackAction: { tool: "admin_update_feedback" },
    commentFeedbackAction: { tool: "admin_comment_feedback" },
    archiveWorkspaceAction: { tool: "admin_archive_workspace" },
    restoreWorkspaceAction: { tool: "admin_restore_workspace" },
    deleteWorkspaceAction: { tool: "admin_delete_workspace" },
    attachUserAction: { tool: "admin_attach_user" },
    setMemberRolesAction: { tool: "admin_set_member_roles" },
    detachUserAction: { tool: "admin_detach_user" },
    createSignUpInvitationAction: { tool: "admin_create_invitation" },
    revokeInvitationAction: { tool: "admin_revoke_invitation" }
  },
  "src/server/feedback/feedbackActions.ts": {
    submitFeedbackAction: { tool: "send_feedback" }
  },
  "src/server/feedback/myFeedbackActions.ts": {
    commentOnMyFeedbackAction: { tool: "comment_on_my_feedback" },
    reopenMyFeedbackAction: { tool: "reopen_my_feedback" }
  },
  "src/server/api-tokens/apiTokenActions.ts": {
    issueApiTokenAction: { excluded: NO_TOKEN_CREATION },
    revokeApiTokenAction: { tool: "revoke_api_token" }
  },
  "src/server/members/memberActions.ts": {
    getWorkspaceMembersForSettings: { tool: "list_workspace_members" },
    inviteMemberAction: { tool: "invite_workspace_member" },
    cancelWorkspaceInvitationAction: { tool: "cancel_workspace_invitation" },
    setWorkspaceMemberRolesAction: { tool: "set_workspace_member_roles" },
    removeWorkspaceMemberAction: { tool: "remove_workspace_member" },
    acceptInvitationLink: { excluded: INVITEE },
    acceptWorkspaceInvitation: { excluded: INVITEE },
    declineWorkspaceInvitation: { excluded: INVITEE }
  },
  "src/server/oauth/connectedAppActions.ts": {
    disconnectConnectedAppAction: { tool: "disconnect_connected_app" }
  },
  "src/server/auth/actions.ts": {
    signInWithPassword: { excluded: AUTH },
    signUpWithPassword: { excluded: AUTH },
    signOut: { excluded: AUTH }
  },
  "src/server/builds/buildActions.ts": {
    getBuildsPageForWorkspace: { tool: "list_builds" },
    searchDesignsForWorkspace: {
      excluded:
        `UI-only helper: the design picker of the builds list filter; get_build_create_options lists the designs (${UI_HELPER}).`
    },
    getPartBuildAllocationsForWorkspace: { tool: "get_part_build_allocations" },
    getPartProductionBuildsForWorkspace: { tool: "get_part_production_builds" },
    // The same for the parts of all the variants of a design (#828).
    getDesignProductionBuildsForWorkspace: { tool: "get_part_production_builds" },
    getBuildDetailAction: { tool: "get_build" },
    getBuildCreateOptionsAction: { tool: "get_build_create_options" },
    createBuildAction: { tool: "create_build" },
    deleteBuildAction: { tool: "delete_build" },
    setBuildLineAllocationsAction: { tool: "set_build_line_allocations" },
    setBuildAllocationsAction: { tool: "set_build_allocations" },
    reassignDesignatorAssignmentAction: { tool: "reassign_build_designator" },
    startBuildAction: { tool: "start_build" },
    assembleDesignatorAction: { tool: "assemble_build_designator" },
    assembleBuildUnitAction: { tool: "assemble_build_unit" },
    cancelBuildAction: { tool: "cancel_build" },
    receiveBuildUnitsAction: { tool: "receive_build_units" },
    closeBuildAction: { tool: "close_build" }
  },
  "src/server/designs/bomActions.ts": {
    getBomLineItemsAction: { tool: "list_bom_line_items" },
    getBomDialogDataAction: {
      excluded: `UI-only helper: data for the BOM line item dialog (${UI_HELPER}).`
    },
    getBomCategoryAttributesAction: {
      excluded:
        `UI-only helper: the BOM dialog's attribute picker; get_category_attributes answers a category's effective attributes (${UI_HELPER}).`
    },
    previewLineItemMatchesAction: { tool: "preview_bom_line_item_matches" },
    getLineMatchesAction: { tool: "preview_bom_line_item_matches" },
    analyzeShortageAction: { tool: "analyze_shortage" },
    saveBomAction: { tool: "update_bom_line_item" },
    createBomLineItemAction: { tool: "create_bom_line_item" },
    updateBomLineItemAction: { tool: "update_bom_line_item" },
    deleteBomLineItemAction: { tool: "delete_bom_line_item" }
  },
  "src/server/designs/designActions.ts": {
    getDesignsPageForWorkspace: { tool: "list_designs" },
    getDesignDetailAction: { tool: "get_design" },
    getNextDesignCatalogNumberAction: {
      excluded: `UI-only helper: the "next number" preview of the design dialog (${UI_HELPER}).`
    },
    getParameterAttributesAction: {
      excluded:
        `UI-only helper: the design dialog's attribute picker; list_attributes answers the workspace's attributes (${UI_HELPER}).`
    },
    // The app's design dialog (#828); the tools create and update a design with all its parameters.
    saveDesignAction: { tool: "update_design" },
    createDesignVariantAction: { tool: "create_design_variant" },
    createDesignAction: { tool: "create_design" },
    updateDesignAction: { tool: "update_design" },
    deleteDesignAction: { tool: "delete_design" },
    addRevisionToDesignAction: { tool: "add_design_revision" },
    updateDesignRevisionAction: { tool: "update_design_revision" }
  },
  "src/server/entity-previews/entityPreviewActions.ts": {
    // The hover preview of an entity link (#123) is a few fields of the entity's own detail tool.
    getPartPreviewForWorkspace: { tool: "get_part" },
    getPurchaseOrderPreviewForWorkspace: { tool: "get_purchase_order" },
    getShoppingListPreviewForWorkspace: { tool: "get_shopping_list" }
  },
  "src/server/integrations/digikeyActions.ts": {
    updateDigiKeyIntegrationSettings: { excluded: CREDENTIALS }
  },
  "src/server/integrations/matching.ts": {
    getSupplierMatchingSuggestionsForWorkspace: { tool: "get_supplier_matching_suggestions" },
    forgetSupplierMatchingForWorkspace: { tool: "delete_supplier_matchings" }
  },
  "src/server/integrations/settingsActions.ts": {
    updateDigiKeyIntegrationSettings: { excluded: CREDENTIALS },
    updateTmeIntegrationSettings: { excluded: CREDENTIALS },
    updateActiveSupplierProviderSettings: { tool: "update_workspace_settings" }
  },
  "src/server/integrations/supplierActions.ts": {
    searchSupplierPartsForWorkspace: { tool: "search_supplier_parts" },
    getSupplierPartAttributesForWorkspace: { tool: "get_supplier_part_attributes" }
  },
  "src/server/inventory/entryActions.ts": {
    createInventoryEntryForWorkspace: { tool: "create_inventory_entry" },
    getPartBalancesForWorkspace: { tool: "get_part_stock_balances" },
    getPartInventoryHistoryForWorkspace: { tool: "list_inventory_entries" },
    getLocationStockForWorkspace: { tool: "get_location_stock" },
    previewStockTakeForWorkspace: { tool: "post_stock_take" },
    postStockTakeForWorkspace: { tool: "post_stock_take" }
  },
  "src/server/inventory/locationActions.ts": {
    getLocationsForWorkspace: { tool: "list_locations" },
    createLocationForWorkspace: { tool: "create_location" },
    updateLocationForWorkspace: { tool: "update_location" },
    generateLocationsForWorkspace: { tool: "generate_locations" },
    deleteLocationForWorkspace: { tool: "delete_location" }
  },
  "src/server/equipment/equipmentActions.ts": {
    getEquipmentPageAction: { tool: "list_equipment" },
    getEquipmentDetailAction: { tool: "get_equipment" },
    getEquipmentAtLocationAction: { tool: "list_equipment" },
    countWarrantiesEndingSoonAction: {
      excluded: `UI-only helper: the number in the menu; list_equipment finds warranties that end before a day (${UI_HELPER}).`
    },
    getEquipmentNamesAction: {
      excluded: `UI-only helper: the category filter's options and the form's suggestions (${UI_HELPER}).`
    },
    getEquipmentToAddToAction: {
      excluded: `UI-only helper: the choice of a record to buy more of or to add to; list_equipment finds them (${UI_HELPER}).`
    },
    addEquipmentAction: { tool: "create_equipment" },
    saveEquipmentAction: { tool: "update_equipment" },
    changeEquipmentStateAction: { tool: "change_equipment_state" },
    deleteEquipmentAction: { tool: "delete_equipment" },
    getEquipmentFilesAction: { tool: "list_equipment_files" },
    saveEquipmentFileAction: { tool: "update_equipment_file" },
    deleteEquipmentFileAction: { tool: "delete_equipment_file" }
  },
  "src/server/organizations/organizationActions.ts": {
    getOrganizationsPageForWorkspace: { tool: "list_organizations" },
    findSupplierToAddForWorkspace: {
      excluded: `UI-only helper: whether a supplier field offers to add the typed name (${UI_HELPER}).`
    },
    addSupplierByNameForWorkspace: { tool: "create_organization" },
    createOrganizationAction: { tool: "create_organization" },
    updateOrganizationAction: { tool: "update_organization" },
    setSupplierDefaultPlatformForWorkspace: { tool: "update_organization" },
    deleteOrganizationAction: { tool: "delete_organization" }
  },
  "src/server/parts/attributeActions.ts": {
    getAttributeDictionaryForWorkspace: { tool: "list_attributes" },
    getAttributeDictionaryPageForWorkspace: { tool: "list_attributes" },
    createAttributeForWorkspace: { tool: "create_attribute" },
    updateAttributeForWorkspace: { tool: "update_attribute" },
    deleteAttributeForWorkspace: { tool: "delete_attribute" },
    createChoiceOptionForWorkspace: { tool: "create_attribute_choice_option" },
    updateChoiceOptionForWorkspace: { tool: "update_attribute_choice_option" },
    deleteChoiceOptionForWorkspace: { tool: "delete_attribute_choice_option" },
    getEffectiveCategoryAttributesForWorkspace: { tool: "get_category_attributes" },
    getEffectiveWorkspaceAttributesForWorkspace: { tool: "get_workspace_attributes" },
    attachCategoryAttributeForWorkspace: { tool: "attach_category_attribute" },
    detachCategoryAttributeForWorkspace: { tool: "detach_category_attribute" },
    setCategoryValueAttributeForWorkspace: { tool: "set_category_value_attribute" },
    saveCategoryAttributeConfigurationForWorkspace: { tool: "save_category_attribute_configuration" },
    saveWorkspaceAttributeConfigurationForWorkspace: { tool: "save_workspace_attribute_configuration" }
  },
  "src/server/parts/categoryActions.ts": {
    createPartCategoryFromForm: { tool: "create_part_category" },
    createPartCategoryPathFromForm: { tool: "create_part_category_path" },
    updatePartCategoryFromForm: { tool: "update_part_category" },
    deletePartCategoryFromForm: { tool: "delete_part_category" }
  },
  "src/server/parts/createPart.ts": {
    createPart: { tool: "create_part" },
    updatePart: { tool: "update_part" },
    deletePart: { tool: "delete_part" },
    setPartArchived: { tool: "update_part" }
  },
  // The low-stock page adds each part's gap; an agent reads the gap from list_low_stock_parts (#415).
  "src/server/parts/lowStockActions.ts": {
    addLowStockToShoppingListForWorkspace: { tool: "add_shopping_list_items" }
  },
  "src/server/parts/supplierPriceActions.ts": {
    getPartPricesOnOpenForWorkspace: { tool: "refresh_part_prices" },
    refreshPartPricesForWorkspace: { tool: "refresh_part_prices" },
    setPartPriceForWorkspace: { tool: "set_part_price" }
  },
  "src/server/parts/listActions.ts": {
    getPartsListFilterDataForWorkspace: {
      excluded: `UI-only helper: filter options of the parts list (${UI_HELPER}).`
    },
    getPartsListPageForWorkspace: { tool: "list_parts" }
  },
  "src/server/purchase-orders/purchaseOrderActions.ts": {
    getPurchaseOrdersForWorkspace: { tool: "list_purchase_orders" },
    getPurchaseOrderDetailForWorkspace: { tool: "get_purchase_order" },
    getPartPurchaseOrderHistoryForWorkspace: { tool: "get_part_purchase_history" },
    getNextOrderNumberForWorkspace: {
      excluded: `UI-only helper: the "next number" preview of the purchase order dialog (${UI_HELPER}).`
    },
    getPurchaseOrderPlatformsForWorkspace: {
      excluded: `UI-only helper: platform suggestions and filter options of the purchase orders list (${UI_HELPER}).`
    },
    searchSupplierOrganizationsForWorkspace: { tool: "search_suppliers" },
    lookupSupplierItemForWorkspace: { tool: "lookup_supplier_item" },
    createPurchaseOrderForWorkspace: { tool: "create_purchase_order" },
    updatePurchaseOrderForWorkspace: { tool: "update_purchase_order" },
    // One save of what the tools of the order, its items and its costs change call by call (#804).
    savePurchaseOrderForWorkspace: { tool: "update_purchase_order" },
    deletePurchaseOrderForWorkspace: { tool: "delete_purchase_order" },
    addOrderItemForWorkspace: { tool: "add_purchase_order_item" },
    updateOrderItemForWorkspace: { tool: "update_purchase_order_item" },
    removeOrderItemForWorkspace: { tool: "remove_purchase_order_item" },
    addAdditionalCostForWorkspace: { tool: "add_purchase_order_cost" },
    updateAdditionalCostForWorkspace: { tool: "update_purchase_order_cost" },
    deleteAdditionalCostForWorkspace: { tool: "delete_purchase_order_cost" },
    markOrderedForWorkspace: { tool: "mark_purchase_order_ordered" },
    receiveItemsForWorkspace: { tool: "receive_purchase_order_items" },
    returnItemForWorkspace: { tool: "return_purchase_order_item" },
    undoReceiptForWorkspace: { tool: "undo_purchase_order_receipt" },
    changeReceiptDateForWorkspace: { tool: "change_purchase_order_receipt_date" },
    undoReturnForWorkspace: { tool: "undo_purchase_order_return" },
    addReceivedToEquipmentForWorkspace: { tool: "add_received_item_to_equipment" },
    undoAddReceivedToEquipmentForWorkspace: { tool: "undo_add_received_item_to_equipment" },
    revertOrderToDraftForWorkspace: { tool: "revert_purchase_order_to_draft" },
    closeOrderForWorkspace: { tool: "close_purchase_order" },
    cancelOrderForWorkspace: { tool: "cancel_purchase_order" },
    getExchangeRateForWorkspace: { tool: "get_exchange_rate" },
    getDraftPurchaseOrdersForWorkspace: { tool: "list_draft_purchase_orders" },
    addMultipleOrderItemsForWorkspace: { tool: "add_purchase_order_items" },
    saveManualExchangeRateForWorkspace: { tool: "save_exchange_rate" }
  },
  "src/server/shopping-lists/shoppingListActions.ts": {
    getShoppingListsForWorkspace: { tool: "list_shopping_lists" },
    getShoppingListDetailForWorkspace: { tool: "get_shopping_list" },
    getPartShoppingListMembershipForWorkspace: { tool: "get_part_shopping_lists" },
    getAllShoppingListsForWorkspace: { tool: "list_shopping_lists" },
    createShoppingListForWorkspace: { tool: "create_shopping_list" },
    updateShoppingListForWorkspace: { tool: "update_shopping_list" },
    saveShoppingListForWorkspace: { tool: "update_shopping_list" },
    deleteShoppingListForWorkspace: { tool: "delete_shopping_list" },
    addShoppingListItemForWorkspace: { tool: "add_shopping_list_item" },
    updateShoppingListItemForWorkspace: { tool: "update_shopping_list_item" },
    removeShoppingListItemForWorkspace: { tool: "remove_shopping_list_item" },
    convertShoppingListToOrderForWorkspace: { tool: "convert_shopping_list_to_purchase_order" },
    addMultipleShoppingListItemsForWorkspace: { tool: "add_shopping_list_items" }
  },
  "src/server/units/unitActions.ts": {
    getUnitsForWorkspace: { tool: "list_units" },
    getUnitsPageForWorkspace: { tool: "list_units" },
    createUnitForWorkspace: { tool: "create_unit" },
    updateUnitForWorkspace: { tool: "update_unit" },
    deleteUnitForWorkspace: { tool: "delete_unit" }
  },
  "src/server/user/displayPreferences.ts": {
    updateUserDisplayPreferences: { tool: "update_display_preferences" }
  },
  "src/server/workspaces/actions.ts": {
    createWorkspace: { tool: "create_workspace" },
    createWorkspaceWithGrant: { excluded: GRANTED_WORKSPACE },
    archiveWorkspace: { tool: "archive_workspace" },
    restoreWorkspaceFromPicker: { tool: "restore_workspace" },
    scheduleWorkspaceDeletion: {
      excluded: "Scheduled workspace deletion is not exposed (the owner, 2026-11-24, #79; confirmed 2026-12-16, ADR 0032)."
    },
    resetWorkspaceToDemoPreset: {
      excluded: "Reset to the demo preset is not exposed (the owner, 2026-11-24, #79; confirmed 2026-12-16, ADR 0032)."
    },
    loadStarterDictionaries: { tool: "load_starter_dictionaries" },
    setWorkspaceUsageCounting: {
      excluded:
        "While an installation counts no use, nobody is shown a switch for it (the owner, 2026-12-30, #659), and a tool's description is the same on every installation."
    }
  },
  "src/server/workspaces/inventoryDefaults.ts": {
    updateWorkspaceInventoryDefaults: { tool: "update_workspace_settings" }
  },
  "src/server/workspaces/orderingDefaults.ts": {
    updateWorkspaceOrderingDefaults: { tool: "update_workspace_settings" }
  }
};

export type PageCoverage =
  | { tools: readonly [string, ...string[]] }
  | { excluded: string }
  | { showsNoData: string }
  | { pending: `#${number}` };

/** Coverage entries by repository-relative `page.tsx` file. */
export type PageCoverageMap = Record<string, PageCoverage>;

const OAUTH_CONSENT =
  "The consent screen where the signed-in user approves an app's connection: part of signing in, which is not exposed (the owner, 2026-11-24, #79; confirmed 2026-12-16, ADR 0032). list_connected_apps shows its result.";

export const pageCoverage: PageCoverageMap = {
  "src/app/page.tsx": {
    showsNoData: "Redirects to the last workspace used (or to sign-in); it shows nothing of its own."
  },
  "src/app/sign-in/page.tsx": { excluded: AUTH },
  "src/app/sign-in/refused/page.tsx": { excluded: AUTH },
  "src/app/signed-out/page.tsx": { excluded: AUTH },
  "src/app/sign-up/page.tsx": { excluded: AUTH },
  "src/app/oauth/authorize/page.tsx": { excluded: OAUTH_CONSENT },
  // The invitations addressed to the account are the invited person's own (INVITEE).
  "src/app/workspaces/page.tsx": { tools: ["list_workspaces"] },
  "src/app/join/[token]/page.tsx": { excluded: INVITEE },
  "src/app/workspaces/new/page.tsx": { excluded: GRANTED_WORKSPACE },
  "src/app/admin/page.tsx": {
    tools: [
      "admin_list_users",
      "admin_list_workspaces",
      "admin_get_storage_usage",
      "admin_get_registration",
      "admin_list_invitations",
      "admin_list_feedback"
    ]
  },
  "src/app/admin/users/[userId]/page.tsx": {
    tools: ["admin_get_user", "admin_get_storage_usage", "admin_list_workspaces", "admin_get_workspace"]
  },
  "src/app/admin/workspaces/page.tsx": { tools: ["admin_list_workspaces"] },
  "src/app/admin/workspaces/[workspaceId]/page.tsx": { tools: ["admin_get_workspace"] },
  "src/app/admin/feedback/page.tsx": { tools: ["admin_list_feedback"] },
  "src/app/admin/feedback/[feedbackId]/page.tsx": { tools: ["admin_get_feedback", "admin_get_feedback_attachment"] },
  "src/app/feedback/page.tsx": { tools: ["list_my_feedback"] },
  "src/app/feedback/[feedbackId]/page.tsx": { tools: ["get_my_feedback"] },
  "src/app/w/[workspaceSlug]/page.tsx": {
    showsNoData: "Redirects to the workspace's parts; it shows nothing of its own."
  },
  "src/app/w/[workspaceSlug]/(shell)/parts/page.tsx": {
    tools: [
      "list_parts",
      "get_part",
      "get_part_category_tree",
      "get_category_attributes",
      "get_workspace_attributes",
      "list_units",
      "list_locations",
      "list_organizations",
      "get_part_stock_balances",
      "list_inventory_entries",
      "get_part_purchase_history",
      "get_part_shopping_lists",
      "get_part_build_allocations",
      "get_part_production_builds",
      "get_workspace"
    ]
  },
  "src/app/w/[workspaceSlug]/(shell)/part-categories/page.tsx": {
    tools: ["get_part_category_tree", "get_category_attributes", "get_workspace_attributes"]
  },
  "src/app/w/[workspaceSlug]/(shell)/attributes/page.tsx": { tools: ["list_attributes"] },
  "src/app/w/[workspaceSlug]/(shell)/units/page.tsx": { tools: ["list_units"] },
  "src/app/w/[workspaceSlug]/(shell)/locations/page.tsx": {
    tools: ["list_locations", "get_location", "get_location_stock", "list_equipment"]
  },
  "src/app/w/[workspaceSlug]/(shell)/equipment/page.tsx": {
    tools: ["list_equipment", "get_equipment", "list_equipment_files", "list_locations"]
  },
  "src/app/w/[workspaceSlug]/(shell)/stock-value/page.tsx": { tools: ["get_stock_value_report"] },
  "src/app/w/[workspaceSlug]/(shell)/low-stock/page.tsx": { tools: ["list_low_stock_parts"] },
  "src/app/w/[workspaceSlug]/(shell)/organizations/page.tsx": { tools: ["list_organizations", "get_organization"] },
  "src/app/w/[workspaceSlug]/(shell)/shopping-lists/page.tsx": { tools: ["list_shopping_lists", "get_shopping_list"] },
  "src/app/w/[workspaceSlug]/(shell)/purchase-orders/page.tsx": {
    tools: ["list_purchase_orders", "get_purchase_order", "list_locations"]
  },
  "src/app/w/[workspaceSlug]/(shell)/designs/page.tsx": {
    tools: ["list_designs", "get_design", "list_bom_line_items", "analyze_shortage"]
  },
  "src/app/w/[workspaceSlug]/(shell)/builds/page.tsx": { tools: ["list_builds", "get_build"] },
  "src/app/w/[workspaceSlug]/builds/[buildId]/pick-list/page.tsx": { tools: ["get_build_pick_list"] },
  "src/app/w/[workspaceSlug]/builds/[buildId]/assembly-list/page.tsx": { tools: ["get_build_assembly_list"] },
  "src/app/w/[workspaceSlug]/(shell)/settings/general/page.tsx": { tools: ["get_workspace"] },
  "src/app/w/[workspaceSlug]/(shell)/settings/members/page.tsx": { tools: ["list_workspace_members"] },
  "src/app/w/[workspaceSlug]/(shell)/settings/display/page.tsx": { tools: ["get_display_preferences"] },
  "src/app/w/[workspaceSlug]/(shell)/settings/inventory/page.tsx": { tools: ["get_workspace", "list_locations"] },
  "src/app/w/[workspaceSlug]/(shell)/settings/stock-integrity/page.tsx": { tools: ["get_stock_integrity_report"] },
  "src/app/w/[workspaceSlug]/(shell)/settings/ordering/page.tsx": { tools: ["get_workspace"] },
  "src/app/w/[workspaceSlug]/(shell)/settings/integrations/page.tsx": { tools: ["get_supplier_integrations"] },
  "src/app/w/[workspaceSlug]/(shell)/settings/api-tokens/page.tsx": { tools: ["list_api_tokens"] },
  "src/app/w/[workspaceSlug]/(shell)/settings/connected-apps/page.tsx": { tools: ["list_connected_apps"] }
};

/** Every MCP tool an entry of either inventory names, as `entry -> tool` pairs. */
export function coverageToolReferences(
  actions: ServerActionCoverageMap,
  pages: PageCoverageMap
): Array<{ entry: string; tool: string }> {
  const references: Array<{ entry: string; tool: string }> = [];

  for (const [file, entries] of Object.entries(actions)) {
    for (const [name, entry] of Object.entries(entries)) {
      if ("tool" in entry) references.push({ entry: `${file}#${name}`, tool: entry.tool });
    }
  }

  for (const [file, entry] of Object.entries(pages)) {
    if ("tools" in entry) {
      for (const tool of entry.tools) references.push({ entry: file, tool });
    }
  }

  return references;
}

/**
 * An exclusion's reason must cite the owner and a date, "the owner, YYYY-MM-DD" (#352): a gap a
 * thread chose by its own reading is not an exclusion.
 */
export const OWNER_CITATION = /\bthe owner, \d{4}-\d{2}-\d{2}\b/;

/**
 * The problems that fail the page check, given the `page.tsx` files found under `src/app`. Empty
 * when every page has an entry, every entry names a page, every tool list is non-empty and every
 * exclusion cites the owner.
 */
export function findPageCoverageProblems(pages: readonly string[], coverage: PageCoverageMap): string[] {
  const problems: string[] = [];

  for (const page of pages) {
    if (!Object.hasOwn(coverage, page)) {
      problems.push(
        `${page} is a page with no MCP coverage entry: name the MCP tools that return what it shows, or exclude it with the owner's reason, in src/server/mcp/coverage.ts (pageCoverage).`
      );
    }
  }

  for (const [page, entry] of Object.entries(coverage)) {
    if (!pages.includes(page)) {
      problems.push(`${page} has a page coverage entry but is no longer a page.`);
    } else if ("tools" in entry && entry.tools.some((tool) => tool.trim() === "")) {
      problems.push(`${page} names an empty MCP tool.`);
    } else if ("excluded" in entry && !OWNER_CITATION.test(entry.excluded)) {
      problems.push(`${page} is excluded without citing the owner and a date.`);
    } else if ("showsNoData" in entry && entry.showsNoData.trim() === "") {
      problems.push(`${page} says it shows no data without saying why.`);
    }
  }

  return problems;
}

/**
 * The problems that fail the check, given the server actions found in the source (by file, then
 * export names). Empty when every action has exactly one entry and every entry names an action.
 */
export function findCoverageProblems(
  actions: ReadonlyMap<string, readonly string[]>,
  coverage: ServerActionCoverageMap
): string[] {
  const problems: string[] = [];

  for (const [file, names] of actions) {
    for (const name of names) {
      if (!Object.hasOwn(coverage[file] ?? {}, name)) {
        problems.push(
          `${file}#${name} is a server action with no MCP coverage entry: map it to an MCP tool, or exclude it with a reason, in src/server/mcp/coverage.ts.`
        );
      }
    }
  }

  for (const [file, entries] of Object.entries(coverage)) {
    const names = actions.get(file) ?? [];

    for (const [name, entry] of Object.entries(entries)) {
      if (!names.includes(name)) {
        problems.push(`${file}#${name} has a coverage entry but is no longer a server action.`);
      } else if ("tool" in entry && entry.tool.trim() === "") {
        problems.push(`${file}#${name} names an empty MCP tool.`);
      } else if ("excluded" in entry && entry.excluded.trim() === "") {
        problems.push(`${file}#${name} is excluded without a reason.`);
      } else if ("excluded" in entry && !OWNER_CITATION.test(entry.excluded)) {
        problems.push(`${file}#${name} is excluded without citing the owner and a date.`);
      }
    }
  }

  return problems;
}

/** The entries still waiting for their issue, as `file#name` (actions) or `file` (pages) by issue. */
export function pendingCoverage(
  coverage: ServerActionCoverageMap,
  pages: PageCoverageMap = {}
): Map<string, string[]> {
  const pending = new Map<string, string[]>();
  const add = (issue: string, entry: string) => pending.set(issue, [...(pending.get(issue) ?? []), entry]);

  for (const [file, entries] of Object.entries(coverage)) {
    for (const [name, entry] of Object.entries(entries)) {
      if ("pending" in entry) add(entry.pending, `${file}#${name}`);
    }
  }

  for (const [file, entry] of Object.entries(pages)) {
    if ("pending" in entry) add(entry.pending, file);
  }

  return pending;
}
