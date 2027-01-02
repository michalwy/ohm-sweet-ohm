import "server-only";

import type { ContentBlock } from "@modelcontextprotocol/server";

import type { WorkspaceActor } from "@/server/access-control/actor";
import * as adminApi from "@/server/admin/adminApi";
import * as apiTokenApi from "@/server/api-tokens/apiTokenApi";
import * as feedbackApi from "@/server/feedback/feedbackApi";
import * as memberApi from "@/server/members/memberApi";
import type { OperationImplementation } from "@/server/api/execute";
import {
  createInventoryEntryImplementation,
  getLocationStockImplementation,
  postStockTakeImplementation,
  getPartStockBalancesImplementation,
  getStockIntegrityReportImplementation,
  getStockValueReportImplementation,
  listInventoryEntriesImplementation
} from "@/server/inventory/inventoryApi";
import {
  createLocationImplementation,
  deleteLocationImplementation,
  generateLocationsImplementation,
  getLocationImplementation,
  listLocationsImplementation,
  updateLocationImplementation
} from "@/server/inventory/locationApi";
import {
  createOrganizationImplementation,
  deleteOrganizationImplementation,
  getOrganizationImplementation,
  listOrganizationsImplementation,
  updateOrganizationImplementation
} from "@/server/organizations/organizationApi";
import * as buildApi from "@/server/builds/buildApi";
import * as designApi from "@/server/designs/designApi";
import * as equipmentApi from "@/server/equipment/equipmentApi";
import * as supplierApi from "@/server/integrations/supplierApi";
import * as attributeApi from "@/server/parts/attributeApi";
import * as categoryApi from "@/server/parts/categoryApi";
import * as supplierPricesApi from "@/server/parts/supplierPricesApi";
import * as purchaseOrderApi from "@/server/purchase-orders/purchaseOrderApi";
import * as shoppingListApi from "@/server/shopping-lists/shoppingListApi";
import * as unitApi from "@/server/units/unitApi";
import { answerOrderSummary } from "@/server/mcp/orderSummaryAnswers";
import {
  createPartsImplementation,
  createPartFromSupplierImplementation,
  createPartImplementation,
  deletePartImplementation,
  deletePartsImplementation,
  getPartImplementation,
  listLowStockPartsImplementation,
  listPartsImplementation,
  updatePartImplementation
} from "@/server/parts/partsApi";
import * as connectedAppApi from "@/server/oauth/connectedAppApi";
import * as workspaceApi from "@/server/workspaces/workspaceApi";
import type { McpAppViewName } from "@/server/mcp/apps/views";

/**
 * How a tool behaves, as MCP annotations tell clients (#275). Every tool says whether it only
 * reads; a tool that writes also says whether it can destroy data (delete, overwrite) — clients ask
 * the user before calling a destructive tool. Declared explicitly, never left to the client's
 * defaults (which assume the worst).
 */
export type McpToolBehavior = (
  | { readOnly: true }
  | { readOnly: false; destructive: boolean; idempotent?: boolean }
) & {
  /**
   * True for a tool that reaches outside the app — the supplier lookup tools call DigiKey or TME
   * (#285). Every other tool works on the workspace's own data only.
   */
  openWorld?: boolean;
};

/** `actor` is the caller in the call's workspace for a tool that acts in one. */
export type ToolContent = (args: Record<string, unknown>, actor: WorkspaceActor) => Promise<ContentBlock[]>;

export type McpTool = {
  title: string;
  implementation: OperationImplementation;
  behavior: McpToolBehavior;
  /**
   * The MCP App view a host that supports MCP Apps shows for this tool's result (#355,
   * `apps/views.ts`). The tool's result is the same with or without it.
   */
  view?: McpAppViewName;
  /**
   * Content a tool answers with besides its result as JSON (#515): a file as image content or an
   * embedded resource. Called with the call's arguments and its caller, only after the operation succeeded;
   * a domain error it throws is the tool's error.
   */
  content?: ToolContent;
  /**
   * A text block the tool's answer starts with, before its result (#537): what in the result was
   * written by someone outside the instance's administration and is to be read as data only.
   */
  notice?: string;
};

/**
 * Declares an MCP tool over an operation implementation — the same one the REST endpoint serves.
 * The tool's name, description, input and output schemas come from the operation.
 */
export function defineMcpTool(
  title: string,
  implementation: OperationImplementation,
  behavior: McpToolBehavior,
  options: { view?: McpAppViewName; content?: McpTool["content"]; notice?: string } = {}
): McpTool {
  return {
    title,
    implementation,
    behavior,
    ...(options.view ? { view: options.view } : {}),
    ...(options.content ? { content: options.content } : {}),
    ...(options.notice ? { notice: options.notice } : {})
  };
}

/**
 * The registry: every tool the MCP server at `/api/mcp` offers. Each area issue appends its tools
 * here. Tool names are stable once released (ADR 0030).
 */
export const mcpTools: McpTool[] = [
  defineMcpTool("Who am I", workspaceApi.whoamiImplementation, { readOnly: true }),
  // Workspaces, settings and display preferences (#286)
  defineMcpTool("The token's workspace", workspaceApi.getWorkspaceImplementation, { readOnly: true }),
  defineMcpTool("Update workspace settings", workspaceApi.updateWorkspaceSettingsImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Load starter dictionaries", workspaceApi.loadStarterDictionariesImplementation, { readOnly: false, destructive: false, idempotent: true }),
  defineMcpTool("List my workspaces", workspaceApi.listWorkspacesImplementation, { readOnly: true }),
  defineMcpTool("Create a workspace", workspaceApi.createWorkspaceImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Archive a workspace", workspaceApi.archiveWorkspaceImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Restore a workspace", workspaceApi.restoreWorkspaceImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("My display preferences", workspaceApi.getDisplayPreferencesImplementation, { readOnly: true }),
  defineMcpTool("Update my display preferences", workspaceApi.updateDisplayPreferencesImplementation, { readOnly: false, destructive: true, idempotent: true }),
  // Members and invitations (#58)
  defineMcpTool("List workspace members", memberApi.listWorkspaceMembersImplementation, { readOnly: true }),
  defineMcpTool("Invite a workspace member", memberApi.inviteWorkspaceMemberImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Cancel a workspace invitation", memberApi.cancelWorkspaceInvitationImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Set a member's roles", memberApi.setWorkspaceMemberRolesImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Remove a workspace member", memberApi.removeWorkspaceMemberImplementation, { readOnly: false, destructive: true }),
  // Feedback, API tokens, connected apps and supplier set-up status (#352)
  defineMcpTool("Send feedback", feedbackApi.sendFeedbackImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("List my feedback", feedbackApi.listMyFeedbackImplementation, { readOnly: true }),
  defineMcpTool("Get my feedback", feedbackApi.getMyFeedbackImplementation, { readOnly: true }),
  defineMcpTool("Comment on my feedback", feedbackApi.commentOnMyFeedbackImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Reopen my feedback", feedbackApi.reopenMyFeedbackImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("List my API tokens", apiTokenApi.listApiTokensImplementation, { readOnly: true }),
  defineMcpTool("Revoke an API token", apiTokenApi.revokeApiTokenImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("List my connected apps", connectedAppApi.listConnectedAppsImplementation, { readOnly: true }),
  defineMcpTool("Disconnect a connected app", connectedAppApi.disconnectConnectedAppImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Supplier integrations status", supplierApi.getSupplierIntegrationsImplementation, { readOnly: true }),
  defineMcpTool("List organizations", listOrganizationsImplementation, { readOnly: true }),
  defineMcpTool("Get an organization", getOrganizationImplementation, { readOnly: true }),
  defineMcpTool("Create an organization", createOrganizationImplementation, {
    readOnly: false,
    destructive: false
  }),
  defineMcpTool("Update an organization", updateOrganizationImplementation, {
    readOnly: false,
    destructive: true,
    idempotent: true
  }),
  defineMcpTool("Delete an organization", deleteOrganizationImplementation, {
    readOnly: false,
    destructive: true
  }),
  // Part categories (#278)
  defineMcpTool("Part category tree", categoryApi.getPartCategoryTreeImplementation, { readOnly: true }),
  defineMcpTool("Create part category", categoryApi.createPartCategoryImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Create part category path", categoryApi.createPartCategoryPathImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Update part category", categoryApi.updatePartCategoryImplementation, { readOnly: false, destructive: false, idempotent: true }),
  defineMcpTool("Move part category", categoryApi.movePartCategoryImplementation, { readOnly: false, destructive: false, idempotent: true }),
  defineMcpTool("Delete part category", categoryApi.deletePartCategoryImplementation, { readOnly: false, destructive: true }),
  // Attributes (#278)
  defineMcpTool("List attributes", attributeApi.listAttributesImplementation, { readOnly: true }),
  defineMcpTool("Create attribute", attributeApi.createAttributeImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Update attribute", attributeApi.updateAttributeImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Delete attribute", attributeApi.deleteAttributeImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Create attribute choice option", attributeApi.createChoiceOptionImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Update attribute choice option", attributeApi.updateChoiceOptionImplementation, { readOnly: false, destructive: false, idempotent: true }),
  defineMcpTool("Delete attribute choice option", attributeApi.deleteChoiceOptionImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Category attributes", attributeApi.getCategoryAttributesImplementation, { readOnly: true }),
  defineMcpTool("Attach category attribute", attributeApi.attachCategoryAttributeImplementation, { readOnly: false, destructive: false, idempotent: true }),
  defineMcpTool("Detach category attribute", attributeApi.detachCategoryAttributeImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Set category value attribute", attributeApi.setCategoryValueAttributeImplementation, { readOnly: false, destructive: false, idempotent: true }),
  defineMcpTool("Save category attribute configuration", attributeApi.saveCategoryAttributeConfigurationImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Workspace attributes", attributeApi.getWorkspaceAttributesImplementation, { readOnly: true }),
  defineMcpTool("Save workspace attribute configuration", attributeApi.saveWorkspaceAttributeConfigurationImplementation, { readOnly: false, destructive: true, idempotent: true }),
  // Units (#278)
  defineMcpTool("List units", unitApi.listUnitsImplementation, { readOnly: true }),
  defineMcpTool("Create unit", unitApi.createUnitImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Update unit", unitApi.updateUnitImplementation, { readOnly: false, destructive: false, idempotent: true }),
  defineMcpTool("Delete unit", unitApi.deleteUnitImplementation, { readOnly: false, destructive: true }),
  // Parts (#277)
  // Shown as the parts and stock table where the host supports MCP Apps (#355)
  defineMcpTool("List parts", listPartsImplementation, { readOnly: true }, { view: "parts-table" }),
  defineMcpTool("Get a part", getPartImplementation, { readOnly: true }),
  defineMcpTool("Create a part", createPartImplementation, { readOnly: false, destructive: false }),
  // #510: searches DigiKey or TME, as the add-part dialog does
  defineMcpTool("Create a part from a supplier number", createPartFromSupplierImplementation, { readOnly: false, destructive: false, openWorld: true }),
  // #511: items from a supplier search DigiKey or TME, one search each
  defineMcpTool("Create parts", createPartsImplementation, { readOnly: false, destructive: false, openWorld: true }),
  defineMcpTool("Change a part", updatePartImplementation, {
    readOnly: false,
    destructive: true,
    idempotent: true
  }),
  defineMcpTool("Delete a part", deletePartImplementation, { readOnly: false, destructive: true }),
  // Up to 50, after one question that lists them all (#687)
  defineMcpTool("Delete parts", deletePartsImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Parts below minimum stock", listLowStockPartsImplementation, { readOnly: true }),
  // Supplier price list (#421): refreshing asks DigiKey
  defineMcpTool("A part's supplier prices", supplierPricesApi.getPartPricesImplementation, { readOnly: true }),
  defineMcpTool("Refresh a part's prices", supplierPricesApi.refreshPartPricesImplementation, { readOnly: false, destructive: false, openWorld: true }),
  defineMcpTool("Set a part's supplier price", supplierPricesApi.setPartPriceImplementation, { readOnly: false, destructive: true, idempotent: true }),
  // Supplier lookup (#285): the search and the attribute lookup call DigiKey or TME
  defineMcpTool("Search supplier parts", supplierApi.searchSupplierPartsImplementation, { readOnly: true, openWorld: true }),
  defineMcpTool("Supplier part attributes", supplierApi.getSupplierPartAttributesImplementation, { readOnly: true, openWorld: true }),
  defineMcpTool("Supplier matching suggestions", supplierApi.getSupplierMatchingSuggestionsImplementation, { readOnly: true }),
  // Stored supplier matchings (#509): the workspace's own data, no supplier request
  defineMcpTool("List supplier matchings", supplierApi.listSupplierMatchingsImplementation, { readOnly: true }),
  defineMcpTool("Save a supplier matching", supplierApi.saveSupplierMatchingImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Delete supplier matchings", supplierApi.deleteSupplierMatchingsImplementation, { readOnly: false, destructive: true, idempotent: true }),
  // Shopping lists (#281)
  defineMcpTool("List shopping lists", shoppingListApi.listShoppingListsImplementation, { readOnly: true }),
  defineMcpTool("Get a shopping list", shoppingListApi.getShoppingListImplementation, { readOnly: true }),
  defineMcpTool("Create a shopping list", shoppingListApi.createShoppingListImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Update a shopping list", shoppingListApi.updateShoppingListImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Delete a shopping list", shoppingListApi.deleteShoppingListImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Add a part to a shopping list", shoppingListApi.addShoppingListItemImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Add parts to a shopping list", shoppingListApi.addShoppingListItemsImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Update a shopping list item", shoppingListApi.updateShoppingListItemImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Remove a shopping list item", shoppingListApi.removeShoppingListItemImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Shopping lists of a part", shoppingListApi.getPartShoppingListsImplementation, { readOnly: true }),
  defineMcpTool("Convert a shopping list to a purchase order", shoppingListApi.convertShoppingListToPurchaseOrderImplementation, { readOnly: false, destructive: false }),
  // Builds (#284)
  defineMcpTool("List builds", buildApi.listBuildsImplementation, { readOnly: true }),
  defineMcpTool("Get a build", buildApi.getBuildImplementation, { readOnly: true }),
  defineMcpTool("Build creation options", buildApi.getBuildCreateOptionsImplementation, { readOnly: true }),
  defineMcpTool("Create a build", buildApi.createBuildImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Delete a build", buildApi.deleteBuildImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Set a build line's allocation", buildApi.setBuildLineAllocationsImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Set a build's allocations", buildApi.setBuildAllocationsImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Reassign a build designator", buildApi.reassignBuildDesignatorImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Start a build", buildApi.startBuildImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Assemble a build designator", buildApi.assembleBuildDesignatorImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Assemble a build unit", buildApi.assembleBuildUnitImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Receive finished build units", buildApi.receiveBuildUnitsImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Close a build early", buildApi.closeBuildImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Cancel a build", buildApi.cancelBuildImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Build pick list", buildApi.getBuildPickListImplementation, { readOnly: true }, { view: "build-pick-list" }),
  defineMcpTool("Build assembly list", buildApi.getBuildAssemblyListImplementation, { readOnly: true }),
  defineMcpTool("Build allocations of a part", buildApi.getPartBuildAllocationsImplementation, { readOnly: true }),
  defineMcpTool("Production builds of a part", buildApi.getPartProductionBuildsImplementation, { readOnly: true }),
  defineMcpTool("List designs", designApi.listDesignsImplementation, { readOnly: true }),
  defineMcpTool("Get a design", designApi.getDesignImplementation, { readOnly: true }),
  defineMcpTool("Create a design", designApi.createDesignImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Create a design's variant", designApi.createDesignVariantImplementation, { readOnly: false, destructive: false, idempotent: true }),
  defineMcpTool("Update a design", designApi.updateDesignImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Delete a design", designApi.deleteDesignImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Add a design revision", designApi.addDesignRevisionImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Update a design revision", designApi.updateDesignRevisionImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("List BOM line items", designApi.listBomLineItemsImplementation, { readOnly: true }),
  defineMcpTool("Add a BOM line item", designApi.createBomLineItemImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Replace a BOM line item", designApi.updateBomLineItemImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Delete a BOM line item", designApi.deleteBomLineItemImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Preview BOM line matches", designApi.previewBomLineItemMatchesImplementation, { readOnly: true }),
  defineMcpTool("Analyze a design's shortage", designApi.analyzeShortageImplementation, { readOnly: true }, { view: "design-shortage" }),
  defineMcpTool("Add a shortage to a shopping list", designApi.addShortageToShoppingListImplementation, { readOnly: false, destructive: false }),
  // Locations and inventory (#280)
  defineMcpTool("List storage locations", listLocationsImplementation, { readOnly: true }),
  defineMcpTool("Get a storage location", getLocationImplementation, { readOnly: true }),
  defineMcpTool("Create a storage location", createLocationImplementation, {
    readOnly: false,
    destructive: false
  }),
  defineMcpTool("Update or archive a storage location", updateLocationImplementation, {
    readOnly: false,
    destructive: true,
    idempotent: true
  }),
  defineMcpTool("Delete a storage location", deleteLocationImplementation, {
    readOnly: false,
    destructive: true
  }),
  defineMcpTool("Generate a location hierarchy", generateLocationsImplementation, {
    readOnly: false,
    destructive: false,
    idempotent: true
  }),
  // Workshop equipment (#893)
  defineMcpTool("List equipment", equipmentApi.listEquipmentImplementation, { readOnly: true }),
  defineMcpTool("Get an equipment record with its history", equipmentApi.getEquipmentImplementation, { readOnly: true }),
  defineMcpTool("Record equipment", equipmentApi.createEquipmentImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Update an equipment record", equipmentApi.updateEquipmentImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Change the state of equipment", equipmentApi.changeEquipmentStateImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Delete an equipment record", equipmentApi.deleteEquipmentImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("List files of equipment", equipmentApi.listEquipmentFilesImplementation, { readOnly: true }),
  defineMcpTool("Add a file to equipment", equipmentApi.addEquipmentFileImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Read a file of equipment", equipmentApi.getEquipmentFileImplementation, { readOnly: true }, { content: equipmentApi.equipmentFileContent }),
  defineMcpTool("Update a file of equipment", equipmentApi.updateEquipmentFileImplementation, { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Delete a file of equipment", equipmentApi.deleteEquipmentFileImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Stock stored at a location", getLocationStockImplementation, { readOnly: true }),
  defineMcpTool("Stock-take of a location", postStockTakeImplementation, {
    readOnly: false,
    destructive: false
  }),
  defineMcpTool("Stock value report", getStockValueReportImplementation, { readOnly: true }),
  defineMcpTool("Stock integrity report", getStockIntegrityReportImplementation, { readOnly: true }),
  defineMcpTool("Record a stock movement", createInventoryEntryImplementation, {
    readOnly: false,
    destructive: false
  }),
  defineMcpTool("A part's stock movement history", listInventoryEntriesImplementation, {
    readOnly: true
  }),
  defineMcpTool("A part's stock per location", getPartStockBalancesImplementation, {
    readOnly: true
  }),
  // Purchase orders (#282). One that changes an order answers its summary (#793).
  defineMcpTool("List purchase orders", purchaseOrderApi.listPurchaseOrdersImplementation, { readOnly: true }),
  defineMcpTool("Get a purchase order", purchaseOrderApi.getPurchaseOrderImplementation, { readOnly: true }, { view: "purchase-order-receive" }),
  defineMcpTool("Create a purchase order", purchaseOrderApi.createPurchaseOrderImplementation, { readOnly: false, destructive: false }),
  defineMcpTool("Update a purchase order", answerOrderSummary(purchaseOrderApi.updatePurchaseOrderImplementation), { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Delete a purchase order", purchaseOrderApi.deletePurchaseOrderImplementation, { readOnly: false, destructive: true }),
  defineMcpTool("Add an item to a purchase order", answerOrderSummary(purchaseOrderApi.addPurchaseOrderItemImplementation), { readOnly: false, destructive: false }),
  defineMcpTool("Add lines to a purchase order", answerOrderSummary(purchaseOrderApi.addPurchaseOrderItemsImplementation), { readOnly: false, destructive: false }),
  defineMcpTool("Update a purchase order item", answerOrderSummary(purchaseOrderApi.updatePurchaseOrderItemImplementation), { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Remove a purchase order item", answerOrderSummary(purchaseOrderApi.removePurchaseOrderItemImplementation), { readOnly: false, destructive: true }),
  defineMcpTool("Add an additional cost to a purchase order", answerOrderSummary(purchaseOrderApi.addAdditionalCostImplementation), { readOnly: false, destructive: false }),
  defineMcpTool("Update an additional cost of a purchase order", answerOrderSummary(purchaseOrderApi.updateAdditionalCostImplementation), { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Delete an additional cost of a purchase order", answerOrderSummary(purchaseOrderApi.deleteAdditionalCostImplementation), { readOnly: false, destructive: true }),
  defineMcpTool("Mark a purchase order ordered", answerOrderSummary(purchaseOrderApi.markPurchaseOrderOrderedImplementation), { readOnly: false, destructive: false }),
  defineMcpTool("Receive purchase order items", answerOrderSummary(purchaseOrderApi.receivePurchaseOrderItemsImplementation), { readOnly: false, destructive: false }),
  defineMcpTool("Return purchase order items", answerOrderSummary(purchaseOrderApi.returnPurchaseOrderItemImplementation), { readOnly: false, destructive: false }),
  defineMcpTool("Undo a purchase order receipt", answerOrderSummary(purchaseOrderApi.undoPurchaseOrderReceiptImplementation), { readOnly: false, destructive: true }),
  defineMcpTool("Change a receipt's date", answerOrderSummary(purchaseOrderApi.changePurchaseOrderReceiptDateImplementation), { readOnly: false, destructive: true, idempotent: true }),
  defineMcpTool("Undo a purchase order return", answerOrderSummary(purchaseOrderApi.undoPurchaseOrderReturnImplementation), { readOnly: false, destructive: true }),
  defineMcpTool("Add a received item to equipment", answerOrderSummary(purchaseOrderApi.addReceivedItemToEquipmentImplementation), { readOnly: false, destructive: false }),
  defineMcpTool("Undo adding to equipment", answerOrderSummary(purchaseOrderApi.undoAddReceivedItemToEquipmentImplementation), { readOnly: false, destructive: true }),
  defineMcpTool("Revert a purchase order to draft", answerOrderSummary(purchaseOrderApi.revertPurchaseOrderToDraftImplementation), { readOnly: false, destructive: true }),
  defineMcpTool("Close a purchase order", answerOrderSummary(purchaseOrderApi.closePurchaseOrderImplementation), { readOnly: false, destructive: true }),
  defineMcpTool("Cancel a purchase order", answerOrderSummary(purchaseOrderApi.cancelPurchaseOrderImplementation), { readOnly: false, destructive: true }),
  defineMcpTool("List draft purchase orders", purchaseOrderApi.listDraftPurchaseOrdersImplementation, { readOnly: true }),
  defineMcpTool("Purchase history of a part", purchaseOrderApi.getPartPurchaseHistoryImplementation, { readOnly: true }),
  defineMcpTool("Search suppliers", purchaseOrderApi.searchSuppliersImplementation, { readOnly: true }),
  defineMcpTool("Look up a part at the supplier", purchaseOrderApi.lookupSupplierItemImplementation, { readOnly: true }),
  defineMcpTool("Get an exchange rate", purchaseOrderApi.getExchangeRateImplementation, { readOnly: true }),
  defineMcpTool("Save a manual exchange rate", purchaseOrderApi.saveExchangeRateImplementation, { readOnly: false, destructive: true, idempotent: true })
];

/**
 * The instance administrator's tools (#324). The MCP server offers them only when the token's user
 * is an instance administrator (`handleMcpRequest`), and each implementation checks that again.
 */
export const adminMcpTools: readonly McpTool[] = [
  defineMcpTool("List accounts (admin)", adminApi.adminListUsersImplementation, { readOnly: true }),
  defineMcpTool("Get an account (admin)", adminApi.adminGetUserImplementation, { readOnly: true }),
  defineMcpTool("Delete an account (admin)", adminApi.adminDeleteUserImplementation, {
    readOnly: false,
    destructive: true
  }),
  defineMcpTool("Restore an account (admin)", adminApi.adminRestoreUserImplementation, {
    readOnly: false,
    destructive: false
  }),
  defineMcpTool("Delete an account's data (admin)", adminApi.adminDeleteUserDataImplementation, {
    readOnly: false,
    destructive: true
  }),
  defineMcpTool("Storage used (admin)", adminApi.adminGetStorageUsageImplementation, { readOnly: true }),
  defineMcpTool("Registration setting (admin)", adminApi.adminGetRegistrationImplementation, {
    readOnly: true
  }),
  defineMcpTool("Open or close registration (admin)", adminApi.adminSetRegistrationOpenImplementation, {
    readOnly: false,
    destructive: false,
    idempotent: true
  }),
  defineMcpTool("List sign-up invitations (admin)", adminApi.adminListInvitationsImplementation, {
    readOnly: true
  }),
  defineMcpTool("Create a sign-up invitation (admin)", adminApi.adminCreateInvitationImplementation, {
    readOnly: false,
    destructive: false
  }),
  defineMcpTool("Revoke a sign-up invitation (admin)", adminApi.adminRevokeInvitationImplementation, {
    readOnly: false,
    destructive: true,
    idempotent: true
  }),
  defineMcpTool("List workspaces (admin)", adminApi.adminListWorkspacesImplementation, { readOnly: true }),
  defineMcpTool("Get a workspace (admin)", adminApi.adminGetWorkspaceImplementation, { readOnly: true }),
  defineMcpTool("Archive a workspace (admin)", adminApi.adminArchiveWorkspaceImplementation, {
    readOnly: false,
    destructive: true
  }),
  defineMcpTool("Restore a workspace (admin)", adminApi.adminRestoreWorkspaceImplementation, {
    readOnly: false,
    destructive: false
  }),
  defineMcpTool("Delete a workspace permanently (admin)", adminApi.adminDeleteWorkspaceImplementation, {
    readOnly: false,
    destructive: true
  }),
  defineMcpTool("Attach an account to a workspace (admin)", adminApi.adminAttachUserImplementation, {
    readOnly: false,
    destructive: false
  }),
  defineMcpTool("Set a member's roles (admin)", adminApi.adminSetMemberRolesImplementation, {
    readOnly: false,
    destructive: true,
    idempotent: true
  }),
  defineMcpTool("Detach an account from a workspace (admin)", adminApi.adminDetachUserImplementation, {
    readOnly: false,
    destructive: true
  }),
  // The feedback tools mark what a reporter wrote as untrusted data (#537, `REPORTER_TEXT_NOTICE`).
  defineMcpTool("List feedback (admin)", feedbackApi.adminListFeedbackImplementation, { readOnly: true }, { notice: feedbackApi.REPORTER_TEXT_NOTICE }),
  defineMcpTool("Get feedback (admin)", feedbackApi.adminGetFeedbackImplementation, { readOnly: true }, { notice: feedbackApi.REPORTER_TEXT_NOTICE }),
  defineMcpTool("Get a feedback file (admin)", feedbackApi.adminGetFeedbackAttachmentImplementation, { readOnly: true }, { content: feedbackApi.feedbackAttachmentContent, notice: feedbackApi.REPORTER_FILE_NOTICE }),
  defineMcpTool("Triage feedback (admin)", feedbackApi.adminUpdateFeedbackImplementation, {
    readOnly: false,
    destructive: false,
    idempotent: true
  }, { notice: feedbackApi.REPORTER_TEXT_NOTICE }),
  defineMcpTool("Comment on feedback (admin)", feedbackApi.adminCommentFeedbackImplementation, {
    readOnly: false,
    destructive: false
  }, { notice: feedbackApi.REPORTER_TEXT_NOTICE })
];

/** The tools a feedback triage token is offered (#537): the feedback administration tools. */
const FEEDBACK_TRIAGE_TOOLS: ReadonlySet<string> = new Set([
  "admin_list_feedback",
  "admin_get_feedback",
  "admin_get_feedback_attachment",
  "admin_update_feedback",
  "admin_comment_feedback"
]);

export function isFeedbackTriageTool(tool: McpTool): boolean {
  return FEEDBACK_TRIAGE_TOOLS.has(tool.implementation.operation.name);
}

/**
 * Every feedback tool (#546): the member's (sending and following their own reports) and the
 * administrator's. None is offered while in-app feedback is off (`feedbackSetting.ts`).
 */
const FEEDBACK_TOOLS: ReadonlySet<string> = new Set([
  "send_feedback",
  "list_my_feedback",
  "get_my_feedback",
  "comment_on_my_feedback",
  "reopen_my_feedback",
  ...FEEDBACK_TRIAGE_TOOLS
]);

export function isFeedbackTool(tool: McpTool): boolean {
  return FEEDBACK_TOOLS.has(tool.implementation.operation.name);
}

/**
 * The tools over the files of a record (#911). Left out of the list where the installation keeps no files; called
 * all the same, each answers `files-not-offered`.
 */
const FILE_TOOLS: ReadonlySet<string> = new Set([
  "list_equipment_files",
  "add_equipment_file",
  "get_equipment_file",
  "update_equipment_file",
  "delete_equipment_file"
]);

export function isFileTool(tool: McpTool): boolean {
  return FILE_TOOLS.has(tool.implementation.operation.name);
}

/**
 * The member's tools over the app's own credentials (#352): API tokens and connected apps. Not
 * offered in external identity mode, where the app holds neither and the person manages them at the
 * provider (ADR 0045 § 8).
 */
const LOCAL_CREDENTIAL_TOOLS: ReadonlySet<string> = new Set([
  "list_api_tokens",
  "revoke_api_token",
  "list_connected_apps",
  "disconnect_connected_app"
]);

export function isLocalCredentialTool(tool: McpTool): boolean {
  return LOCAL_CREDENTIAL_TOOLS.has(tool.implementation.operation.name);
}
