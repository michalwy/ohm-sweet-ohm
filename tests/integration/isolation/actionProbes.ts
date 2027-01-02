import * as adminActions from "../../../src/server/admin/adminActions";
import * as apiTokenActions from "../../../src/server/api-tokens/apiTokenActions";
import * as buildActions from "../../../src/server/builds/buildActions";
import * as bomActions from "../../../src/server/designs/bomActions";
import * as designActions from "../../../src/server/designs/designActions";
import * as entityPreviewActions from "../../../src/server/entity-previews/entityPreviewActions";
import * as equipmentActions from "../../../src/server/equipment/equipmentActions";
import * as feedbackActions from "../../../src/server/feedback/feedbackActions";
import * as myFeedbackActions from "../../../src/server/feedback/myFeedbackActions";
import * as digikeyActions from "../../../src/server/integrations/digikeyActions";
import * as matching from "../../../src/server/integrations/matching";
import * as settingsActions from "../../../src/server/integrations/settingsActions";
import * as supplierActions from "../../../src/server/integrations/supplierActions";
import * as entryActions from "../../../src/server/inventory/entryActions";
import * as locationActions from "../../../src/server/inventory/locationActions";
import * as memberActions from "../../../src/server/members/memberActions";
import * as connectedAppActions from "../../../src/server/oauth/connectedAppActions";
import * as organizationActions from "../../../src/server/organizations/organizationActions";
import * as attributeActions from "../../../src/server/parts/attributeActions";
import * as categoryActions from "../../../src/server/parts/categoryActions";
import * as createPartActions from "../../../src/server/parts/createPart";
import * as listActions from "../../../src/server/parts/listActions";
import * as lowStockActions from "../../../src/server/parts/lowStockActions";
import * as supplierPriceActions from "../../../src/server/parts/supplierPriceActions";
import * as purchaseOrderActions from "../../../src/server/purchase-orders/purchaseOrderActions";
import * as shoppingListActions from "../../../src/server/shopping-lists/shoppingListActions";
import * as unitActions from "../../../src/server/units/unitActions";
import * as displayPreferences from "../../../src/server/user/displayPreferences";
import * as workspaceActions from "../../../src/server/workspaces/actions";
import * as inventoryDefaults from "../../../src/server/workspaces/inventoryDefaults";
import * as orderingDefaults from "../../../src/server/workspaces/orderingDefaults";
import { PAGE_BUILD } from "../../../src/lib/pageBuild";
import type { ProbeContext } from "./operationProbes";

/**
 * The isolation probes of every server action (#551): what the browser calls, with the person's
 * session. `workspace-isolation.serial.ts` fails when an exported function of a `"use server"` module
 * has no entry here. A server action resolves its own actor from the session and the workspace slug
 * and calls the domain functions itself, so it is probed on its own, not through its MCP tool.
 *
 * Each probe runs like an operation probe (`operationProbes.ts`), in the first person's workspace,
 * with identifiers from workspace B; and once more **naming workspace B by its slug**, with the
 * first workspace's identifiers, which must be refused.
 */

/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- any server action, each probed with its own arguments */
type ServerAction = (...args: any[]) => Promise<unknown>;

export type ActionProbe<TAction extends ServerAction = ServerAction> = {
  action: TAction;
  /** The action's arguments, built from identifiers asked for with `id(...)` and the workspace slug. */
  args: (context: ProbeContext, workspaceSlug: string) => Parameters<TAction>;
  /** "none" for an action that acts for the user and names no workspace by slug. */
  workspace?: "slug" | "none";
  /** Why the run in the first person's own workspace that names no identifier is skipped. */
  notInOwnWorkspace?: string;
  /**
   * For an action that is not refused when it names workspace B by slug: what it does instead. The
   * row comparison still checks that B is unchanged.
   */
  otherWorkspace?: string;
  /** Refusal codes besides "…-not-found" and "…permission-denied" this probe may get, with why. */
  refusals?: Record<string, string>;
};

export type ActionIsolation = { probes: ActionProbe[] } | { excluded: string };

type ProbeOptions = Omit<ActionProbe, "action" | "args">;

function probe<TAction extends ServerAction>(
  action: TAction,
  args: (context: ProbeContext, workspaceSlug: string) => [...Parameters<TAction>],
  options: ProbeOptions = {}
): ActionIsolation {
  return { probes: [{ action, args, ...options } as ActionProbe] };
}

function userProbe<TAction extends ServerAction>(
  action: TAction,
  args: (context: ProbeContext) => [...Parameters<TAction>],
  options: Omit<ProbeOptions, "workspace"> = {}
): ActionIsolation {
  return probe(action, (context) => args(context), { ...options, workspace: "none" });
}

function form(values: Record<string, string | null | undefined>) {
  const data = new FormData();

  for (const [key, value] of Object.entries(values)) {
    if (value !== null && value !== undefined) data.set(key, value);
  }

  return data;
}

/**
 * The form actions report a session with no actor in the workspace as "database-unavailable"
 * (they cannot tell it from a failed read): a refusal.
 */
const NO_ACTOR = { "database-unavailable": "the form actions' answer when the slug resolves to no actor" };

const ADMIN_REFUSAL = { "not-instance-admin": "the first person is no instance administrator" };

/** A probe reads nothing first, so it cannot say what the person saw. */
const NOTHING_SEEN = {} as never;
const NO_PARCEL_SEEN = { carrier: "OTHER", trackingNumber: null, trackingUrl: null } as never;
const NO_BOM_LINE_SEEN = { spec: { matchers: [] } } as never;
const savePurchaseOrder = purchaseOrderActions.savePurchaseOrderForWorkspace;
const saveShoppingList = shoppingListActions.saveShoppingListForWorkspace;

const SIGN_IN =
  "Signs a person in, up or out: acts on no workspace and names none (registration.test.ts and account-soft-delete.test.ts cover it).";

export const actionIsolation: Record<string, Record<string, ActionIsolation>> = {
  "src/server/admin/adminActions.ts": {
    setRegistrationOpenAction: userProbe(adminActions.setRegistrationOpenAction, () => [true], {
      refusals: ADMIN_REFUSAL
    }),
    deleteUserAction: userProbe(adminActions.deleteUserAction, ({ id }) => [id("userId")], {
      refusals: ADMIN_REFUSAL
    }),
    restoreUserAction: userProbe(adminActions.restoreUserAction, ({ id }) => [id("userId")], {
      refusals: ADMIN_REFUSAL
    }),
    deleteUserPermanentlyAction: userProbe(
      adminActions.deleteUserPermanentlyAction,
      ({ id }) => [id("userId"), id("userEmail")],
      { refusals: ADMIN_REFUSAL }
    ),
    deleteUserDataAction: userProbe(adminActions.deleteUserDataAction, ({ id }) => [id("userId")], {
      refusals: ADMIN_REFUSAL
    }),
    updateFeedbackAction: userProbe(
      adminActions.updateFeedbackAction,
      ({ id }) => [id("feedbackId"), { status: "triaged" as const, issueUrl: "" }],
      { refusals: ADMIN_REFUSAL }
    ),
    commentFeedbackAction: userProbe(
      adminActions.commentFeedbackAction,
      ({ id, fresh }) => [id("feedbackId"), { body: fresh("comment") }],
      { refusals: ADMIN_REFUSAL }
    ),
    archiveWorkspaceAction: userProbe(adminActions.archiveWorkspaceAction, ({ id }) => [id("workspaceId")], {
      refusals: ADMIN_REFUSAL
    }),
    restoreWorkspaceAction: userProbe(adminActions.restoreWorkspaceAction, ({ id }) => [id("workspaceId")], {
      refusals: ADMIN_REFUSAL
    }),
    deleteWorkspaceAction: userProbe(
      adminActions.deleteWorkspaceAction,
      ({ id }) => [id("workspaceId"), id("workspaceSlug")],
      { refusals: ADMIN_REFUSAL }
    ),
    attachUserAction: userProbe(
      adminActions.attachUserAction,
      ({ id }) => [{ workspaceId: id("workspaceId"), userId: id("userId"), roleNames: ["owner"] }],
      { refusals: ADMIN_REFUSAL }
    ),
    setMemberRolesAction: userProbe(
      adminActions.setMemberRolesAction,
      ({ id }) => [{ workspaceId: id("workspaceId"), userId: id("userId"), roleNames: ["owner"] }],
      { refusals: ADMIN_REFUSAL }
    ),
    detachUserAction: userProbe(
      adminActions.detachUserAction,
      ({ id }) => [{ workspaceId: id("workspaceId"), userId: id("userId") }],
      { refusals: ADMIN_REFUSAL }
    ),
    createSignUpInvitationAction: userProbe(
      adminActions.createSignUpInvitationAction,
      ({ fresh }) => [{ note: fresh("note"), pageBuild: PAGE_BUILD }],
      { refusals: ADMIN_REFUSAL }
    ),
    revokeInvitationAction: userProbe(adminActions.revokeInvitationAction, ({ id }) => [id("tokenId")], {
      refusals: ADMIN_REFUSAL
    })
  },
  "src/server/api-tokens/apiTokenActions.ts": {
    issueApiTokenAction: userProbe(apiTokenActions.issueApiTokenAction, ({ id, fresh }) => [
      {
        name: fresh("Token"),
        workspaceIds: [id("workspaceId")],
        access: "read-only" as const,
        pageBuild: PAGE_BUILD
      }
    ]),
    revokeApiTokenAction: userProbe(apiTokenActions.revokeApiTokenAction, ({ id }) => [id("tokenId")])
  },
  "src/server/auth/actions.ts": {
    signInWithPassword: { excluded: SIGN_IN },
    signUpWithPassword: { excluded: SIGN_IN },
    signOut: { excluded: SIGN_IN }
  },
  "src/server/builds/buildActions.ts": {
    getBuildsPageForWorkspace: {
      probes: [
        { action: buildActions.getBuildsPageForWorkspace, args: (_c, workspaceSlug) => [{ workspaceSlug }] },
        {
          action: buildActions.getBuildsPageForWorkspace,
          args: ({ id }, workspaceSlug) => [
            {
              workspaceSlug,
              pinnedId: id("buildId"),
              designIdFilter: id("designId")
            }
          ]
        }
      ]
    },
    searchDesignsForWorkspace: probe(buildActions.searchDesignsForWorkspace, (_c, workspaceSlug) => [
      { workspaceSlug, searchQuery: "Isolation" }
    ]),
    getPartBuildAllocationsForWorkspace: probe(
      buildActions.getPartBuildAllocationsForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, partId: id("partId") }]
    ),
    getPartProductionBuildsForWorkspace: probe(
      buildActions.getPartProductionBuildsForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, partId: id("partId") }]
    ),
    getDesignProductionBuildsForWorkspace: probe(
      buildActions.getDesignProductionBuildsForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, designId: id("designId") }]
    ),
    getBuildDetailAction: probe(buildActions.getBuildDetailAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, buildId: id("buildId") }
    ]),
    getBuildCreateOptionsAction: probe(buildActions.getBuildCreateOptionsAction, (_c, workspaceSlug) => [
      { workspaceSlug }
    ]),
    createBuildAction: probe(buildActions.createBuildAction, ({ id }, workspaceSlug) => [
      {
        workspaceSlug,
        designRevisionId: id("revisionId"),
        targetQuantity: 1,
        outputLocationId: id("location2Id")
      }
    ]),
    deleteBuildAction: probe(buildActions.deleteBuildAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, buildId: id("buildId") }
    ]),
    setBuildLineAllocationsAction: probe(
      buildActions.setBuildLineAllocationsAction,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          buildLineItemId: id("buildLineId"),
          entries: [{ partId: id("partId"), sourceLocationId: id("locationId"), quantity: 1 }]
        }
      ]
    ),
    setBuildAllocationsAction: probe(buildActions.setBuildAllocationsAction, ({ id }, workspaceSlug) => [
      {
        workspaceSlug,
        buildId: id("buildId"),
        lines: [
          {
            buildLineItemId: id("buildLineId"),
            entries: [{ partId: id("partId"), sourceLocationId: id("locationId"), quantity: 1 }]
          }
        ]
      }
    ]),
    reassignDesignatorAssignmentAction: probe(
      buildActions.reassignDesignatorAssignmentAction,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          assignmentId: id("assignmentId"),
          partId: id("partId"),
          sourceLocationId: id("locationId")
        }
      ]
    ),
    startBuildAction: probe(buildActions.startBuildAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, buildId: id("buildId") }
    ]),
    assembleDesignatorAction: probe(buildActions.assembleDesignatorAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, assignmentId: id("assignmentId") }
    ]),
    assembleBuildUnitAction: probe(buildActions.assembleBuildUnitAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, buildId: id("startedBuildId"), unitIndex: 2 }
    ]),
    receiveBuildUnitsAction: probe(buildActions.receiveBuildUnitsAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, buildId: id("startedBuildId") }
    ]),
    closeBuildAction: probe(buildActions.closeBuildAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, buildId: id("startedBuildId") }
    ]),
    cancelBuildAction: probe(buildActions.cancelBuildAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, buildId: id("startedBuildId") }
    ])
  },
  "src/server/designs/bomActions.ts": {
    getBomLineItemsAction: probe(bomActions.getBomLineItemsAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, revisionId: id("revisionId") }
    ]),
    getBomDialogDataAction: probe(bomActions.getBomDialogDataAction, (_c, workspaceSlug) => [
      { workspaceSlug }
    ]),
    getBomCategoryAttributesAction: probe(
      bomActions.getBomCategoryAttributesAction,
      ({ id }, workspaceSlug) => [{ workspaceSlug, categoryId: id("categoryId") }]
    ),
    previewLineItemMatchesAction: {
      probes: [
        {
          action: bomActions.previewLineItemMatchesAction,
          args: ({ id }, workspaceSlug) => [{ workspaceSlug, pinnedPartId: id("partId"), matchers: [] }]
        },
        {
          action: bomActions.previewLineItemMatchesAction,
          args: ({ id }, workspaceSlug) => [
            {
              workspaceSlug,
              categoryId: id("categoryId"),
              matchers: [{ attributeId: id("textAttributeId"), operator: "EQ", rawValue: "Isolation" }]
            }
          ]
        }
      ]
    },
    getLineMatchesAction: probe(bomActions.getLineMatchesAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, lineItemId: id("bomLineId"), limit: 10 }
    ]),
    analyzeShortageAction: probe(bomActions.analyzeShortageAction, ({ id }, workspaceSlug) => [
      {
        workspaceSlug,
        revisionId: id("revisionId"),
        targetQuantity: 1,
        buildId: id("startedBuildId")
      }
    ]),
    saveBomAction: {
      probes: (
        [
          // An empty `set` changes nothing that the person would have had to see first.
          ({ id }) => ({
            revision: { id: id("revisionId") },
            lines: {
              added: [
                {
                  designators: "C8",
                  quantityPerDesignator: "1",
                  spec: {
                    categoryId: id("categoryId"),
                    pinnedPartId: id("partId"),
                    matchers: [{ attributeId: id("textAttributeId"), operator: "EQ", rawValue: "Isolation" }]
                  }
                }
              ],
              changed: [{ id: id("bomLineId"), seen: NO_BOM_LINE_SEEN, set: {} }]
            }
          }),
          ({ id }) => ({
            revision: { id: id("revisionId") },
            lines: { removed: [{ id: id("bomLineId"), seen: NO_BOM_LINE_SEEN }] }
          })
        ] satisfies Array<(context: ProbeContext) => Omit<Parameters<typeof bomActions.saveBomAction>[0], "workspaceSlug">>
      ).map((input) => ({
        action: bomActions.saveBomAction,
        args: (context: ProbeContext, workspaceSlug: string) => [{ workspaceSlug, ...input(context) }]
      }))
    },
    createBomLineItemAction: probe(bomActions.createBomLineItemAction, ({ id }, workspaceSlug) => [
      {
        workspaceSlug,
        revisionId: id("revisionId"),
        lineItem: {
          designators: "C7",
          categoryId: id("categoryId"),
          pinnedPartId: id("partId"),
          matchers: []
        }
      }
    ]),
    updateBomLineItemAction: probe(bomActions.updateBomLineItemAction, ({ id }, workspaceSlug) => [
      {
        workspaceSlug,
        lineItemId: id("bomLineId"),
        lineItem: {
          designators: "R1, R2",
          categoryId: id("categoryId"),
          matchers: [{ attributeId: id("textAttributeId"), operator: "EQ" as const, rawValue: "Isolation" }]
        }
      }
    ]),
    deleteBomLineItemAction: probe(bomActions.deleteBomLineItemAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, lineItemId: id("bomLineId") }
    ])
  },
  "src/server/designs/designActions.ts": {
    getDesignsPageForWorkspace: probe(designActions.getDesignsPageForWorkspace, (_c, workspaceSlug) => [
      { workspaceSlug }
    ]),
    getDesignDetailAction: probe(designActions.getDesignDetailAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, designId: id("designId") }
    ]),
    getNextDesignCatalogNumberAction: probe(
      designActions.getNextDesignCatalogNumberAction,
      (_c, workspaceSlug) => [{ workspaceSlug }]
    ),
    getParameterAttributesAction: probe(designActions.getParameterAttributesAction, (_c, workspaceSlug) => [
      { workspaceSlug }
    ]),
    saveDesignAction: {
      probes: [
        {
          action: designActions.saveDesignAction,
          args: ({ id, fresh }, workspaceSlug) => [
            {
              workspaceSlug,
              design: { id: id("designId"), change: { seen: { name: "", description: null }, set: {} } },
              parameters: { added: [{ name: fresh("Length"), symbol: "L", defaultValue: "1" }] }
            }
          ]
        }
      ]
    },
    createDesignVariantAction: probe(designActions.createDesignVariantAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, designId: id("designId"), parameterValues: {} }
    ]),
    createDesignAction: probe(designActions.createDesignAction, ({ fresh }, workspaceSlug) => [
      { workspaceSlug, name: fresh("Design"), catalogNumber: fresh("DESIGN") }
    ]),
    updateDesignAction: probe(designActions.updateDesignAction, ({ id, fresh }, workspaceSlug) => [
      { workspaceSlug, designId: id("designId"), name: fresh("Design") }
    ]),
    deleteDesignAction: probe(designActions.deleteDesignAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, designId: id("designId") }
    ]),
    addRevisionToDesignAction: probe(designActions.addRevisionToDesignAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, designId: id("designId") }
    ]),
    updateDesignRevisionAction: probe(
      designActions.updateDesignRevisionAction,
      ({ id, fresh }, workspaceSlug) => [
        { workspaceSlug, revisionId: id("revisionId"), notes: fresh("notes") }
      ]
    )
  },
  "src/server/entity-previews/entityPreviewActions.ts": {
    getPartPreviewForWorkspace: probe(
      entityPreviewActions.getPartPreviewForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, partId: id("partId") }]
    ),
    getPurchaseOrderPreviewForWorkspace: probe(
      entityPreviewActions.getPurchaseOrderPreviewForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, orderId: id("draftOrderId") }]
    ),
    getShoppingListPreviewForWorkspace: probe(
      entityPreviewActions.getShoppingListPreviewForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, listId: id("listId") }]
    )
  },
  "src/server/feedback/feedbackActions.ts": {
    submitFeedbackAction: probe(
      feedbackActions.submitFeedbackAction,
      ({ fresh }, workspaceSlug) => [
        { kind: "idea", message: fresh("Isolation action feedback"), workspaceSlug }
      ],
      {
        notInOwnWorkspace:
          "the account may send 5 reports in 10 minutes and the other sweeps send 3; the run naming workspace B is the one that matters",
        otherWorkspace:
          "By design (#325) a report names a workspace only when the reporter is a member of it: naming B saves the report without a workspace, which the row comparison checks."
      }
    )
  },
  "src/server/feedback/myFeedbackActions.ts": {
    commentOnMyFeedbackAction: userProbe(myFeedbackActions.commentOnMyFeedbackAction, ({ id, fresh }) => [
      id("feedbackId"),
      fresh("comment")
    ]),
    reopenMyFeedbackAction: userProbe(myFeedbackActions.reopenMyFeedbackAction, ({ id, fresh }) => [
      id("feedbackId"),
      fresh("reopen")
    ])
  },
  "src/server/integrations/digikeyActions.ts": {
    updateDigiKeyIntegrationSettings: probe(
      digikeyActions.updateDigiKeyIntegrationSettings,
      (_c, workspaceSlug) => [form({ workspaceSlug, clientId: "isolation", clientSecret: "isolation" })],
      {
        notInOwnWorkspace:
          "it would give the first workspace supplier credentials, which the suite checks it has none of"
      }
    )
  },
  "src/server/integrations/matching.ts": {
    getSupplierMatchingSuggestionsForWorkspace: probe(
      matching.getSupplierMatchingSuggestionsForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          provider: "digikey" as const,
          sourceCategory: "Isolation",
          sourceAttributes: [],
          targetCategoryId: id("categoryId")
        }
      ]
    ),
    forgetSupplierMatchingForWorkspace: probe(
      matching.forgetSupplierMatchingForWorkspace,
      ({ id, fresh }, workspaceSlug) => [
        {
          workspaceSlug,
          provider: "digikey" as const,
          sourceCategoryKey: fresh("Source category"),
          scopeCategoryId: id("categoryId")
        }
      ]
    )
  },
  "src/server/integrations/settingsActions.ts": {
    updateDigiKeyIntegrationSettings: probe(
      settingsActions.updateDigiKeyIntegrationSettings,
      (_c, workspaceSlug) => [form({ workspaceSlug, clientId: "isolation", clientSecret: "isolation" })],
      {
        notInOwnWorkspace:
          "it would give the first workspace supplier credentials, which the suite checks it has none of"
      }
    ),
    updateTmeIntegrationSettings: probe(
      settingsActions.updateTmeIntegrationSettings,
      (_c, workspaceSlug) => [form({ workspaceSlug, clientId: "isolation", clientSecret: "isolation" })],
      {
        notInOwnWorkspace:
          "it would give the first workspace supplier credentials, which the suite checks it has none of"
      }
    ),
    updateActiveSupplierProviderSettings: probe(
      settingsActions.updateActiveSupplierProviderSettings,
      (_c, workspaceSlug) => [form({ workspaceSlug, provider: "digikey" })]
    )
  },
  "src/server/integrations/supplierActions.ts": {
    searchSupplierPartsForWorkspace: probe(
      supplierActions.searchSupplierPartsForWorkspace,
      (_c, workspaceSlug) => [{ workspaceSlug, query: "isolation" }]
    ),
    getSupplierPartAttributesForWorkspace: probe(
      supplierActions.getSupplierPartAttributesForWorkspace,
      ({ fresh }, workspaceSlug) => [{ workspaceSlug, catalogNumber: fresh("CAT") }]
    )
  },
  "src/server/inventory/entryActions.ts": {
    createInventoryEntryForWorkspace: probe(
      entryActions.createInventoryEntryForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          partId: id("partId"),
          entryType: "TRANSFER" as const,
          quantity: "1",
          fromLocationId: id("locationId"),
          toLocationId: id("location2Id")
        }
      ]
    ),
    getPartBalancesForWorkspace: probe(entryActions.getPartBalancesForWorkspace, ({ id }, workspaceSlug) => [
      { workspaceSlug, partId: id("partId") }
    ]),
    getPartInventoryHistoryForWorkspace: probe(
      entryActions.getPartInventoryHistoryForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, partId: id("partId") }]
    ),
    getLocationStockForWorkspace: probe(
      entryActions.getLocationStockForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, locationId: id("locationId"), includeSublocations: true }]
    ),
    previewStockTakeForWorkspace: probe(
      entryActions.previewStockTakeForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          locationId: id("locationId"),
          counts: [{ partId: id("partId"), countedQuantity: "1" }]
        }
      ]
    ),
    postStockTakeForWorkspace: probe(entryActions.postStockTakeForWorkspace, ({ id }, workspaceSlug) => [
      {
        workspaceSlug,
        locationId: id("locationId"),
        counts: [{ partId: id("partId"), countedQuantity: "1" }]
      }
    ])
  },
  "src/server/inventory/locationActions.ts": {
    getLocationsForWorkspace: probe(locationActions.getLocationsForWorkspace, (_c, workspaceSlug) => [
      { workspaceSlug }
    ]),
    createLocationForWorkspace: probe(
      locationActions.createLocationForWorkspace,
      ({ id, fresh }, workspaceSlug) => [
        {
          workspaceSlug,
          parentId: id("locationId"),
          name: fresh("Location"),
          isAssignable: true
        }
      ]
    ),
    updateLocationForWorkspace: probe(
      locationActions.updateLocationForWorkspace,
      ({ id, fresh }, workspaceSlug) => [
        {
          workspaceSlug,
          locationId: id("location2Id"),
          parentId: id("locationId"),
          name: fresh("Location"),
          isAssignable: true,
          isArchived: false
        }
      ]
    ),
    generateLocationsForWorkspace: probe(
      locationActions.generateLocationsForWorkspace,
      ({ id, fresh }, workspaceSlug) => [
        {
          workspaceSlug,
          parentId: id("locationId"),
          levels: [
            {
              prefix: fresh("G"),
              suffix: "",
              counter: "numeric" as const,
              start: "1",
              count: 1,
              padding: "auto" as const,
              isAssignable: true
            }
          ]
        }
      ]
    ),
    deleteLocationForWorkspace: probe(locationActions.deleteLocationForWorkspace, ({ id }, workspaceSlug) => [
      { workspaceSlug, locationId: id("location2Id") }
    ])
  },
  "src/server/oauth/connectedAppActions.ts": {
    disconnectConnectedAppAction: userProbe(connectedAppActions.disconnectConnectedAppAction, ({ id }) => [
      id("connectedAppId")
    ])
  },
  "src/server/equipment/equipmentActions.ts": {
    getEquipmentPageAction: probe(equipmentActions.getEquipmentPageAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, locationId: id("locationId"), includeSublocations: true, sortBy: "location" as const }
    ]),
    getEquipmentDetailAction: probe(equipmentActions.getEquipmentDetailAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, id: id("equipmentId") }
    ]),
    getEquipmentAtLocationAction: probe(equipmentActions.getEquipmentAtLocationAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, locationId: id("locationId"), includeSublocations: true }
    ]),
    countWarrantiesEndingSoonAction: probe(equipmentActions.countWarrantiesEndingSoonAction, (_c, workspaceSlug) => [
      { workspaceSlug, today: "2027-01-01" }
    ]),
    getEquipmentNamesAction: probe(equipmentActions.getEquipmentNamesAction, (_c, workspaceSlug) => [
      { workspaceSlug }
    ]),
    getEquipmentToAddToAction: probe(equipmentActions.getEquipmentToAddToAction, (_c, workspaceSlug) => [
      { workspaceSlug }
    ]),
    addEquipmentAction: probe(equipmentActions.addEquipmentAction, ({ id, fresh }, workspaceSlug) => [
      {
        workspaceSlug,
        name: fresh("Scope"),
        locationId: id("locationId"),
        purchase: { supplierId: id("supplierId") }
      }
    ]),
    saveEquipmentAction: probe(equipmentActions.saveEquipmentAction, ({ id }, workspaceSlug) => [
      {
        workspaceSlug,
        id: id("equipmentId"),
        locationId: id("locationId"),
        purchase: { supplierId: id("supplierId") }
      }
    ]),
    changeEquipmentStateAction: probe(equipmentActions.changeEquipmentStateAction, ({ id, fresh }, workspaceSlug) => [
      { workspaceSlug, id: id("equipmentId"), state: "LENT" as const, lentTo: fresh("Friend") }
    ]),
    deleteEquipmentAction: probe(equipmentActions.deleteEquipmentAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, id: id("equipmentId") }
    ]),
    getEquipmentFilesAction: probe(equipmentActions.getEquipmentFilesAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, id: id("equipmentId") }
    ]),
    saveEquipmentFileAction: probe(equipmentActions.saveEquipmentFileAction, ({ id, fresh }, workspaceSlug) => [
      { workspaceSlug, id: id("equipmentId"), fileId: id("equipmentFileId"), name: fresh("File"), isMainPicture: true as const }
    ]),
    deleteEquipmentFileAction: probe(equipmentActions.deleteEquipmentFileAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, id: id("equipmentId"), fileId: id("equipmentFileId") }
    ])
  },
  "src/server/organizations/organizationActions.ts": {
    getOrganizationsPageForWorkspace: probe(
      organizationActions.getOrganizationsPageForWorkspace,
      (_c, workspaceSlug) => [{ workspaceSlug }]
    ),
    createOrganizationAction: probe(
      organizationActions.createOrganizationAction,
      ({ fresh }, workspaceSlug) => [{ workspaceSlug, name: fresh("Organization"), roles: ["manufacturer"] }]
    ),
    findSupplierToAddForWorkspace: probe(
      organizationActions.findSupplierToAddForWorkspace,
      ({ fresh }, workspaceSlug) => [{ workspaceSlug, name: fresh("Supplier") }]
    ),
    addSupplierByNameForWorkspace: probe(
      organizationActions.addSupplierByNameForWorkspace,
      ({ fresh }, workspaceSlug) => [{ workspaceSlug, name: fresh("Supplier") }]
    ),
    updateOrganizationAction: probe(
      organizationActions.updateOrganizationAction,
      ({ id, fresh }, workspaceSlug) => [
        {
          workspaceSlug,
          id: id("manufacturerId"),
          name: fresh("Organization"),
          roles: ["manufacturer"]
        }
      ]
    ),
    setSupplierDefaultPlatformForWorkspace: probe(
      organizationActions.setSupplierDefaultPlatformForWorkspace,
      ({ id, fresh }, workspaceSlug) => [
        { workspaceSlug, id: id("supplierId"), defaultPlatform: fresh("Platform") }
      ]
    ),
    deleteOrganizationAction: probe(organizationActions.deleteOrganizationAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, id: id("manufacturerId") }
    ])
  },
  "src/server/parts/attributeActions.ts": {
    getAttributeDictionaryForWorkspace: probe(
      attributeActions.getAttributeDictionaryForWorkspace,
      (_c, workspaceSlug) => [workspaceSlug]
    ),
    getAttributeDictionaryPageForWorkspace: probe(
      attributeActions.getAttributeDictionaryPageForWorkspace,
      (_c, workspaceSlug) => [{ workspaceSlug }]
    ),
    createAttributeForWorkspace: probe(
      attributeActions.createAttributeForWorkspace,
      ({ fresh }, workspaceSlug) => [{ workspaceSlug, name: fresh("Attribute"), type: "TEXT" as const }]
    ),
    updateAttributeForWorkspace: probe(
      attributeActions.updateAttributeForWorkspace,
      ({ id, fresh }, workspaceSlug) => [
        {
          workspaceSlug,
          attributeId: id("textAttributeId"),
          name: fresh("Attribute"),
          type: "TEXT" as const
        }
      ]
    ),
    deleteAttributeForWorkspace: probe(
      attributeActions.deleteAttributeForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, attributeId: id("attributeId") }]
    ),
    createChoiceOptionForWorkspace: probe(
      attributeActions.createChoiceOptionForWorkspace,
      ({ id, fresh }, workspaceSlug) => [
        {
          workspaceSlug,
          attributeId: id("attributeId"),
          label: fresh("Option"),
          sortOrder: 5
        }
      ]
    ),
    updateChoiceOptionForWorkspace: probe(
      attributeActions.updateChoiceOptionForWorkspace,
      ({ id, fresh }, workspaceSlug) => [
        {
          workspaceSlug,
          optionId: id("optionId"),
          label: fresh("Option"),
          sortOrder: 0
        }
      ]
    ),
    deleteChoiceOptionForWorkspace: probe(
      attributeActions.deleteChoiceOptionForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, optionId: id("optionId") }]
    ),
    getEffectiveCategoryAttributesForWorkspace: probe(
      attributeActions.getEffectiveCategoryAttributesForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, categoryId: id("categoryId") }]
    ),
    getEffectiveWorkspaceAttributesForWorkspace: probe(
      attributeActions.getEffectiveWorkspaceAttributesForWorkspace,
      (_c, workspaceSlug) => [{ workspaceSlug }]
    ),
    attachCategoryAttributeForWorkspace: probe(
      attributeActions.attachCategoryAttributeForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          categoryId: id("categoryId"),
          attributeId: id("attributeId"),
          sortOrder: 50,
          defaultValue: null
        }
      ]
    ),
    detachCategoryAttributeForWorkspace: probe(
      attributeActions.detachCategoryAttributeForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          categoryId: id("categoryId"),
          attributeId: id("attributeId")
        }
      ]
    ),
    setCategoryValueAttributeForWorkspace: probe(
      attributeActions.setCategoryValueAttributeForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          categoryId: id("categoryId"),
          attributeId: id("attributeId")
        }
      ],
      {
        refusals: {
          "primary-attribute-not-effective": "another workspace's attribute is never one of the category's"
        }
      }
    ),
    saveCategoryAttributeConfigurationForWorkspace: probe(
      attributeActions.saveCategoryAttributeConfigurationForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          categoryId: id("categoryId"),
          valueAttributeId: null,
          attributes: [{ attributeId: id("attributeId"), sortOrder: 0, defaultValue: null, isPrimary: false }]
        }
      ]
    ),
    saveWorkspaceAttributeConfigurationForWorkspace: probe(
      attributeActions.saveWorkspaceAttributeConfigurationForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          attributes: [{ attributeId: id("attributeId"), sortOrder: 0, defaultValue: null, isPrimary: false }]
        }
      ]
    )
  },
  "src/server/parts/categoryActions.ts": {
    createPartCategoryFromForm: probe(
      categoryActions.createPartCategoryFromForm,
      ({ id, fresh }, workspaceSlug) => [
        form({ workspaceSlug, name: fresh("Category"), parentId: id("parentCategoryId"), type: "assignable" })
      ],
      { refusals: NO_ACTOR }
    ),
    createPartCategoryPathFromForm: probe(
      categoryActions.createPartCategoryPathFromForm,
      ({ id, fresh }, workspaceSlug) => [
        form({
          workspaceSlug,
          path: fresh("Category path"),
          parentId: id("parentCategoryId"),
          finalType: "assignable"
        })
      ],
      { refusals: NO_ACTOR }
    ),
    updatePartCategoryFromForm: probe(
      categoryActions.updatePartCategoryFromForm,
      ({ id, fresh }, workspaceSlug) => [
        form({
          workspaceSlug,
          id: id("categoryId"),
          name: fresh("Category"),
          parentId: id("parentCategoryId"),
          type: "assignable"
        })
      ],
      { refusals: NO_ACTOR }
    ),
    deletePartCategoryFromForm: probe(
      categoryActions.deletePartCategoryFromForm,
      ({ id }, workspaceSlug) => [form({ workspaceSlug, id: id("categoryId") })],
      { refusals: NO_ACTOR }
    )
  },
  "src/server/parts/createPart.ts": {
    createPart: probe(
      createPartActions.createPart,
      ({ id, fresh }, workspaceSlug) => [
        form({
          workspaceSlug,
          catalogNumber: fresh("CAT"),
          manufacturerName: fresh("Maker"),
          unitId: id("unitId"),
          primaryCategoryId: id("categoryId"),
          defaultLocationId: id("locationId"),
          replacedById: id("part2Id")
        })
      ],
      { refusals: NO_ACTOR }
    ),
    updatePart: probe(
      createPartActions.updatePart,
      ({ id, fresh }, workspaceSlug) => [
        form({
          workspaceSlug,
          id: id("partId"),
          catalogNumber: fresh("CAT"),
          manufacturerName: fresh("Maker"),
          unitId: id("unitId"),
          primaryCategoryId: id("categoryId"),
          defaultLocationId: id("locationId"),
          replacedById: id("part2Id")
        })
      ],
      { refusals: NO_ACTOR }
    ),
    deletePart: probe(
      createPartActions.deletePart,
      ({ id }, workspaceSlug) => [form({ workspaceSlug, id: id("part2Id") })],
      { refusals: NO_ACTOR }
    ),
    setPartArchived: probe(
      createPartActions.setPartArchived,
      ({ id }, workspaceSlug) => [form({ workspaceSlug, id: id("part2Id"), isArchived: "true" })],
      { refusals: NO_ACTOR }
    )
  },
  "src/server/parts/listActions.ts": {
    getPartsListFilterDataForWorkspace: probe(
      listActions.getPartsListFilterDataForWorkspace,
      (_c, workspaceSlug) => [{ workspaceSlug }]
    ),
    getPartsListPageForWorkspace: {
      probes: [
        {
          action: listActions.getPartsListPageForWorkspace,
          args: (_c, workspaceSlug) => [{ workspaceSlug }]
        },
        {
          action: listActions.getPartsListPageForWorkspace,
          args: ({ id }, workspaceSlug) => [
            {
              workspaceSlug,
              categoryId: id("categoryId"),
              locationId: id("locationId")
            }
          ]
        }
      ]
    }
  },
  "src/server/parts/lowStockActions.ts": {
    addLowStockToShoppingListForWorkspace: probe(
      lowStockActions.addLowStockToShoppingListForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          listId: id("listId"),
          partIds: [id("partId")]
        }
      ]
    )
  },
  "src/server/parts/supplierPriceActions.ts": {
    getPartPricesOnOpenForWorkspace: probe(
      supplierPriceActions.getPartPricesOnOpenForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, partId: id("partId") }]
    ),
    refreshPartPricesForWorkspace: probe(
      supplierPriceActions.refreshPartPricesForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, partId: id("partId") }]
    ),
    setPartPriceForWorkspace: probe(
      supplierPriceActions.setPartPriceForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          partId: id("partId"),
          supplierId: id("supplierId"),
          currency: "EUR",
          supplierSku: null,
          breaks: [{ minQuantity: "1", unitPrice: "0.5" }]
        }
      ]
    )
  },
  "src/server/purchase-orders/purchaseOrderActions.ts": {
    getPurchaseOrdersForWorkspace: {
      probes: [
        {
          action: purchaseOrderActions.getPurchaseOrdersForWorkspace,
          args: (_c, workspaceSlug) => [{ workspaceSlug }]
        },
        {
          action: purchaseOrderActions.getPurchaseOrdersForWorkspace,
          args: ({ id }, workspaceSlug) => [{ workspaceSlug, supplierId: id("supplierId") }]
        }
      ]
    },
    getPurchaseOrderDetailForWorkspace: probe(
      purchaseOrderActions.getPurchaseOrderDetailForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, orderId: id("draftOrderId") }]
    ),
    getPartPurchaseOrderHistoryForWorkspace: probe(
      purchaseOrderActions.getPartPurchaseOrderHistoryForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, partId: id("partId") }]
    ),
    getNextOrderNumberForWorkspace: probe(
      purchaseOrderActions.getNextOrderNumberForWorkspace,
      (_c, workspaceSlug) => [{ workspaceSlug }]
    ),
    getPurchaseOrderPlatformsForWorkspace: probe(
      purchaseOrderActions.getPurchaseOrderPlatformsForWorkspace,
      (_c, workspaceSlug) => [{ workspaceSlug }]
    ),
    searchSupplierOrganizationsForWorkspace: probe(
      purchaseOrderActions.searchSupplierOrganizationsForWorkspace,
      (_c, workspaceSlug) => [{ workspaceSlug }]
    ),
    lookupSupplierItemForWorkspace: probe(
      purchaseOrderActions.lookupSupplierItemForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, partId: id("partId") }]
    ),
    createPurchaseOrderForWorkspace: probe(
      purchaseOrderActions.createPurchaseOrderForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, supplierId: id("supplierId") }]
    ),
    updatePurchaseOrderForWorkspace: probe(
      purchaseOrderActions.updatePurchaseOrderForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          orderId: id("draftOrderId"),
          supplierId: id("supplierId")
        }
      ]
    ),
    savePurchaseOrderForWorkspace: {
      probes: (
        [
          // An empty `set` changes nothing that the person would have had to see first.
          ({ id }) => ({
            order: { id: id("draftOrderId") },
            items: {
              added: [
                { partId: id("partId"), quantity: "1" },
                { partId: null, isEquipment: true, equipmentId: id("equipmentId"), quantity: "1" }
              ],
              changed: [{ id: id("draftItemId"), seen: NOTHING_SEEN, set: {} }]
            },
            costs: { changed: [{ id: id("draftCostId"), seen: NOTHING_SEEN, set: {} }] }
          }),
          ({ id }) => ({
            order: { id: id("draftOrderId") },
            items: { removed: [{ id: id("draftItemId"), seen: NOTHING_SEEN }] }
          }),
          ({ id }) => ({
            order: { id: id("draftOrderId") },
            costs: { removed: [{ id: id("draftCostId"), seen: NOTHING_SEEN }] }
          }),
          ({ id }) => ({
            order: { create: { supplierId: id("supplierId") } },
            items: { added: [{ partId: id("partId"), quantity: "1" }] }
          }),
          ({ id }) => ({
            order: { id: id("orderedOrderId") },
            parcels: {
              added: [{ carrier: "DPD", trackingNumber: "1" }],
              changed: [{ id: id("parcelId"), seen: NO_PARCEL_SEEN, set: { carrier: "DPD", trackingNumber: "2" } }]
            }
          }),
          ({ id }) => ({
            order: { id: id("orderedOrderId") },
            parcels: { removed: [{ id: id("parcelId"), seen: NO_PARCEL_SEEN }] }
          })
        ] as Array<(context: ProbeContext) => Omit<Parameters<typeof savePurchaseOrder>[0], "workspaceSlug">>
      ).map((input) => ({
        action: savePurchaseOrder,
        args: (context, workspaceSlug) => [{ workspaceSlug, ...input(context) }]
      }))
    },
    deletePurchaseOrderForWorkspace: probe(
      purchaseOrderActions.deletePurchaseOrderForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, orderId: id("draftOrderId") }]
    ),
    addOrderItemForWorkspace: probe(
      purchaseOrderActions.addOrderItemForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          orderId: id("draftOrderId"),
          partId: id("partId"),
          quantity: "1"
        }
      ]
    ),
    updateOrderItemForWorkspace: probe(
      purchaseOrderActions.updateOrderItemForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          orderId: id("draftOrderId"),
          itemId: id("draftItemId"),
          quantity: "2"
        }
      ]
    ),
    removeOrderItemForWorkspace: probe(
      purchaseOrderActions.removeOrderItemForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          orderId: id("draftOrderId"),
          itemId: id("draftItemId")
        }
      ]
    ),
    addAdditionalCostForWorkspace: probe(
      purchaseOrderActions.addAdditionalCostForWorkspace,
      ({ id, fresh }, workspaceSlug) => [
        {
          workspaceSlug,
          orderId: id("draftOrderId"),
          label: fresh("Cost"),
          amount: "1"
        }
      ]
    ),
    updateAdditionalCostForWorkspace: probe(
      purchaseOrderActions.updateAdditionalCostForWorkspace,
      ({ id, fresh }, workspaceSlug) => [
        {
          workspaceSlug,
          orderId: id("draftOrderId"),
          costId: id("draftCostId"),
          label: fresh("Cost"),
          amount: "2"
        }
      ]
    ),
    deleteAdditionalCostForWorkspace: probe(
      purchaseOrderActions.deleteAdditionalCostForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          orderId: id("draftOrderId"),
          costId: id("draftCostId")
        }
      ]
    ),
    markOrderedForWorkspace: probe(purchaseOrderActions.markOrderedForWorkspace, ({ id }, workspaceSlug) => [
      { workspaceSlug, orderId: id("draftOrderId") }
    ]),
    receiveItemsForWorkspace: probe(
      purchaseOrderActions.receiveItemsForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          orderId: id("orderedOrderId"),
          items: [{ itemId: id("orderedItemId"), quantity: "1", locationId: id("locationId") }]
        }
      ]
    ),
    returnItemForWorkspace: probe(purchaseOrderActions.returnItemForWorkspace, ({ id }, workspaceSlug) => [
      {
        workspaceSlug,
        orderId: id("receivedOrderId"),
        itemId: id("receivedItemId"),
        quantity: "1",
        locationId: id("receivedLocationId")
      }
    ]),
    changeReceiptDateForWorkspace: probe(purchaseOrderActions.changeReceiptDateForWorkspace, ({ id }, workspaceSlug) => [
      {
        workspaceSlug,
        orderId: id("undoableOrderId"),
        receiptId: id("undoableReceiptId"),
        receivedAt: new Date().toISOString()
      }
    ]),
    undoReceiptForWorkspace: probe(purchaseOrderActions.undoReceiptForWorkspace, ({ id }, workspaceSlug) => [
      { workspaceSlug, orderId: id("undoableOrderId"), receiptId: id("undoableReceiptId") }
    ]),
    undoReturnForWorkspace: probe(purchaseOrderActions.undoReturnForWorkspace, ({ id }, workspaceSlug) => [
      { workspaceSlug, orderId: id("returnOrderId"), returnId: id("undoableReturnId") }
    ]),
    addReceivedToEquipmentForWorkspace: probe(
      purchaseOrderActions.addReceivedToEquipmentForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          orderId: id("olderOrderId"),
          itemId: id("olderItemId"),
          equipment: { equipmentId: id("equipmentId") },
          locationId: null
        }
      ]
    ),
    undoAddReceivedToEquipmentForWorkspace: probe(
      purchaseOrderActions.undoAddReceivedToEquipmentForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, orderId: id("olderOrderId"), itemId: id("addedItemId") }]
    ),
    closeOrderForWorkspace: probe(purchaseOrderActions.closeOrderForWorkspace, ({ id }, workspaceSlug) => [
      { workspaceSlug, orderId: id("orderedOrderId") }
    ]),
    cancelOrderForWorkspace: probe(purchaseOrderActions.cancelOrderForWorkspace, ({ id }, workspaceSlug) => [
      { workspaceSlug, orderId: id("orderedOrderId") }
    ]),
    revertOrderToDraftForWorkspace: probe(
      purchaseOrderActions.revertOrderToDraftForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, orderId: id("orderedOrderId") }]
    ),
    getExchangeRateForWorkspace: probe(
      purchaseOrderActions.getExchangeRateForWorkspace,
      (_c, workspaceSlug) => [{ workspaceSlug, from: "USD", to: "EUR", date: "2026-06-01" }]
    ),
    getDraftPurchaseOrdersForWorkspace: probe(
      purchaseOrderActions.getDraftPurchaseOrdersForWorkspace,
      (_c, workspaceSlug) => [{ workspaceSlug }]
    ),
    addMultipleOrderItemsForWorkspace: probe(
      purchaseOrderActions.addMultipleOrderItemsForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          orderId: id("draftOrderId"),
          items: [{ partId: id("partId"), quantity: "1" }]
        }
      ]
    ),
    saveManualExchangeRateForWorkspace: probe(
      purchaseOrderActions.saveManualExchangeRateForWorkspace,
      (_c, workspaceSlug) => [
        {
          workspaceSlug,
          from: "USD",
          to: "EUR",
          date: "2026-04-02",
          rate: "0.95"
        }
      ]
    )
  },
  "src/server/shopping-lists/shoppingListActions.ts": {
    getShoppingListsForWorkspace: probe(
      shoppingListActions.getShoppingListsForWorkspace,
      (_c, workspaceSlug) => [{ workspaceSlug }]
    ),
    getShoppingListDetailForWorkspace: probe(
      shoppingListActions.getShoppingListDetailForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, listId: id("listId") }]
    ),
    getPartShoppingListMembershipForWorkspace: probe(
      shoppingListActions.getPartShoppingListMembershipForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, partId: id("partId") }]
    ),
    getAllShoppingListsForWorkspace: probe(
      shoppingListActions.getAllShoppingListsForWorkspace,
      (_c, workspaceSlug) => [{ workspaceSlug }]
    ),
    createShoppingListForWorkspace: probe(
      shoppingListActions.createShoppingListForWorkspace,
      ({ fresh }, workspaceSlug) => [{ workspaceSlug, name: fresh("List") }]
    ),
    updateShoppingListForWorkspace: probe(
      shoppingListActions.updateShoppingListForWorkspace,
      ({ id, fresh }, workspaceSlug) => [{ workspaceSlug, listId: id("listId"), name: fresh("List") }]
    ),
    saveShoppingListForWorkspace: {
      probes: (
        [
          // An empty `set` changes nothing that the person would have had to see first.
          ({ id }) => ({
            list: { id: id("listId") },
            items: {
              added: [{ partId: id("partId"), quantity: "1" }],
              changed: [{ id: id("listItemId"), seen: NOTHING_SEEN, set: {} }]
            }
          }),
          ({ id }) => ({
            list: { id: id("listId") },
            items: { removed: [{ id: id("listItemId"), seen: NOTHING_SEEN }] }
          }),
          ({ id, fresh }) => ({
            list: { create: { name: fresh("List") } },
            items: { added: [{ partId: id("partId"), quantity: "1" }] }
          })
        ] satisfies Array<(context: ProbeContext) => Omit<Parameters<typeof saveShoppingList>[0], "workspaceSlug">>
      ).map((input) => ({
        action: saveShoppingList,
        args: (context: ProbeContext, workspaceSlug: string) => [{ workspaceSlug, ...input(context) }]
      }))
    },
    deleteShoppingListForWorkspace: probe(
      shoppingListActions.deleteShoppingListForWorkspace,
      ({ id }, workspaceSlug) => [{ workspaceSlug, listId: id("listId") }]
    ),
    addShoppingListItemForWorkspace: probe(
      shoppingListActions.addShoppingListItemForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          listId: id("listId"),
          partId: id("partId"),
          quantity: "1"
        }
      ]
    ),
    updateShoppingListItemForWorkspace: probe(
      shoppingListActions.updateShoppingListItemForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          listId: id("listId"),
          itemId: id("listItemId"),
          quantity: "2"
        }
      ]
    ),
    removeShoppingListItemForWorkspace: probe(
      shoppingListActions.removeShoppingListItemForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          listId: id("listId"),
          itemId: id("listItemId")
        }
      ]
    ),
    convertShoppingListToOrderForWorkspace: {
      probes: [
        {
          action: shoppingListActions.convertShoppingListToOrderForWorkspace,
          args: ({ id }, workspaceSlug) => [
            {
              workspaceSlug,
              listId: id("listId"),
              selectedItemIds: [id("listItemId")],
              supplierId: id("supplierId")
            }
          ]
        },
        {
          action: shoppingListActions.convertShoppingListToOrderForWorkspace,
          args: ({ id }, workspaceSlug) => [
            {
              workspaceSlug,
              listId: id("listId"),
              selectedItemIds: [id("listItemId")],
              existingOrderId: id("draftOrderId")
            }
          ]
        }
      ]
    },
    addMultipleShoppingListItemsForWorkspace: probe(
      shoppingListActions.addMultipleShoppingListItemsForWorkspace,
      ({ id }, workspaceSlug) => [
        {
          workspaceSlug,
          listId: id("listId"),
          items: [{ partId: id("partId"), quantity: "1" }]
        }
      ]
    )
  },
  "src/server/units/unitActions.ts": {
    getUnitsForWorkspace: probe(unitActions.getUnitsForWorkspace, (_c, workspaceSlug) => [{ workspaceSlug }]),
    getUnitsPageForWorkspace: probe(unitActions.getUnitsPageForWorkspace, (_c, workspaceSlug) => [
      { workspaceSlug }
    ]),
    createUnitForWorkspace: probe(unitActions.createUnitForWorkspace, ({ fresh }, workspaceSlug) => [
      { workspaceSlug, name: fresh("Unit"), symbol: fresh("u"), allowsFraction: false }
    ]),
    updateUnitForWorkspace: probe(unitActions.updateUnitForWorkspace, ({ id, fresh }, workspaceSlug) => [
      {
        workspaceSlug,
        unitId: id("unitId"),
        name: fresh("Unit"),
        symbol: fresh("u"),
        allowsFraction: false
      }
    ]),
    deleteUnitForWorkspace: probe(unitActions.deleteUnitForWorkspace, ({ id }, workspaceSlug) => [
      { workspaceSlug, unitId: id("unitId") }
    ])
  },
  "src/server/members/memberActions.ts": {
    getWorkspaceMembersForSettings: probe(memberActions.getWorkspaceMembersForSettings, (_c, workspaceSlug) => [
      { workspaceSlug }
    ]),
    inviteMemberAction: probe(memberActions.inviteMemberAction, ({ fresh }, workspaceSlug) => [
      { workspaceSlug, email: `${fresh("invitee").replaceAll(" ", ".")}@example.test`, roles: ["reader"], pageBuild: PAGE_BUILD }
    ]),
    cancelWorkspaceInvitationAction: probe(
      memberActions.cancelWorkspaceInvitationAction,
      ({ id }, workspaceSlug) => [{ workspaceSlug, invitationId: id("invitationId") }]
    ),
    setWorkspaceMemberRolesAction: probe(
      memberActions.setWorkspaceMemberRolesAction,
      ({ id }, workspaceSlug) => [{ workspaceSlug, userId: id("userId"), roles: ["reader"] }]
    ),
    removeWorkspaceMemberAction: probe(memberActions.removeWorkspaceMemberAction, ({ id }, workspaceSlug) => [
      { workspaceSlug, userId: id("userId") }
    ]),
    // The invitee's actions act for the signed-in person and name no workspace; they answer with a
    // redirect that carries the refusal's code.
    acceptInvitationLink: userProbe(memberActions.acceptInvitationLink, () => [form({ token: "A".repeat(43) })]),
    acceptWorkspaceInvitation: userProbe(
      memberActions.acceptWorkspaceInvitation,
      ({ id }) => [form({ invitationId: id("invitationId") })],
      { refusals: { "redirect /workspaces?invitationError=invitation-not-found": "an invitation to another address" } }
    ),
    declineWorkspaceInvitation: userProbe(
      memberActions.declineWorkspaceInvitation,
      ({ id }) => [form({ invitationId: id("invitationId") })],
      { refusals: { "redirect /workspaces?invitationError=invitation-not-found": "an invitation to another address" } }
    )
  },
  "src/server/user/displayPreferences.ts": {
    updateUserDisplayPreferences: userProbe(displayPreferences.updateUserDisplayPreferences, () => [
      { dateFormat: "YMD", timeFormat: "24h", relativeFormat: false }
    ])
  },
  "src/server/workspaces/actions.ts": {
    createWorkspace: userProbe(workspaceActions.createWorkspace, ({ fresh }) => [
      form({ name: fresh("Workspace"), currency: "EUR", preset: "empty" })
    ]),
    // In local mode, where this suite runs, no grant is valid and nothing is created; external mode's
    // grants are covered by external-identity.test.ts.
    createWorkspaceWithGrant: userProbe(workspaceActions.createWorkspaceWithGrant, ({ fresh }) => [
      form({ name: fresh("Workspace"), currency: "EUR", preset: "empty" })
    ]),
    archiveWorkspace: probe(workspaceActions.archiveWorkspace, (_c, workspaceSlug) => [workspaceSlug], {
      notInOwnWorkspace: "it would archive the first workspace"
    }),
    restoreWorkspaceFromPicker: probe(workspaceActions.restoreWorkspaceFromPicker, (_c, workspaceSlug) => [
      form({ workspaceSlug })
    ]),
    scheduleWorkspaceDeletion: probe(
      workspaceActions.scheduleWorkspaceDeletion,
      (_c, workspaceSlug) => [workspaceSlug],
      {
        notInOwnWorkspace: "it would schedule the first workspace's deletion"
      }
    ),
    resetWorkspaceToDemoPreset: probe(
      workspaceActions.resetWorkspaceToDemoPreset,
      (_c, workspaceSlug) => [workspaceSlug, "parts-only" as const],
      { notInOwnWorkspace: "it would wipe the first workspace" }
    ),
    loadStarterDictionaries: probe(workspaceActions.loadStarterDictionaries, (_c, workspaceSlug) => [
      workspaceSlug
    ]),
    setWorkspaceUsageCounting: probe(workspaceActions.setWorkspaceUsageCounting, (_c, workspaceSlug) => [
      workspaceSlug,
      false
    ])
  },
  "src/server/workspaces/inventoryDefaults.ts": {
    updateWorkspaceInventoryDefaults: probe(
      inventoryDefaults.updateWorkspaceInventoryDefaults,
      ({ id }, workspaceSlug) => [{ workspaceSlug, defaultLocationId: id("locationId") }]
    )
  },
  "src/server/workspaces/orderingDefaults.ts": {
    updateWorkspaceOrderingDefaults: probe(
      orderingDefaults.updateWorkspaceOrderingDefaults,
      (_c, workspaceSlug) => [{ workspaceSlug, defaultPriceEntryMode: "net" as const, defaultTaxRate: null }]
    )
  }
};
