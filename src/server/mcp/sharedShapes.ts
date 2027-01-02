import { z } from "zod";

import { adminUserSchema, registrationStateSchema, workspaceRefSchema } from "@/server/admin/adminOperations";
import { adminWorkspaceSchema } from "@/server/admin/adminWorkspaceOperations";
import {
  assembledResultSchema,
  buildSchema,
  buildStateResultSchema,
  locationRefSchema
} from "@/server/builds/buildOperations";
import {
  bomLineItemSchema,
  designOutputPartSchema,
  designParametersSchema,
  designRevisionSchema,
  designSchema
} from "@/server/designs/designOperations";
import { equipmentSchema } from "@/server/equipment/equipmentOperations";
import {
  feedbackAttachmentSchema,
  feedbackCommentSchema,
  feedbackDetailSchema,
  feedbackReporterSchema,
  feedbackWorkspaceSchema,
  myFeedbackSchema
} from "@/server/feedback/feedbackOperations";
import { supplierSourceAttributeSchema } from "@/server/integrations/supplierOperations";
import { inventoryEntrySchema, stockValuePartsSchema } from "@/server/inventory/inventoryOperations";
import { locationSchema } from "@/server/inventory/locationOperations";
import { equipmentFileSchema } from "@/server/equipment/equipmentOperations";
import { invitationSchema, memberSchema } from "@/server/members/memberOperations";
import { organizationSchema } from "@/server/organizations/organizationOperations";
import {
  attributeSchema,
  choiceOptionSchema,
  effectiveAttributesOutput,
  effectiveDefaultValueObjectSchema
} from "@/server/parts/attributeOperations";
import { partCategorySchema } from "@/server/parts/categoryOperations";
import { partSchema } from "@/server/parts/partOperations";
import {
  partSupplierPriceEntriesSchema,
  partSupplierPricesSchema
} from "@/server/parts/supplierPriceOperations";
import { purchaseOrderSchema, purchaseOrderSummarySchema } from "@/server/purchase-orders/purchaseOrderOperations";
import {
  shoppingListItemSchema,
  shoppingListSchema
} from "@/server/shopping-lists/shoppingListOperations";
import { unitSchema } from "@/server/units/unitOperations";
import {
  actorWorkspaceSummarySchema,
  displayPreferencesSchema,
  permissionKeysSchema,
  userWorkspaceSchema,
  workspaceDetailsSchema
} from "@/server/workspaces/workspaceOperations";

/**
 * Shapes that several MCP tools return, described in full by one tool only (#347).
 *
 * Every tool that changes a shopping list returns the whole list, every tool that changes a build
 * the build, and so on. Written out in each tool's output schema, those shapes were most of
 * the `tools/list` answer. A tool's schema must stand alone: MCP lets a schema `$ref` only its own
 * `$defs`, and forbids a client to fetch a `$ref` that points elsewhere (revision 2026-07-28,
 * "`$ref` Resolution"). So a shape listed here is written in full in the output schema of the
 * tool that names it, `describedBy`, at the one place `at` says; any other place, in any tool's output
 * schema, has a schema of the same type whose description points there (#892). What a tool returns does not change: the service still
 * checks its result against the full zod schema (`executeOperation`), and REST's OpenAPI document
 * is untouched.
 *
 * A shape is recognised by its JSON Schema, wherever it sits (the whole result, a field, an array's
 * items, one branch of a nullable), ignoring the description, which each place writes for itself
 * and keeps. A shape that a tool changes (picks or extends) is a different schema and stays inline.
 *
 * Add a shape here when the size budget test (`tests/unit/mcpToolListBudget.test.ts`) reports it
 * repeated across tools. A reference keeps the shape's `type`, because MCP clients check a result
 * against the output schema (#773: a list referred to as an object made them refuse the answer);
 * `tests/unit/mcpToolOutputSchemas.test.ts` checks that for every tool.
 */
export type SharedShape = {
  /** What the shape is, as the reference's description names it: "A purchase order". */
  noun: string;
  /** The tool whose output schema describes it in full. */
  describedBy: string;
  /** Where in that tool's result it is, as a path, when not the whole result: "items[]". */
  at?: string;
  schema: z.ZodType;
};

export const sharedShapes: readonly SharedShape[] = [
  { noun: "A purchase order", describedBy: "get_purchase_order", schema: purchaseOrderSchema },
  // #793: what the tools that change an order answer (`orderSummaryAnswers.ts`).
  {
    noun: "The order's summary",
    describedBy: "list_purchase_orders",
    at: "items[]",
    schema: purchaseOrderSummarySchema
  },
  { noun: "A build", describedBy: "get_build", schema: buildSchema },
  { noun: "A part", describedBy: "get_part", schema: partSchema },
  { noun: "A part's price list", describedBy: "get_part_prices", schema: partSupplierPricesSchema },
  {
    noun: "The price entries",
    describedBy: "get_part_prices",
    at: "prices",
    schema: partSupplierPriceEntriesSchema
  },
  {
    noun: "An attribute",
    describedBy: "list_attributes",
    at: "items[]",
    schema: attributeSchema
  },
  // #509: a category's attributes is the whole result of every attribute configuration tool (seven
  // tools write it out), so it took the place of "An effective attribute", which no tool referred
  // to any more; a workspace's id, name and slug below is written out by three.
  {
    noun: "A category's attributes",
    describedBy: "get_category_attributes",
    schema: effectiveAttributesOutput
  },
  {
    noun: "A choice option",
    describedBy: "list_attributes",
    at: "items[].choiceOptions[]",
    schema: choiceOptionSchema
  },
  { noun: "A unit", describedBy: "list_units", at: "items[]", schema: unitSchema },
  {
    noun: "A workspace's id, name and slug",
    describedBy: "whoami",
    at: "workspace",
    schema: actorWorkspaceSummarySchema
  },
  // #510: more of them, to make room for create_part_from_supplier and create_parts.
  {
    noun: "A location's id, name and path",
    describedBy: "get_build_assembly_list",
    at: "units[].entries[].sourceLocation",
    schema: locationRefSchema
  },
  { noun: "A build's id and state", describedBy: "start_build", schema: buildStateResultSchema },
  {
    noun: "The display preferences",
    describedBy: "get_display_preferences",
    schema: displayPreferencesSchema
  },
  {
    noun: "A supplier attribute",
    describedBy: "search_supplier_parts",
    at: "items[].sourceAttributes[]",
    schema: supplierSourceAttributeSchema
  },
  { noun: "A shopping list", describedBy: "get_shopping_list", schema: shoppingListSchema },
  {
    noun: "A shopping list item",
    describedBy: "get_shopping_list",
    at: "items[]",
    schema: shoppingListItemSchema
  },
  { noun: "A design", describedBy: "get_design", schema: designSchema },
  {
    noun: "A design revision",
    describedBy: "get_design",
    at: "revisions[]",
    schema: designRevisionSchema
  },
  {
    noun: "A BOM line item",
    describedBy: "list_bom_line_items",
    at: "items[]",
    schema: bomLineItemSchema
  },
  {
    noun: "A workspace",
    describedBy: "list_workspaces",
    at: "items[]",
    schema: userWorkspaceSchema
  },
  { noun: "The workspace's settings", describedBy: "get_workspace", schema: workspaceDetailsSchema },
  { noun: "An organization", describedBy: "get_organization", schema: organizationSchema },
  { noun: "A storage location", describedBy: "get_location", schema: locationSchema },
  { noun: "An equipment record", describedBy: "list_equipment", at: "items[]", schema: equipmentSchema },
  {
    noun: "A part category",
    describedBy: "get_part_category_tree",
    at: "categories[]",
    schema: partCategorySchema
  },
  {
    noun: "A feedback report",
    describedBy: "admin_get_feedback",
    schema: feedbackDetailSchema
  },
  { noun: "Your feedback report", describedBy: "get_my_feedback", schema: myFeedbackSchema },
  { noun: "An account", describedBy: "admin_get_user", schema: adminUserSchema },
  { noun: "A workspace", describedBy: "admin_get_workspace", schema: adminWorkspaceSchema },
  {
    noun: "The registration state",
    describedBy: "admin_get_registration",
    schema: registrationStateSchema
  },
  {
    noun: "An inventory entry",
    describedBy: "list_inventory_entries",
    at: "items[]",
    schema: inventoryEntrySchema
  },
  // #58: smaller shapes two tools write out, to make room for the members tools; a member is returned by set_workspace_member_roles, an invitation by invite_workspace_member.
  { noun: "A member", describedBy: "list_workspace_members", at: "members[]", schema: memberSchema },
  {
    noun: "An invitation",
    describedBy: "list_workspace_members",
    at: "invitations[]",
    schema: invitationSchema
  },
  { noun: "The result", describedBy: "assemble_build_designator", schema: assembledResultSchema },
  { noun: "The output part", describedBy: "get_design", at: "outputPart", schema: designOutputPartSchema },
  {
    noun: "A comment",
    describedBy: "get_my_feedback",
    at: "comments[]",
    schema: feedbackCommentSchema
  },
  {
    noun: "An attachment",
    describedBy: "admin_get_feedback",
    at: "attachments[]",
    schema: feedbackAttachmentSchema
  },
  {
    noun: "The workspace",
    describedBy: "admin_get_feedback",
    at: "workspace",
    schema: feedbackWorkspaceSchema
  },
  { noun: "The reporter", describedBy: "admin_get_feedback", at: "reporter", schema: feedbackReporterSchema },
  {
    noun: "A deleted workspace",
    describedBy: "admin_delete_user_data",
    at: "deletedWorkspaces[]",
    schema: workspaceRefSchema
  },
  // #892: to make room for the tools of workshop equipment. The value parts and the default value are
  // written out twice by one tool only.
  { noun: "The permission keys", describedBy: "whoami", at: "permissions", schema: permissionKeysSchema },
  {
    noun: "A default value",
    describedBy: "get_category_attributes",
    at: "attributes[].defaultValue",
    schema: effectiveDefaultValueObjectSchema
  },
  {
    noun: "The parts of a stock value",
    describedBy: "get_stock_value_report",
    at: "categories[].parts",
    schema: stockValuePartsSchema
  },
  { noun: "A design's parameters", describedBy: "get_design", at: "parameters", schema: designParametersSchema },
  // #911: described where it is offered with and without a place to keep files.
  { noun: "A file of an equipment record", describedBy: "get_equipment", at: "files[]", schema: equipmentFileSchema }
];

type JsonObject = Record<string, unknown>;

/** Where a shared shape was replaced by a reference, as a JSON Pointer into the output schema. */
export type ShapeReference = { pointer: string; shape: SharedShape };

/** The text of a reference to a shared shape. */
export function referenceDescription(shape: SharedShape, ownDescription?: string) {
  // Kept short (#415, #691): it is written wherever a shape is referred to, ~100 times in tools/list.
  const reference = `Same as ${shape.describedBy}'s ${shape.at ?? "result"}.`;

  return ownDescription ? `${ownDescription} ${reference}` : reference;
}

/**
 * What identifies a shape: its JSON Schema without the keys each place writes for itself (its
 * description) or that only a whole document carries (`$schema`).
 */
export function shapeKey(schema: JsonObject) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { description, $schema, ...rest } = schema;
  return JSON.stringify(rest);
}

let shapesByKey: Map<string, SharedShape> | undefined;

/** The JSON Schema of each shared shape, as it appears in an output schema. */
function getShapesByKey() {
  shapesByKey ??= new Map(
    sharedShapes.map((shape) => [
      shapeKey(z.toJSONSchema(shape.schema, { target: "draft-2020-12", io: "output" }) as JsonObject),
      shape
    ])
  );

  return shapesByKey;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapePointer(segment: string) {
  return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

/** A JSON Pointer into an output schema as a path in the result, the way `at` is written. */
function resultPath(pointer: string) {
  const segments = pointer.split("/").slice(1);
  let path = "";

  for (let index = 0; index < segments.length; index += 1) {
    if (segments[index] === "properties") {
      index += 1;
      path += `${path && "."}${segments[index]}`;
    } else if (segments[index] === "items") {
      path += "[]";
    } else {
      // `anyOf/<n>`: a branch of a nullable, at the same place.
      index += 1;
    }
  }

  return path;
}

/**
 * A tool's output schema with every shared shape replaced by a reference to where it is described,
 * except at that place itself, and where each one was. The schema passed in is not changed.
 */
export function compactOutputSchema(
  toolName: string,
  outputSchema: JsonObject
): { schema: JsonObject; references: ShapeReference[] } {
  const shapes = getShapesByKey();
  const references: ShapeReference[] = [];

  function visit(node: unknown, pointer: string): unknown {
    if (Array.isArray(node)) {
      return node.map((item, index) => visit(item, `${pointer}/${index}`));
    }

    if (!isObject(node)) {
      return node;
    }

    const shape = shapes.get(shapeKey(node));

    if (shape && !(shape.describedBy === toolName && resultPath(pointer) === (shape.at ?? ""))) {
      references.push({ pointer, shape });

      return {
        type: node.type,
        description: referenceDescription(
          shape,
          typeof node.description === "string" ? node.description : undefined
        )
      };
    }

    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [key, visit(value, `${pointer}/${escapePointer(key)}`)])
    );
  }

  return { schema: visit(outputSchema, "") as JsonObject, references };
}
