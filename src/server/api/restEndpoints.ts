import type { z } from "zod";

import type { Operation } from "@/server/api/operations";
import {
  cancelWorkspaceInvitationOperation,
  inviteWorkspaceMemberOperation,
  listWorkspaceMembersOperation,
  removeWorkspaceMemberOperation,
  setWorkspaceMemberRolesOperation
} from "@/server/members/memberOperations";
import {
  assembleBuildDesignatorOperation,
  assembleBuildUnitOperation,
  cancelBuildOperation,
  closeBuildOperation,
  receiveBuildUnitsOperation,
  createBuildOperation,
  deleteBuildOperation,
  getBuildAssemblyListOperation,
  getBuildCreateOptionsOperation,
  getBuildOperation,
  getBuildPickListOperation,
  getPartBuildAllocationsOperation,
  getPartProductionBuildsOperation,
  listBuildsOperation,
  reassignBuildDesignatorOperation,
  setBuildAllocationsOperation,
  setBuildLineAllocationsOperation,
  startBuildOperation
} from "@/server/builds/buildOperations";
import {
  addDesignRevisionOperation,
  addShortageToShoppingListOperation,
  analyzeShortageOperation,
  createBomLineItemOperation,
  createDesignOperation,
  createDesignVariantOperation,
  deleteBomLineItemOperation,
  deleteDesignOperation,
  getDesignOperation,
  listBomLineItemsOperation,
  listDesignsOperation,
  previewBomLineItemMatchesOperation,
  updateBomLineItemOperation,
  updateDesignOperation,
  updateDesignRevisionOperation
} from "@/server/designs/designOperations";
import {
  addEquipmentFileFromBodyOperation,
  getEquipmentFileContentOperation
} from "@/server/equipment/equipmentFileEndpoints";
import {
  changeEquipmentStateOperation,
  createEquipmentOperation,
  deleteEquipmentFileOperation,
  deleteEquipmentOperation,
  getEquipmentOperation,
  listEquipmentFilesOperation,
  listEquipmentOperation,
  updateEquipmentFileOperation,
  updateEquipmentOperation
} from "@/server/equipment/equipmentOperations";
import {
  deleteSupplierMatchingsOperation,
  getSupplierIntegrationsOperation,
  getSupplierMatchingSuggestionsOperation,
  getSupplierPartAttributesOperation,
  listSupplierMatchingsOperation,
  saveSupplierMatchingOperation,
  searchSupplierPartsOperation
} from "@/server/integrations/supplierOperations";
import {
  createInventoryEntryOperation,
  getLocationStockOperation,
  postStockTakeOperation,
  getPartStockBalancesOperation,
  getStockIntegrityReportOperation,
  getStockValueReportOperation,
  listInventoryEntriesOperation
} from "@/server/inventory/inventoryOperations";
import {
  createLocationOperation,
  deleteLocationOperation,
  generateLocationsOperation,
  getLocationOperation,
  listLocationsOperation,
  updateLocationOperation
} from "@/server/inventory/locationOperations";
import {
  createOrganizationOperation,
  deleteOrganizationOperation,
  getOrganizationOperation,
  listOrganizationsOperation,
  updateOrganizationOperation
} from "@/server/organizations/organizationOperations";
import {
  attachCategoryAttributeOperation,
  createAttributeOperation,
  createChoiceOptionOperation,
  deleteAttributeOperation,
  deleteChoiceOptionOperation,
  detachCategoryAttributeOperation,
  getCategoryAttributesOperation,
  getWorkspaceAttributesOperation,
  listAttributesOperation,
  saveCategoryAttributeConfigurationOperation,
  saveWorkspaceAttributeConfigurationOperation,
  setCategoryValueAttributeOperation,
  updateAttributeOperation,
  updateChoiceOptionOperation
} from "@/server/parts/attributeOperations";
import {
  createPartCategoryOperation,
  createPartCategoryPathOperation,
  deletePartCategoryOperation,
  getPartCategoryTreeOperation,
  movePartCategoryOperation,
  updatePartCategoryOperation
} from "@/server/parts/categoryOperations";
import {
  addAdditionalCostOperation,
  addPurchaseOrderItemOperation,
  addPurchaseOrderItemsOperation,
  createPurchaseOrderOperation,
  deleteAdditionalCostOperation,
  deletePurchaseOrderOperation,
  getExchangeRateOperation,
  getPartPurchaseHistoryOperation,
  getPurchaseOrderOperation,
  listDraftPurchaseOrdersOperation,
  listPurchaseOrdersOperation,
  lookupSupplierItemOperation,
  markPurchaseOrderOrderedOperation,
  receivePurchaseOrderItemsOperation,
  returnPurchaseOrderItemOperation,
  changePurchaseOrderReceiptDateOperation,
  undoPurchaseOrderReceiptOperation,
  undoPurchaseOrderReturnOperation,
  addReceivedItemToEquipmentOperation,
  undoAddReceivedItemToEquipmentOperation,
  removePurchaseOrderItemOperation,
  revertPurchaseOrderToDraftOperation,
  closePurchaseOrderOperation,
  cancelPurchaseOrderOperation,
  saveExchangeRateOperation,
  searchSuppliersOperation,
  updateAdditionalCostOperation,
  updatePurchaseOrderItemOperation,
  updatePurchaseOrderOperation
} from "@/server/purchase-orders/purchaseOrderOperations";
import {
  addShoppingListItemOperation,
  addShoppingListItemsOperation,
  convertShoppingListToPurchaseOrderOperation,
  createShoppingListOperation,
  deleteShoppingListOperation,
  getPartShoppingListsOperation,
  getShoppingListOperation,
  listShoppingListsOperation,
  removeShoppingListItemOperation,
  updateShoppingListItemOperation,
  updateShoppingListOperation
} from "@/server/shopping-lists/shoppingListOperations";
import {
  createUnitOperation,
  deleteUnitOperation,
  listUnitsOperation,
  updateUnitOperation
} from "@/server/units/unitOperations";
import {
  createPartFromSupplierOperation,
  createPartOperation,
  createPartsOperation,
  deletePartOperation,
  deletePartsOperation,
  getPartOperation,
  listLowStockPartsOperation,
  listPartsOperation,
  updatePartOperation
} from "@/server/parts/partOperations";
import {
  getPartPricesOperation,
  refreshPartPricesOperation,
  setPartPriceOperation
} from "@/server/parts/supplierPriceOperations";
import {
  archiveWorkspaceOperation,
  createWorkspaceOperation,
  getDisplayPreferencesOperation,
  getWorkspaceOperation,
  listWorkspacesOperation,
  loadStarterDictionariesOperation,
  restoreWorkspaceOperation,
  updateDisplayPreferencesOperation,
  updateWorkspaceSettingsOperation,
  whoamiOperation
} from "@/server/workspaces/workspaceOperations";

/**
 * Every REST endpoint under `/api/v1` (#274), as the OpenAPI document describes it. Pure, so the
 * document can be built and validated in a unit test. Each area issue adds its endpoints here and a
 * route file under `src/app/api/v1/` that serves the same operation through `restOperation`.
 *
 * Conventions (`docs/agents/api-and-mcp.md` § *REST endpoints and MCP tools*):
 * - `path` is relative to `/api/v1`, with OpenAPI `{param}` placeholders, each an input field of
 *   the operation; its route file is under the matching `[param]` folder;
 * - a `get` endpoint reads its input from the query string, every other method from a JSON body;
 * - list endpoints are `get`, spread `listPageInputShape` and return `listPageOutputSchema`, so
 *   paging is `?cursor=<nextCursor>&pageSize=<n>` everywhere;
 * - a `{param}` in `path` is served by a `[param]` route segment and is an input field of the
 *   operation, taken from the path, not from the query string or body.
 */
export type RestMethod = "get" | "post" | "put" | "patch" | "delete";

export type RestEndpoint = {
  method: RestMethod;
  path: string;
  summary: string;
  tag: string;
  operation: Operation<z.ZodType, z.ZodType>;
  /**
   * `"user"` for an endpoint whose operation acts for the token's user rather than in a workspace
   * (`implementUserOperation`, ADR 0032 § 3); it takes no workspace header. Every other endpoint
   * acts in the workspace the header names (#349). An integration test checks this against the
   * implementations.
   */
  actsFor?: "user";
  /** Where the endpoint carries a file instead of JSON (#911): as the body of the request, or as its answer. */
  file?: "request" | "response";
};

export const REST_API_BASE_PATH = "/api/v1";

export const restEndpoints: RestEndpoint[] = [
  { method: "get", path: "/me", summary: "The caller", tag: "Workspace", operation: whoamiOperation, actsFor: "user" },
  {
    method: "get",
    path: "/workspace",
    summary: "The workspace of the request",
    tag: "Workspace",
    operation: getWorkspaceOperation
  },
  // Workspaces, settings and display preferences (#286)
  { method: "patch", path: "/workspace", summary: "Update the settings of the workspace of the request", tag: "Workspace", operation: updateWorkspaceSettingsOperation },
  { method: "post", path: "/workspace/starter-dictionaries", summary: "Load the starter dictionaries", tag: "Workspace", operation: loadStarterDictionariesOperation },
  { method: "get", path: "/workspaces", summary: "List the user's workspaces", tag: "Workspace", operation: listWorkspacesOperation, actsFor: "user" },
  { method: "post", path: "/workspaces", summary: "Create a workspace", tag: "Workspace", operation: createWorkspaceOperation, actsFor: "user" },
  { method: "post", path: "/workspaces/{id}/archive", summary: "Archive a workspace", tag: "Workspace", operation: archiveWorkspaceOperation, actsFor: "user" },
  { method: "post", path: "/workspaces/{id}/restore", summary: "Restore an archived workspace", tag: "Workspace", operation: restoreWorkspaceOperation, actsFor: "user" },
  // Members and invitations (#58)
  { method: "get", path: "/workspace/members", summary: "List the members, pending invitations and roles", tag: "Members", operation: listWorkspaceMembersOperation },
  { method: "put", path: "/workspace/members/{userId}/roles", summary: "Replace a member's roles", tag: "Members", operation: setWorkspaceMemberRolesOperation },
  { method: "delete", path: "/workspace/members/{userId}", summary: "Remove a member", tag: "Members", operation: removeWorkspaceMemberOperation },
  { method: "post", path: "/workspace/invitations", summary: "Invite an email address", tag: "Members", operation: inviteWorkspaceMemberOperation },
  { method: "delete", path: "/workspace/invitations/{invitationId}", summary: "Cancel a pending invitation", tag: "Members", operation: cancelWorkspaceInvitationOperation },
  { method: "get", path: "/me/display-preferences", summary: "The user's display preferences", tag: "Workspace", operation: getDisplayPreferencesOperation, actsFor: "user" },
  { method: "patch", path: "/me/display-preferences", summary: "Update the user's display preferences", tag: "Workspace", operation: updateDisplayPreferencesOperation, actsFor: "user" },
  {
    method: "get",
    path: "/organizations",
    summary: "List organizations",
    tag: "Organizations",
    operation: listOrganizationsOperation
  },
  {
    method: "post",
    path: "/organizations",
    summary: "Create an organization",
    tag: "Organizations",
    operation: createOrganizationOperation
  },
  {
    method: "get",
    path: "/organizations/{id}",
    summary: "Get an organization",
    tag: "Organizations",
    operation: getOrganizationOperation
  },
  {
    method: "patch",
    path: "/organizations/{id}",
    summary: "Update an organization",
    tag: "Organizations",
    operation: updateOrganizationOperation
  },
  {
    method: "delete",
    path: "/organizations/{id}",
    summary: "Delete an organization",
    tag: "Organizations",
    operation: deleteOrganizationOperation
  },
  // Workshop equipment (#893)
  { method: "get", path: "/equipment", summary: "List equipment", tag: "Equipment", operation: listEquipmentOperation },
  { method: "post", path: "/equipment", summary: "Record equipment", tag: "Equipment", operation: createEquipmentOperation },
  { method: "get", path: "/equipment/{id}", summary: "Get an equipment record with its history", tag: "Equipment", operation: getEquipmentOperation },
  { method: "patch", path: "/equipment/{id}", summary: "Update an equipment record", tag: "Equipment", operation: updateEquipmentOperation },
  { method: "delete", path: "/equipment/{id}", summary: "Delete an equipment record", tag: "Equipment", operation: deleteEquipmentOperation },
  { method: "post", path: "/equipment/{id}/state", summary: "Change the state of equipment", tag: "Equipment", operation: changeEquipmentStateOperation },
  { method: "get", path: "/equipment/{id}/files", summary: "List the files of an equipment record", tag: "Equipment", operation: listEquipmentFilesOperation },
  { method: "post", path: "/equipment/{id}/files", summary: "Add a file to an equipment record", tag: "Equipment", operation: addEquipmentFileFromBodyOperation, file: "request" },
  { method: "patch", path: "/equipment/{id}/files/{fileId}", summary: "Rename a file, or make a picture the main one", tag: "Equipment", operation: updateEquipmentFileOperation },
  { method: "delete", path: "/equipment/{id}/files/{fileId}", summary: "Delete a file of an equipment record", tag: "Equipment", operation: deleteEquipmentFileOperation },
  { method: "get", path: "/equipment/{id}/files/{fileId}/content", summary: "Download a file of an equipment record", tag: "Equipment", operation: getEquipmentFileContentOperation, file: "response" },
  // Part categories (#278)
  { method: "get", path: "/part-categories", summary: "The category tree", tag: "Part categories", operation: getPartCategoryTreeOperation },
  { method: "post", path: "/part-categories", summary: "Create a category", tag: "Part categories", operation: createPartCategoryOperation },
  { method: "post", path: "/part-categories/paths", summary: "Create a category path", tag: "Part categories", operation: createPartCategoryPathOperation },
  { method: "patch", path: "/part-categories/{categoryId}", summary: "Update a category", tag: "Part categories", operation: updatePartCategoryOperation },
  { method: "delete", path: "/part-categories/{categoryId}", summary: "Delete a category", tag: "Part categories", operation: deletePartCategoryOperation },
  { method: "post", path: "/part-categories/{categoryId}/move", summary: "Move a category", tag: "Part categories", operation: movePartCategoryOperation },
  // Attributes (#278)
  { method: "get", path: "/attributes", summary: "List attributes", tag: "Attributes", operation: listAttributesOperation },
  { method: "post", path: "/attributes", summary: "Create an attribute", tag: "Attributes", operation: createAttributeOperation },
  { method: "patch", path: "/attributes/{attributeId}", summary: "Update an attribute", tag: "Attributes", operation: updateAttributeOperation },
  { method: "delete", path: "/attributes/{attributeId}", summary: "Delete an attribute", tag: "Attributes", operation: deleteAttributeOperation },
  { method: "post", path: "/attributes/{attributeId}/choice-options", summary: "Add a choice option", tag: "Attributes", operation: createChoiceOptionOperation },
  { method: "patch", path: "/attribute-choice-options/{optionId}", summary: "Update a choice option", tag: "Attributes", operation: updateChoiceOptionOperation },
  { method: "delete", path: "/attribute-choice-options/{optionId}", summary: "Delete a choice option", tag: "Attributes", operation: deleteChoiceOptionOperation },
  { method: "get", path: "/part-categories/{categoryId}/attributes", summary: "A category's effective attributes", tag: "Attributes", operation: getCategoryAttributesOperation },
  { method: "put", path: "/part-categories/{categoryId}/attributes", summary: "Save a category's attribute configuration", tag: "Attributes", operation: saveCategoryAttributeConfigurationOperation },
  { method: "put", path: "/part-categories/{categoryId}/attributes/{attributeId}", summary: "Attach or override an attribute on a category", tag: "Attributes", operation: attachCategoryAttributeOperation },
  { method: "delete", path: "/part-categories/{categoryId}/attributes/{attributeId}", summary: "Detach an attribute from a category", tag: "Attributes", operation: detachCategoryAttributeOperation },
  { method: "put", path: "/part-categories/{categoryId}/value-attribute", summary: "Set a category's value attribute", tag: "Attributes", operation: setCategoryValueAttributeOperation },
  { method: "get", path: "/workspace/attributes", summary: "The workspace's attributes", tag: "Attributes", operation: getWorkspaceAttributesOperation },
  { method: "put", path: "/workspace/attributes", summary: "Save the workspace's attributes", tag: "Attributes", operation: saveWorkspaceAttributeConfigurationOperation },
  // Units (#278)
  { method: "get", path: "/units", summary: "List units", tag: "Units", operation: listUnitsOperation },
  { method: "post", path: "/units", summary: "Create a unit", tag: "Units", operation: createUnitOperation },
  { method: "patch", path: "/units/{unitId}", summary: "Update a unit", tag: "Units", operation: updateUnitOperation },
  { method: "delete", path: "/units/{unitId}", summary: "Delete a unit", tag: "Units", operation: deleteUnitOperation },
  // Parts (#277)
  { method: "get", path: "/parts", summary: "List parts", tag: "Parts", operation: listPartsOperation },
  { method: "post", path: "/parts", summary: "Create a part", tag: "Parts", operation: createPartOperation },
  { method: "post", path: "/parts/batch", summary: "Create up to 50 parts, each on its own", tag: "Parts", operation: createPartsOperation },
  { method: "delete", path: "/parts/batch", summary: "Delete up to 50 parts, each on its own", tag: "Parts", operation: deletePartsOperation },
  { method: "post", path: "/parts/from-supplier", summary: "Create a part from a supplier catalog number", tag: "Parts", operation: createPartFromSupplierOperation },
  // Supplier price list (#421)
  { method: "get", path: "/parts/{id}/prices", summary: "A part's supplier price list", tag: "Parts", operation: getPartPricesOperation },
  { method: "put", path: "/parts/{id}/prices", summary: "Set a part's price at one supplier", tag: "Parts", operation: setPartPriceOperation },
  { method: "post", path: "/parts/{id}/prices/refresh", summary: "Ask DigiKey for a part's prices", tag: "Parts", operation: refreshPartPricesOperation },
  { method: "get", path: "/parts/low-stock", summary: "Parts below their minimum stock", tag: "Parts", operation: listLowStockPartsOperation },
  { method: "get", path: "/parts/{id}", summary: "Get a part", tag: "Parts", operation: getPartOperation },
  {
    method: "patch",
    path: "/parts/{id}",
    summary: "Change a part",
    tag: "Parts",
    operation: updatePartOperation
  },
  {
    method: "delete",
    path: "/parts/{id}",
    summary: "Delete a part",
    tag: "Parts",
    operation: deletePartOperation
  },
  // Supplier lookup (#285)
  { method: "get", path: "/supplier-parts", summary: "Search the workspace's supplier", tag: "Supplier lookup", operation: searchSupplierPartsOperation },
  { method: "get", path: "/supplier-parts/attributes", summary: "A supplier part's attributes", tag: "Supplier lookup", operation: getSupplierPartAttributesOperation },
  { method: "post", path: "/supplier-matching-suggestions", summary: "Matching suggestions for a supplier part", tag: "Supplier lookup", operation: getSupplierMatchingSuggestionsOperation },
  // Stored supplier matchings (#509)
  { method: "get", path: "/supplier-matchings", summary: "List stored supplier matchings", tag: "Supplier lookup", operation: listSupplierMatchingsOperation },
  { method: "put", path: "/supplier-matchings", summary: "Save a supplier category's matching", tag: "Supplier lookup", operation: saveSupplierMatchingOperation },
  { method: "delete", path: "/supplier-matchings", summary: "Delete stored supplier matchings", tag: "Supplier lookup", operation: deleteSupplierMatchingsOperation },
  // Supplier set-up status (#352): a yes or no per supplier, never a credential
  { method: "get", path: "/workspace/supplier-integrations", summary: "Whether DigiKey and TME are set up", tag: "Supplier lookup", operation: getSupplierIntegrationsOperation },
  // Shopping lists (#281)
  { method: "get", path: "/shopping-lists", summary: "List shopping lists", tag: "Shopping lists", operation: listShoppingListsOperation },
  { method: "post", path: "/shopping-lists", summary: "Create a shopping list", tag: "Shopping lists", operation: createShoppingListOperation },
  { method: "get", path: "/shopping-lists/{listId}", summary: "Get a shopping list with its items", tag: "Shopping lists", operation: getShoppingListOperation },
  { method: "patch", path: "/shopping-lists/{listId}", summary: "Update a shopping list", tag: "Shopping lists", operation: updateShoppingListOperation },
  { method: "delete", path: "/shopping-lists/{listId}", summary: "Delete a shopping list", tag: "Shopping lists", operation: deleteShoppingListOperation },
  { method: "post", path: "/shopping-lists/{listId}/items", summary: "Add a part to a shopping list", tag: "Shopping lists", operation: addShoppingListItemOperation },
  { method: "post", path: "/shopping-lists/{listId}/items/batch", summary: "Add several parts to a shopping list", tag: "Shopping lists", operation: addShoppingListItemsOperation },
  { method: "patch", path: "/shopping-lists/{listId}/items/{itemId}", summary: "Update a shopping list item", tag: "Shopping lists", operation: updateShoppingListItemOperation },
  { method: "delete", path: "/shopping-lists/{listId}/items/{itemId}", summary: "Remove a shopping list item", tag: "Shopping lists", operation: removeShoppingListItemOperation },
  { method: "post", path: "/shopping-lists/{listId}/convert-to-purchase-order", summary: "Put shopping list items on a purchase order", tag: "Shopping lists", operation: convertShoppingListToPurchaseOrderOperation },
  { method: "get", path: "/parts/{id}/shopping-lists", summary: "The shopping lists a part is on", tag: "Shopping lists", operation: getPartShoppingListsOperation },
  { method: "get", path: "/builds", summary: "List builds", tag: "Builds", operation: listBuildsOperation },
  { method: "post", path: "/builds", summary: "Create a build", tag: "Builds", operation: createBuildOperation },
  { method: "get", path: "/builds/create-options", summary: "Designs, revisions and locations a build can be created from", tag: "Builds", operation: getBuildCreateOptionsOperation },
  { method: "get", path: "/builds/{buildId}", summary: "Get a build with its lines, allocations and units", tag: "Builds", operation: getBuildOperation },
  { method: "delete", path: "/builds/{buildId}", summary: "Delete a build", tag: "Builds", operation: deleteBuildOperation },
  { method: "put", path: "/builds/{buildId}/allocations", summary: "Replace a build's whole allocation", tag: "Builds", operation: setBuildAllocationsOperation },
  { method: "put", path: "/builds/{buildId}/lines/{lineId}/allocations", summary: "Replace the allocation of one build line", tag: "Builds", operation: setBuildLineAllocationsOperation },
  { method: "post", path: "/builds/{buildId}/assignments/{assignmentId}/reassign", summary: "Change a designator's part or source location", tag: "Builds", operation: reassignBuildDesignatorOperation },
  { method: "post", path: "/builds/{buildId}/start", summary: "Start a build", tag: "Builds", operation: startBuildOperation },
  { method: "post", path: "/builds/{buildId}/assignments/{assignmentId}/assemble", summary: "Assemble one designator of one unit", tag: "Builds", operation: assembleBuildDesignatorOperation },
  { method: "post", path: "/builds/{buildId}/assemble-unit", summary: "Assemble one whole unit", tag: "Builds", operation: assembleBuildUnitOperation },
  { method: "post", path: "/builds/{buildId}/receive-units", summary: "Receive finished units", tag: "Builds", operation: receiveBuildUnitsOperation },
  { method: "post", path: "/builds/{buildId}/close", summary: "Close a build early", tag: "Builds", operation: closeBuildOperation },
  { method: "post", path: "/builds/{buildId}/cancel", summary: "Cancel a build", tag: "Builds", operation: cancelBuildOperation },
  { method: "get", path: "/builds/{buildId}/pick-list", summary: "A build's pick list", tag: "Builds", operation: getBuildPickListOperation },
  { method: "get", path: "/builds/{buildId}/assembly-list", summary: "A build's assembly list", tag: "Builds", operation: getBuildAssemblyListOperation },
  { method: "get", path: "/parts/{id}/build-allocations", summary: "The builds allocating or reserving a part", tag: "Builds", operation: getPartBuildAllocationsOperation },
  { method: "get", path: "/parts/{id}/production-builds", summary: "The started builds producing a part", tag: "Builds", operation: getPartProductionBuildsOperation },
  { method: "get", path: "/designs", summary: "List designs", tag: "Designs", operation: listDesignsOperation },
  { method: "post", path: "/designs", summary: "Create a design", tag: "Designs", operation: createDesignOperation },
  { method: "get", path: "/designs/{designId}", summary: "Get a design with its revisions", tag: "Designs", operation: getDesignOperation },
  { method: "patch", path: "/designs/{designId}", summary: "Update a design", tag: "Designs", operation: updateDesignOperation },
  { method: "delete", path: "/designs/{designId}", summary: "Delete a design", tag: "Designs", operation: deleteDesignOperation },
  { method: "post", path: "/designs/{designId}/variants", summary: "Create a variant of a design", tag: "Designs", operation: createDesignVariantOperation },
  { method: "post", path: "/designs/{designId}/revisions", summary: "Add a revision to a design", tag: "Designs", operation: addDesignRevisionOperation },
  { method: "patch", path: "/design-revisions/{revisionId}", summary: "Update a design revision", tag: "Designs", operation: updateDesignRevisionOperation },
  { method: "get", path: "/design-revisions/{revisionId}/bom-lines", summary: "A revision's BOM line items", tag: "Designs", operation: listBomLineItemsOperation },
  { method: "post", path: "/design-revisions/{revisionId}/bom-lines", summary: "Add a BOM line item", tag: "Designs", operation: createBomLineItemOperation },
  { method: "put", path: "/bom-lines/{lineItemId}", summary: "Replace a BOM line item", tag: "Designs", operation: updateBomLineItemOperation },
  { method: "delete", path: "/bom-lines/{lineItemId}", summary: "Delete a BOM line item", tag: "Designs", operation: deleteBomLineItemOperation },
  { method: "post", path: "/bom-lines/preview-matches", summary: "Preview the parts a BOM line would match", tag: "Designs", operation: previewBomLineItemMatchesOperation },
  { method: "get", path: "/design-revisions/{revisionId}/shortage", summary: "Shortage analysis of a revision", tag: "Designs", operation: analyzeShortageOperation },
  { method: "post", path: "/design-revisions/{revisionId}/shortage/shopping-list", summary: "Add a revision's shortage to a shopping list", tag: "Designs", operation: addShortageToShoppingListOperation },
  // Locations and inventory (#280)
  {
    method: "get",
    path: "/locations",
    summary: "List storage locations",
    tag: "Locations",
    operation: listLocationsOperation
  },
  {
    method: "post",
    path: "/locations",
    summary: "Create a storage location",
    tag: "Locations",
    operation: createLocationOperation
  },
  {
    method: "post",
    path: "/locations/generate",
    summary: "Generate a location hierarchy",
    tag: "Locations",
    operation: generateLocationsOperation
  },
  {
    method: "get",
    path: "/locations/{id}",
    summary: "Get a storage location",
    tag: "Locations",
    operation: getLocationOperation
  },
  {
    method: "patch",
    path: "/locations/{id}",
    summary: "Update or archive a storage location",
    tag: "Locations",
    operation: updateLocationOperation
  },
  {
    method: "delete",
    path: "/locations/{id}",
    summary: "Delete a storage location",
    tag: "Locations",
    operation: deleteLocationOperation
  },
  {
    method: "get",
    path: "/locations/{id}/stock",
    summary: "Stock stored at a location",
    tag: "Inventory",
    operation: getLocationStockOperation
  },
  {
    method: "post",
    path: "/locations/{id}/stock-take",
    summary: "Stock-take of a location",
    tag: "Inventory",
    operation: postStockTakeOperation
  },
  {
    method: "get",
    path: "/inventory/entries",
    summary: "A part's stock movement history",
    tag: "Inventory",
    operation: listInventoryEntriesOperation
  },
  {
    method: "post",
    path: "/inventory/entries",
    summary: "Record a stock movement",
    tag: "Inventory",
    operation: createInventoryEntryOperation
  },
  {
    method: "get",
    path: "/inventory/balances",
    summary: "A part's stock per location",
    tag: "Inventory",
    operation: getPartStockBalancesOperation
  },
  {
    method: "get",
    path: "/inventory/stock-value",
    summary: "The stock value report",
    tag: "Inventory",
    operation: getStockValueReportOperation
  },
  {
    method: "get",
    path: "/inventory/stock-integrity",
    summary: "The stock integrity report",
    tag: "Inventory",
    operation: getStockIntegrityReportOperation
  },
  // Purchase orders (#282)
  { method: "get", path: "/purchase-orders", summary: "List purchase orders", tag: "Purchase orders", operation: listPurchaseOrdersOperation },
  { method: "post", path: "/purchase-orders", summary: "Create a purchase order", tag: "Purchase orders", operation: createPurchaseOrderOperation },
  { method: "get", path: "/purchase-orders/drafts", summary: "Draft purchase orders a part can be added to", tag: "Purchase orders", operation: listDraftPurchaseOrdersOperation },
  { method: "get", path: "/purchase-orders/{orderId}", summary: "Get a purchase order with its items and costs", tag: "Purchase orders", operation: getPurchaseOrderOperation },
  { method: "patch", path: "/purchase-orders/{orderId}", summary: "Update a purchase order", tag: "Purchase orders", operation: updatePurchaseOrderOperation },
  { method: "delete", path: "/purchase-orders/{orderId}", summary: "Delete a purchase order", tag: "Purchase orders", operation: deletePurchaseOrderOperation },
  { method: "post", path: "/purchase-orders/{orderId}/items", summary: "Add an item to a purchase order", tag: "Purchase orders", operation: addPurchaseOrderItemOperation },
  { method: "post", path: "/purchase-orders/{orderId}/items/batch", summary: "Add several lines to a purchase order", tag: "Purchase orders", operation: addPurchaseOrderItemsOperation },
  { method: "patch", path: "/purchase-orders/{orderId}/items/{itemId}", summary: "Update a purchase order item", tag: "Purchase orders", operation: updatePurchaseOrderItemOperation },
  { method: "delete", path: "/purchase-orders/{orderId}/items/{itemId}", summary: "Remove a purchase order item", tag: "Purchase orders", operation: removePurchaseOrderItemOperation },
  { method: "post", path: "/purchase-orders/{orderId}/additional-costs", summary: "Add an additional cost", tag: "Purchase orders", operation: addAdditionalCostOperation },
  { method: "patch", path: "/purchase-orders/{orderId}/additional-costs/{costId}", summary: "Update an additional cost", tag: "Purchase orders", operation: updateAdditionalCostOperation },
  { method: "delete", path: "/purchase-orders/{orderId}/additional-costs/{costId}", summary: "Delete an additional cost", tag: "Purchase orders", operation: deleteAdditionalCostOperation },
  { method: "post", path: "/purchase-orders/{orderId}/mark-ordered", summary: "Mark a purchase order ordered", tag: "Purchase orders", operation: markPurchaseOrderOrderedOperation },
  { method: "post", path: "/purchase-orders/{orderId}/receive", summary: "Receive purchase order items into locations", tag: "Purchase orders", operation: receivePurchaseOrderItemsOperation },
  { method: "post", path: "/purchase-orders/{orderId}/return", summary: "Return received pieces to the supplier", tag: "Purchase orders", operation: returnPurchaseOrderItemOperation },
  { method: "post", path: "/purchase-orders/{orderId}/receipts/{receiptId}/undo", summary: "Undo a delivery received by mistake", tag: "Purchase orders", operation: undoPurchaseOrderReceiptOperation },
  { method: "patch", path: "/purchase-orders/{orderId}/receipts/{receiptId}", summary: "Change the day a delivery arrived", tag: "Purchase orders", operation: changePurchaseOrderReceiptDateOperation },
  { method: "post", path: "/purchase-orders/{orderId}/returns/{returnId}/undo", summary: "Undo a return recorded by mistake", tag: "Purchase orders", operation: undoPurchaseOrderReturnOperation },
  { method: "post", path: "/purchase-orders/{orderId}/items/{itemId}/equipment", summary: "Make equipment records of a received item", tag: "Purchase orders", operation: addReceivedItemToEquipmentOperation },
  { method: "delete", path: "/purchase-orders/{orderId}/items/{itemId}/equipment", summary: "Undo making equipment records of a received item", tag: "Purchase orders", operation: undoAddReceivedItemToEquipmentOperation },
  { method: "post", path: "/purchase-orders/{orderId}/revert-to-draft", summary: "Revert a purchase order to draft", tag: "Purchase orders", operation: revertPurchaseOrderToDraftOperation },
  { method: "post", path: "/purchase-orders/{orderId}/close", summary: "Close a partly received purchase order", tag: "Purchase orders", operation: closePurchaseOrderOperation },
  { method: "post", path: "/purchase-orders/{orderId}/cancel", summary: "Cancel a purchase order", tag: "Purchase orders", operation: cancelPurchaseOrderOperation },
  { method: "get", path: "/parts/{id}/purchase-history", summary: "A part's purchase history", tag: "Purchase orders", operation: getPartPurchaseHistoryOperation },
  { method: "get", path: "/parts/{id}/supplier-item", summary: "Look a part up at the active supplier integration", tag: "Purchase orders", operation: lookupSupplierItemOperation },
  { method: "get", path: "/suppliers", summary: "Search supplier organizations", tag: "Purchase orders", operation: searchSuppliersOperation },
  { method: "get", path: "/exchange-rates", summary: "The exchange rate for a currency pair and day", tag: "Purchase orders", operation: getExchangeRateOperation },
  { method: "put", path: "/exchange-rates", summary: "Save a manual exchange rate", tag: "Purchase orders", operation: saveExchangeRateOperation }
];
