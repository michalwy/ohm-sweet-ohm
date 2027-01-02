import type { WorkspaceIds } from "./fixture";

/**
 * The isolation probes of every operation (#551): every MCP tool and, through the same operation,
 * every REST endpoint. `workspace-isolation.serial.ts` fails when a tool has no entry here.
 *
 * A probe builds the input of one call from identifiers it asks for with `id(...)`. The suite runs
 * each probe as the first person (who belongs to workspace A only):
 *
 * - **with every identifier taken from workspace B**, and, when the probe names more than one,
 *   **once more per identifier with only that one from B** and the rest from A — the way to attach
 *   another workspace's record to one's own (B's part on A's order, A's category under B's parent);
 * - a probe that names no identifier runs once in A: what it lists or creates must hold nothing of B.
 *
 * Every answer — result or error — must contain no identifier of B (any row id, the slug, the owner,
 * the fixture's marker); a refusal must be a "not found" or "permission denied" kind (or a code the
 * probe lists, with the reason), never an invalid input, which would mean the probe did not reach the
 * lookup it is meant to test. Workspace B's rows must be unchanged after the whole sweep, and none
 * of workspace A's rows may hold an identifier of B.
 */

export type ProbeContext = {
  /** An identifier of the workspace the variant takes it from. */
  id: (key: keyof WorkspaceIds) => string;
  /** A value no other call uses: names, labels, catalog numbers. */
  fresh: (label: string) => string;
};

export type ProbeSpec = {
  input: (context: ProbeContext) => Record<string, unknown>;
  /** Refusal codes besides "…-not-found" and "permission-denied" this probe may get, with why. */
  refusals?: Record<string, string>;
};

export type OperationIsolation = {
  probes: ProbeSpec[];
  /**
   * What crosses workspaces by design, stated for an operation that acts for the user or the
   * instance rather than in one workspace; the probes test exactly that.
   */
  byDesign?: string;
};

const probe = (input: ProbeSpec["input"], refusals?: ProbeSpec["refusals"]): OperationIsolation => ({
  probes: [{ input, ...(refusals ? { refusals } : {}) }]
});

const probes = (...specs: ProbeSpec[]): OperationIsolation => ({ probes: specs });

const byDesign = (text: string, isolation: OperationIsolation): OperationIsolation => ({
  ...isolation,
  byDesign: text
});

/** An instance administrator's operation: the first person is no administrator, so it is refused. */
const ADMIN =
  "An instance administrator's tool: it reaches every workspace's lifecycle, members and feedback by design (#324, #437), and nothing for anyone else; a workspace member is refused.";

const SUPPLIER_OFFLINE =
  "the first workspace has no supplier credentials, so the call stops before it reads any identifier; the suite never reaches a live supplier";

/**
 * How a domain function refuses a record of another workspace that the input refers to (a parent,
 * a unit, a category, a default location): as an invalid reference, the same answer as for an id
 * that does not exist. Accepted for every probe, like "…-not-found".
 */
export const REFERENCE_REFUSALS: ReadonlySet<string> = new Set([
  "invalid-category",
  "invalid-default-location",
  "invalid-parent-category",
  "invalid-parent-location",
  "invalid-replacement-part",
  "invalid-unit"
]);

const REFUSED_ADMIN = { "permission-denied": "not an instance administrator" };

export const operationIsolation: Record<string, OperationIsolation> = {
  // --- The caller, the user's workspaces and settings -----------------------------------------
  whoami: byDesign(
    "Describes the caller: their user and the workspaces their credentials reach, none other.",
    probe(() => ({}))
  ),
  get_workspace: probe(() => ({})),
  update_workspace_settings: probe(({ id }) => ({ defaultLocationId: id("locationId") })),
  load_starter_dictionaries: probe(() => ({})),
  list_workspaces: byDesign(
    "Lists the workspaces the person is a member of, archived ones included on request; never another's.",
    probe(() => ({ includeArchived: true }))
  ),
  create_workspace: byDesign(
    "Creates a workspace owned by the person; it touches no other workspace.",
    probe(({ fresh }) => ({ name: fresh("Workspace"), primaryCurrency: "EUR" }))
  ),
  archive_workspace: byDesign(
    "Acts on a workspace named by id, only one the person administers.",
    probe(({ id }) => ({ id: id("workspaceId") }))
  ),
  restore_workspace: byDesign(
    "Acts on a workspace named by id, only one the person administers.",
    probe(({ id }) => ({ id: id("workspaceId") }))
  ),
  get_display_preferences: byDesign(
    "The person's own preferences.",
    probe(() => ({}))
  ),
  update_display_preferences: byDesign(
    "The person's own preferences.",
    probe(() => ({ dateFormat: "YMD" }))
  ),

  // --- Members and invitations (#58) ------------------------------------------------------------
  list_workspace_members: probe(() => ({})),
  invite_workspace_member: probe(({ fresh }) => ({
    email: `${fresh("invitee").replaceAll(" ", ".")}@example.test`,
    roles: ["reader"]
  })),
  cancel_workspace_invitation: probe(({ id }) => ({ invitationId: id("invitationId") })),
  set_workspace_member_roles: probe(({ id }) => ({ userId: id("userId"), roles: ["reader"] })),
  remove_workspace_member: probe(({ id }) => ({ userId: id("userId") })),
  send_feedback: byDesign(
    "Feedback is instance-wide (#325): it is sent as the person, from their workspace, and read by the instance administrator only.",
    probe(({ fresh }) => ({ kind: "idea", message: fresh("Isolation probe feedback") }))
  ),
  list_my_feedback: byDesign(
    "The person's own reports only (#514).",
    probe(() => ({}))
  ),
  get_my_feedback: byDesign(
    "The person's own reports only (#514).",
    probe(({ id }) => ({ feedbackId: id("feedbackId") }))
  ),
  comment_on_my_feedback: byDesign(
    "The person's own reports only (#514).",
    probe(({ id, fresh }) => ({ feedbackId: id("feedbackId"), body: fresh("comment") }))
  ),
  reopen_my_feedback: byDesign(
    "The person's own reports only (#514).",
    probe(({ id, fresh }) => ({ feedbackId: id("feedbackId"), body: fresh("reopen") }), {
      "feedback-not-reopenable": "checked against the report's state before the reporter is"
    })
  ),
  list_api_tokens: byDesign(
    "The person's own tokens.",
    probe(() => ({}))
  ),
  revoke_api_token: byDesign(
    "The person's own tokens.",
    probe(({ id }) => ({ tokenId: id("tokenId") }))
  ),
  list_connected_apps: byDesign(
    "The person's own connected apps.",
    probe(() => ({}))
  ),
  disconnect_connected_app: byDesign(
    "The person's own connected apps.",
    probe(({ id }) => ({ connectedAppId: id("connectedAppId") }))
  ),
  get_supplier_integrations: probe(() => ({})),

  // --- Organizations ---------------------------------------------------------------------------
  list_organizations: probe(() => ({})),
  get_organization: probe(({ id }) => ({ id: id("manufacturerId") })),
  create_organization: probe(({ fresh }) => ({ name: fresh("Organization"), roles: ["manufacturer"] })),
  update_organization: probe(({ id, fresh }) => ({ id: id("manufacturerId"), name: fresh("Organization") })),
  delete_organization: probe(({ id }) => ({ id: id("manufacturerId") })),

  // --- Part categories and attributes ----------------------------------------------------------
  get_part_category_tree: probe(() => ({})),
  create_part_category: probe(({ id, fresh }) => ({
    name: fresh("Category"),
    parentId: id("parentCategoryId"),
    isAssignable: true
  })),
  create_part_category_path: probe(({ id, fresh }) => ({
    path: fresh("Category path"),
    parentId: id("parentCategoryId")
  })),
  update_part_category: probe(({ id }) => ({
    categoryId: id("categoryId"),
    parentId: id("parentCategoryId")
  })),
  move_part_category: probe(({ id }) => ({
    categoryId: id("categoryId"),
    parentId: id("parentCategoryId")
  })),
  delete_part_category: probe(({ id }) => ({ categoryId: id("categoryId") })),
  list_attributes: probe(() => ({})),
  create_attribute: probe(({ fresh }) => ({ name: fresh("Attribute"), type: "TEXT" })),
  update_attribute: probe(({ id, fresh }) => ({ attributeId: id("attributeId"), name: fresh("Attribute") })),
  delete_attribute: probe(({ id }) => ({ attributeId: id("attributeId") })),
  create_attribute_choice_option: probe(({ id, fresh }) => ({
    attributeId: id("attributeId"),
    label: fresh("Option"),
    sortOrder: 5
  })),
  update_attribute_choice_option: probe(({ id, fresh }) => ({
    optionId: id("optionId"),
    label: fresh("Option")
  })),
  delete_attribute_choice_option: probe(({ id }) => ({ optionId: id("optionId") })),
  get_category_attributes: probe(({ id }) => ({ categoryId: id("categoryId") })),
  attach_category_attribute: probe(({ id }) => ({
    categoryId: id("categoryId"),
    attributeId: id("attributeId"),
    sortOrder: 50
  })),
  detach_category_attribute: probe(({ id }) => ({
    categoryId: id("categoryId"),
    attributeId: id("attributeId")
  })),
  set_category_value_attribute: probe(
    ({ id }) => ({ categoryId: id("categoryId"), attributeId: id("attributeId") }),
    { "primary-attribute-not-effective": "another workspace's attribute is never one of the category's" }
  ),
  save_category_attribute_configuration: probe(({ id }) => ({
    categoryId: id("categoryId"),
    valueAttributeId: null,
    attributes: [{ attributeId: id("attributeId"), sortOrder: 0 }]
  })),
  get_workspace_attributes: probe(() => ({})),
  save_workspace_attribute_configuration: probe(({ id }) => ({
    attributes: [{ attributeId: id("attributeId"), sortOrder: 0 }]
  })),

  // --- Units -----------------------------------------------------------------------------------
  list_units: probe(() => ({})),
  create_unit: probe(({ fresh }) => ({ name: fresh("Unit"), symbol: fresh("u"), allowsFraction: false })),
  update_unit: probe(({ id, fresh }) => ({ unitId: id("unitId"), name: fresh("Unit") })),
  delete_unit: probe(({ id }) => ({ unitId: id("unitId") })),

  // --- Parts -----------------------------------------------------------------------------------
  list_parts: probes(
    { input: () => ({}) },
    { input: ({ id }) => ({ categoryId: id("categoryId") }) },
    { input: ({ id }) => ({ locationId: id("locationId") }) }
  ),
  get_part: probe(({ id }) => ({ id: id("partId") })),
  create_part: probe(({ id, fresh }) => ({
    catalogNumber: fresh("CAT"),
    manufacturerName: fresh("Maker"),
    unitId: id("unitId"),
    primaryCategoryId: id("categoryId"),
    defaultLocationId: id("locationId"),
    replacedById: id("part2Id"),
    supplierMatching: {
      provider: "digikey",
      sourceCategoryKey: fresh("source category"),
      sourceManufacturerKey: fresh("source maker"),
      targetCategoryId: id("categoryId"),
      attributeMappings: [],
      valueMappings: [
        { sourceAttributeKey: fresh("source attribute"), sourceValue: fresh("Value"), targetOptionId: id("optionId") }
      ]
    }
  })),
  create_part_from_supplier: probe(
    ({ id, fresh }) => ({
      catalogNumber: fresh("CAT"),
      unitId: id("unitId"),
      primaryCategoryId: id("categoryId"),
      defaultLocationId: id("locationId"),
      dryRun: true
    }),
    { "missing-credentials": SUPPLIER_OFFLINE }
  ),
  create_parts: probe(({ id, fresh }) => ({
    items: [
      {
        catalogNumber: fresh("CAT"),
        manufacturerName: fresh("Maker"),
        unitId: id("unitId"),
        primaryCategoryId: id("categoryId"),
        defaultLocationId: id("locationId")
      }
    ]
  })),
  update_part: probe(({ id }) => ({
    id: id("partId"),
    unitId: id("unitId"),
    primaryCategoryId: id("categoryId"),
    defaultLocationId: id("locationId"),
    replacedById: id("part2Id")
  })),
  delete_part: probe(({ id }) => ({ id: id("part2Id") })),
  delete_parts: probe(({ id }) => ({ ids: [id("part2Id")] })),
  list_low_stock_parts: probe(() => ({})),
  get_part_prices: probe(({ id }) => ({ id: id("partId") })),
  refresh_part_prices: probe(({ id }) => ({ id: id("partId") })),
  set_part_price: probe(({ id }) => ({
    id: id("partId"),
    supplierId: id("supplierId"),
    currency: "EUR",
    breaks: [{ minQuantity: "1", unitPrice: "0.5" }]
  })),
  search_supplier_parts: probe(() => ({ query: "isolation" }), {
    "supplier-not-configured": SUPPLIER_OFFLINE
  }),
  get_supplier_part_attributes: probe(({ fresh }) => ({ catalogNumber: fresh("CAT") }), {
    "supplier-not-configured": SUPPLIER_OFFLINE
  }),
  get_supplier_matching_suggestions: probe(({ id }) => ({
    provider: "digikey",
    sourceCategory: "Isolation",
    sourceAttributes: [],
    targetCategoryId: id("categoryId")
  })),
  list_supplier_matchings: probe(() => ({})),
  save_supplier_matching: probe(({ id, fresh }) => ({
    provider: "digikey",
    sourceCategoryKey: fresh("Source category"),
    targetCategoryId: id("categoryId"),
    attributeMappings: [
      { sourceAttributeKey: fresh("Source attribute"), targetAttributeId: id("attributeId") }
    ],
    valueMappings: [
      { sourceAttributeKey: fresh("Source attribute"), sourceValue: fresh("Value"), targetOptionId: id("optionId") }
    ]
  })),
  delete_supplier_matchings: probe(({ id, fresh }) => ({
    kind: "category",
    provider: "digikey",
    sourceKey: fresh("Source category"),
    scopeCategoryId: id("categoryId")
  })),

  // --- Shopping lists --------------------------------------------------------------------------
  list_shopping_lists: probe(() => ({})),
  get_shopping_list: probe(({ id }) => ({ listId: id("listId") })),
  create_shopping_list: probe(({ fresh }) => ({ name: fresh("List") })),
  update_shopping_list: probe(({ id, fresh }) => ({ listId: id("listId"), name: fresh("List") })),
  delete_shopping_list: probe(({ id }) => ({ listId: id("listId") })),
  add_shopping_list_item: probe(({ id }) => ({ listId: id("listId"), partId: id("partId"), quantity: "1" })),
  add_shopping_list_items: probe(({ id }) => ({
    listId: id("listId"),
    items: [{ partId: id("partId"), quantity: "1" }]
  })),
  update_shopping_list_item: probe(({ id }) => ({
    listId: id("listId"),
    itemId: id("listItemId"),
    quantity: "2"
  })),
  remove_shopping_list_item: probe(({ id }) => ({ listId: id("listId"), itemId: id("listItemId") })),
  get_part_shopping_lists: probe(({ id }) => ({ id: id("partId") })),
  convert_shopping_list_to_purchase_order: probes(
    {
      input: ({ id }) => ({
        listId: id("listId"),
        itemIds: [id("listItemId")],
        supplierId: id("supplierId")
      })
    },
    {
      input: ({ id }) => ({
        listId: id("listId"),
        itemIds: [id("listItemId")],
        purchaseOrderId: id("draftOrderId")
      })
    }
  ),

  // --- Builds ----------------------------------------------------------------------------------
  list_builds: probes({ input: () => ({}) }, { input: ({ id }) => ({ designIdFilter: id("designId") }) }),
  get_build: probe(({ id }) => ({ buildId: id("buildId"), view: "full" })),
  get_build_create_options: probe(() => ({})),
  create_build: probe(({ id }) => ({
    designRevisionId: id("revisionId"),
    targetQuantity: 1,
    parameterValues: ["L=1"],
    outputLocationId: id("location2Id")
  })),
  delete_build: probe(({ id }) => ({ buildId: id("buildId") })),
  set_build_line_allocations: probe(({ id }) => ({
    buildId: id("buildId"),
    lineId: id("buildLineId"),
    entries: [{ partId: id("partId"), sourceLocationId: id("locationId"), quantity: 1 }]
  })),
  set_build_allocations: probe(({ id }) => ({
    buildId: id("buildId"),
    lines: [
      {
        buildLineItemId: id("buildLineId"),
        entries: [{ partId: id("partId"), sourceLocationId: id("locationId"), quantity: 1 }]
      }
    ]
  })),
  reassign_build_designator: probe(({ id }) => ({
    buildId: id("startedBuildId"),
    assignmentId: id("assignmentId"),
    partId: id("partId"),
    sourceLocationId: id("locationId")
  })),
  start_build: probe(({ id }) => ({ buildId: id("buildId") })),
  assemble_build_designator: probe(({ id }) => ({
    buildId: id("startedBuildId"),
    assignmentId: id("assignmentId")
  })),
  assemble_build_unit: probe(({ id }) => ({ buildId: id("startedBuildId"), unitIndex: 1 })),
  receive_build_units: probe(({ id }) => ({ buildId: id("startedBuildId") })),
  close_build: probe(({ id }) => ({ buildId: id("startedBuildId") })),
  cancel_build: probe(({ id }) => ({ buildId: id("startedBuildId") })),
  get_build_pick_list: probe(({ id }) => ({ buildId: id("startedBuildId") })),
  get_build_assembly_list: probe(({ id }) => ({ buildId: id("startedBuildId") })),
  get_part_build_allocations: probe(({ id }) => ({ id: id("partId") })),
  get_part_production_builds: probe(({ id }) => ({ id: id("partId") })),

  // --- Designs and BOMs ------------------------------------------------------------------------
  list_designs: probe(() => ({})),
  get_design: probe(({ id }) => ({ designId: id("designId") })),
  create_design: probe(({ fresh }) => ({
    name: fresh("Design"),
    parameters: [{ name: "Length", symbol: "L", defaultValue: "1", allowedValues: ["1", "2"] }]
  })),
  update_design: probe(({ id, fresh }) => ({
    designId: id("designId"),
    name: fresh("Design"),
    parameters: [{ id: id("parameterId"), name: fresh("Length"), symbol: "L", defaultValue: "2" }]
  })),
  create_design_variant: probe(({ id }) => ({ designId: id("designId"), parameterValues: ["L=3"] })),
  delete_design: probe(({ id }) => ({ designId: id("designId") })),
  add_design_revision: probe(({ id }) => ({ designId: id("designId") })),
  update_design_revision: probe(({ id, fresh }) => ({ revisionId: id("revisionId"), notes: fresh("notes") })),
  list_bom_line_items: probe(({ id }) => ({ revisionId: id("revisionId") })),
  create_bom_line_item: probes(
    { input: ({ id }) => ({ revisionId: id("revisionId"), designators: "C9", pinnedPartId: id("partId") }) },
    { input: ({ id }) => ({ revisionId: id("revisionId"), designators: "W9", quantityPerDesignator: "ceil(L / 2)" }) },
    {
      input: ({ id }) => ({
        revisionId: id("revisionId"),
        designators: "C8",
        categoryId: id("categoryId"),
        matchers: [{ attributeId: id("textAttributeId"), operator: "EQ", rawValue: "Isolation" }]
      })
    }
  ),
  update_bom_line_item: probes(
    {
      input: ({ id }) => ({ lineItemId: id("bomLineId"), designators: "R1, R2", pinnedPartId: id("partId") })
    },
    {
      input: ({ id }) => ({
        lineItemId: id("bomLineId"),
        designators: "R1, R2",
        categoryId: id("categoryId"),
        matchers: [{ attributeId: id("textAttributeId"), operator: "EQ", rawValue: "Isolation" }]
      })
    }
  ),
  delete_bom_line_item: probe(({ id }) => ({ lineItemId: id("bomLineId") })),
  preview_bom_line_item_matches: probes(
    { input: ({ id }) => ({ pinnedPartId: id("partId") }) },
    { input: ({ id }) => ({ pinnedPartId: id("partId"), quantityPerDesignator: "L", revisionId: id("revisionId") }) },
    {
      input: ({ id }) => ({
        categoryId: id("categoryId"),
        matchers: [{ attributeId: id("textAttributeId"), operator: "EQ", rawValue: "Isolation" }]
      })
    }
  ),
  analyze_shortage: probe(({ id }) => ({
    revisionId: id("revisionId"),
    targetQuantity: 1,
    parameterValues: ["L=2"],
    buildId: id("startedBuildId")
  })),
  add_shortage_to_shopping_list: probe(({ id }) => ({
    revisionId: id("revisionId"),
    targetQuantity: 5,
    parameterValues: ["L=2"],
    listId: id("listId"),
    overrides: [{ partId: id("partId"), substitutePartId: id("part2Id") }]
  })),

  // --- Locations and inventory -----------------------------------------------------------------
  list_locations: probe(() => ({})),
  get_location: probe(({ id }) => ({ id: id("locationId") })),
  create_location: probe(({ id, fresh }) => ({
    parentId: id("locationId"),
    name: fresh("Location"),
    isAssignable: true
  })),
  update_location: probe(({ id }) => ({ id: id("location2Id"), parentId: id("locationId") })),
  delete_location: probe(({ id }) => ({ id: id("location2Id") })),
  generate_locations: probe(({ id, fresh }) => ({
    parentId: id("locationId"),
    levels: [
      {
        prefix: fresh("G"),
        suffix: "",
        counter: "numeric",
        start: "1",
        count: 1,
        padding: "auto",
        isAssignable: true
      }
    ]
  })),
  list_equipment: probes(
    { input: () => ({ states: ["WORKING", "LENT"] }) },
    { input: ({ id }) => ({ locationId: id("locationId"), includeSublocations: true }) }
  ),
  get_equipment: probe(({ id }) => ({ id: id("equipmentId") })),
  create_equipment: probe(({ id, fresh }) => ({
    name: fresh("Scope"),
    locationId: id("locationId"),
    purchase: { supplierId: id("supplierId") }
  })),
  update_equipment: probe(({ id }) => ({
    id: id("equipmentId"),
    locationId: id("locationId"),
    purchase: { supplierId: id("supplierId") }
  })),
  change_equipment_state: probe(({ id, fresh }) => ({ id: id("equipmentId"), state: "LENT", lentTo: fresh("Friend") })),
  delete_equipment: probe(({ id }) => ({ id: id("equipmentId") })),
  list_equipment_files: probe(({ id }) => ({ id: id("equipmentId") })),
  add_equipment_file: probe(({ id, fresh }) => ({
    id: id("equipmentId"),
    name: `${fresh("File")}.txt`,
    contentBase64: "AAAA"
  })),
  get_equipment_file: probe(({ id }) => ({ id: id("equipmentId"), fileId: id("equipmentFileId") })),
  update_equipment_file: probe(({ id, fresh }) => ({
    id: id("equipmentId"),
    fileId: id("equipmentFileId"),
    name: fresh("File"),
    isMainPicture: true
  })),
  delete_equipment_file: probe(({ id }) => ({ id: id("equipmentId"), fileId: id("equipmentFileId") })),
  get_location_stock: probe(({ id }) => ({ id: id("locationId"), includeSublocations: true })),
  post_stock_take: probes(
    {
      input: ({ id }) => ({
        id: id("locationId"),
        counts: [{ partId: id("partId"), countedQuantity: "1" }],
        previewOnly: true
      })
    },
    {
      input: ({ id }) => ({
        id: id("locationId"),
        counts: [{ partId: id("partId"), countedQuantity: "1" }]
      })
    }
  ),
  get_stock_value_report: probe(() => ({ includeParts: true })),
  get_stock_integrity_report: probe(() => ({}), {
    "workspace-requires-admin": "the first person is no administrator of workspace A; the report reads only its own workspace"
  }),
  create_inventory_entry: probe(({ id }) => ({
    partId: id("partId"),
    entryType: "TRANSFER",
    quantity: "1",
    fromLocationId: id("locationId"),
    toLocationId: id("location2Id")
  })),
  list_inventory_entries: probe(({ id }) => ({ partId: id("partId") })),
  get_part_stock_balances: probe(({ id }) => ({ partId: id("partId") })),

  // --- Purchase orders and exchange rates ------------------------------------------------------
  list_purchase_orders: probes(
    { input: () => ({}) },
    { input: ({ id }) => ({ supplierId: id("supplierId") }) }
  ),
  get_purchase_order: probe(({ id }) => ({ orderId: id("draftOrderId") })),
  create_purchase_order: probe(({ id }) => ({ supplierId: id("supplierId") })),
  update_purchase_order: probes(
    { input: ({ id }) => ({ orderId: id("draftOrderId"), supplierId: id("supplierId") }) },
    { input: ({ id }) => ({ orderId: id("orderedOrderId"), parcels: [{ carrier: "DPD", trackingNumber: "1" }] }) }
  ),
  delete_purchase_order: probe(({ id }) => ({ orderId: id("draftOrderId") })),
  add_purchase_order_item: probes(
    { input: ({ id }) => ({ orderId: id("draftOrderId"), partId: id("partId"), quantity: "1" }) },
    { input: ({ id }) => ({ orderId: id("draftOrderId"), equipmentId: id("equipmentId"), quantity: "1" }) }
  ),
  add_purchase_order_items: probe(({ id }) => ({
    orderId: id("draftOrderId"),
    items: [
      { partId: id("partId"), quantity: "1" },
      { equipmentId: id("equipmentId"), quantity: "1" }
    ]
  })),
  update_purchase_order_item: probe(({ id }) => ({
    orderId: id("draftOrderId"),
    itemId: id("draftItemId"),
    quantity: "2"
  })),
  remove_purchase_order_item: probe(({ id }) => ({ orderId: id("draftOrderId"), itemId: id("draftItemId") })),
  add_purchase_order_cost: probe(({ id, fresh }) => ({
    orderId: id("draftOrderId"),
    label: fresh("Cost"),
    amount: "1"
  })),
  update_purchase_order_cost: probe(({ id }) => ({
    orderId: id("draftOrderId"),
    costId: id("draftCostId"),
    amount: "2"
  })),
  delete_purchase_order_cost: probe(({ id }) => ({ orderId: id("draftOrderId"), costId: id("draftCostId") })),
  mark_purchase_order_ordered: probe(({ id }) => ({ orderId: id("draftOrderId") })),
  receive_purchase_order_items: probes(
    {
      input: ({ id }) => ({
        orderId: id("orderedOrderId"),
        items: [{ itemId: id("orderedItemId"), quantity: "1", locationId: id("locationId") }]
      })
    },
    {
      input: ({ id }) => ({
        orderId: id("equipmentOrderId"),
        items: [
          { itemId: id("equipmentItemId"), quantity: "1", locationId: null, equipment: { equipmentId: id("equipmentId") } }
        ]
      })
    },
    {
      input: ({ id }) => ({
        orderId: id("equipmentOrderId"),
        items: [{ itemId: id("equipmentItemId"), quantity: "1", locationId: id("locationId") }]
      })
    }
  ),
  return_purchase_order_item: probes(
    {
      input: ({ id }) => ({
        orderId: id("receivedOrderId"),
        itemId: id("receivedItemId"),
        quantity: "1",
        locationId: id("receivedLocationId"),
        replacement: true
      })
    },
    {
      input: ({ id }) => ({
        orderId: id("equipmentOrderId"),
        itemId: id("equipmentItemId"),
        quantity: "1",
        equipmentId: id("orderEquipmentId")
      }),
      refusals: { "equipment-not-on-item": "a record that is none of the item's, wherever it is" }
    }
  ),
  change_purchase_order_receipt_date: probe(({ id }) => ({
    orderId: id("undoableOrderId"),
    receiptId: id("undoableReceiptId"),
    receivedAt: new Date().toISOString()
  })),
  undo_purchase_order_receipt: probe(({ id }) => ({ orderId: id("undoableOrderId"), receiptId: id("undoableReceiptId") })),
  undo_purchase_order_return: probe(({ id }) => ({ orderId: id("returnOrderId"), returnId: id("undoableReturnId") })),
  add_received_item_to_equipment: probes(
    { input: ({ id }) => ({ orderId: id("olderOrderId"), itemId: id("olderItemId"), locationId: id("locationId") }) },
    { input: ({ id }) => ({ orderId: id("olderOrderId"), itemId: id("olderItemId"), equipmentId: id("equipmentId") }) }
  ),
  undo_add_received_item_to_equipment: probe(({ id }) => ({ orderId: id("olderOrderId"), itemId: id("addedItemId") })),
  revert_purchase_order_to_draft: probe(({ id }) => ({ orderId: id("orderedOrderId") })),
  close_purchase_order: probe(({ id }) => ({ orderId: id("orderedOrderId") })),
  cancel_purchase_order: probe(({ id }) => ({ orderId: id("orderedOrderId") })),
  list_draft_purchase_orders: probe(() => ({})),
  get_part_purchase_history: probe(({ id }) => ({ id: id("partId") })),
  search_suppliers: probe(() => ({})),
  lookup_supplier_item: probe(({ id }) => ({ id: id("partId") })),
  get_exchange_rate: byDesign(
    "Published rates are instance-wide and shared by every workspace (as in the UI); a manual rate is the workspace's own (#410). The suite checks that the first person gets their own manual rate for the day both workspaces set one.",
    probe(() => ({ from: "USD", to: "EUR", date: "2026-06-01" }))
  ),
  save_exchange_rate: probe(() => ({ from: "USD", to: "EUR", date: "2026-04-01", rate: "0.95" })),

  // --- The instance administrator's tools ------------------------------------------------------
  admin_list_users: byDesign(
    ADMIN,
    probe(() => ({}), REFUSED_ADMIN)
  ),
  admin_get_user: byDesign(
    ADMIN,
    probe(({ id }) => ({ userId: id("userId") }), REFUSED_ADMIN)
  ),
  admin_delete_user: byDesign(
    ADMIN,
    probe(({ id }) => ({ userId: id("userId") }), REFUSED_ADMIN)
  ),
  admin_restore_user: byDesign(
    ADMIN,
    probe(({ id }) => ({ userId: id("userId") }), REFUSED_ADMIN)
  ),
  admin_delete_user_data: byDesign(
    ADMIN,
    probe(({ id }) => ({ userId: id("userId") }), REFUSED_ADMIN)
  ),
  admin_get_storage_usage: byDesign(
    ADMIN,
    probe(() => ({}), REFUSED_ADMIN)
  ),
  admin_get_registration: byDesign(
    ADMIN,
    probe(() => ({}), REFUSED_ADMIN)
  ),
  admin_set_registration_open: byDesign(
    ADMIN,
    probe(() => ({ open: true }), REFUSED_ADMIN)
  ),
  admin_list_invitations: byDesign(
    ADMIN,
    probe(() => ({}), REFUSED_ADMIN)
  ),
  admin_create_invitation: byDesign(
    ADMIN,
    probe(({ fresh }) => ({ note: fresh("note") }), REFUSED_ADMIN)
  ),
  admin_revoke_invitation: byDesign(
    ADMIN,
    probe(({ id }) => ({ invitationId: id("tokenId") }), REFUSED_ADMIN)
  ),
  admin_list_workspaces: byDesign(
    ADMIN,
    probe(() => ({}), REFUSED_ADMIN)
  ),
  admin_get_workspace: byDesign(
    ADMIN,
    probe(({ id }) => ({ workspaceId: id("workspaceId") }), REFUSED_ADMIN)
  ),
  admin_archive_workspace: byDesign(
    ADMIN,
    probe(({ id }) => ({ workspaceId: id("workspaceId") }), REFUSED_ADMIN)
  ),
  admin_restore_workspace: byDesign(
    ADMIN,
    probe(({ id }) => ({ workspaceId: id("workspaceId") }), REFUSED_ADMIN)
  ),
  admin_delete_workspace: byDesign(
    ADMIN,
    probe(({ id }) => ({ workspaceId: id("workspaceId"), confirmSlug: id("workspaceSlug") }), REFUSED_ADMIN)
  ),
  admin_attach_user: byDesign(
    ADMIN,
    probe(
      ({ id }) => ({ workspaceId: id("workspaceId"), userId: id("userId"), roleNames: ["owner"] }),
      REFUSED_ADMIN
    )
  ),
  admin_set_member_roles: byDesign(
    ADMIN,
    probe(
      ({ id }) => ({ workspaceId: id("workspaceId"), userId: id("userId"), roleNames: ["owner"] }),
      REFUSED_ADMIN
    )
  ),
  admin_detach_user: byDesign(
    ADMIN,
    probe(({ id }) => ({ workspaceId: id("workspaceId"), userId: id("userId") }), REFUSED_ADMIN)
  ),
  admin_list_feedback: byDesign(
    ADMIN,
    probe(() => ({}), REFUSED_ADMIN)
  ),
  admin_get_feedback: byDesign(
    ADMIN,
    probe(({ id }) => ({ feedbackId: id("feedbackId") }), REFUSED_ADMIN)
  ),
  admin_get_feedback_attachment: byDesign(
    ADMIN,
    probe(({ id }) => ({ feedbackId: id("feedbackId"), attachmentId: id("attachmentId") }), REFUSED_ADMIN)
  ),
  admin_update_feedback: byDesign(
    ADMIN,
    probe(({ id }) => ({ feedbackId: id("feedbackId"), status: "triaged" }), REFUSED_ADMIN)
  ),
  admin_comment_feedback: byDesign(
    ADMIN,
    probe(({ id, fresh }) => ({ feedbackId: id("feedbackId"), body: fresh("comment") }), REFUSED_ADMIN)
  )
};
