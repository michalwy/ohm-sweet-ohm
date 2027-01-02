import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { POST as registerPost } from "../../../src/app/api/oauth/register/route";
import { POST as tokenPost } from "../../../src/app/api/oauth/token/route";
import type { WorkspaceActor } from "../../../src/server/access-control/actor";
import { resolveMemberActor } from "../../../src/server/access-control/actor";
import { createApiToken } from "../../../src/server/api-tokens/apiTokens";
import { executeOperation } from "../../../src/server/api/execute";
import { auth } from "../../../src/server/auth/auth";
import { prisma } from "../ownerPrisma";
import { adminMcpTools, mcpTools } from "../../../src/server/mcp/tools";
import { decideAuthorization, getOAuthBaseUrl } from "../../../src/server/oauth/oauthServer";
import { oauthUrls, pkceS256Challenge } from "../../../src/server/oauth/oauthValues";
import { getDefaultPartUnitId } from "../../../src/server/units/defaultUnits";
import { createWorkspaceWithPreset } from "../../../src/server/workspaces/workspaceLifecycle";

/**
 * The isolation suite's world (#551): two people, each the owner of one workspace and a member of
 * nothing else, and two workspaces filled the same way — the demo preset "parts and orders" plus one
 * record of every kind the preset leaves out (a design of its own with a BOM line, a build being
 * allocated and a started one, a received order with a return to its supplier, a supplier price, a manual exchange rate, a supplier matching, the
 * workspace's attribute set, an idempotent request, an API token, a connected app, a feedback report
 * with a file). Every identifier the probes name is collected in `WorkspaceIds`.
 */

export const oauthEndpoints = oauthUrls(getOAuthBaseUrl());
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

export type WorkspaceIds = {
  workspaceId: string;
  workspaceSlug: string;
  userId: string;
  userEmail: string;
  unitId: string;
  manufacturerId: string;
  supplierId: string;
  categoryId: string;
  parentCategoryId: string;
  attributeId: string;
  optionId: string;
  /** A TEXT attribute of the category, for BOM matchers. */
  textAttributeId: string;
  partId: string;
  partCatalogNumber: string;
  part2Id: string;
  locationId: string;
  location2Id: string;
  draftOrderId: string;
  draftItemId: string;
  draftCostId: string;
  parcelId: string;
  orderedOrderId: string;
  orderedItemId: string;
  /** A received order with one piece already returned to the supplier (#423). */
  receivedOrderId: string;
  receivedItemId: string;
  receivedLocationId: string;
  /** A received order whose only delivery can still be undone (#713). */
  undoableOrderId: string;
  undoableReceiptId: string;
  /** A received order whose only return can still be undone (#748). */
  returnOrderId: string;
  undoableReturnId: string;
  listId: string;
  listItemId: string;
  designId: string;
  parameterId: string;
  revisionId: string;
  bomLineId: string;
  buildId: string;
  buildLineId: string;
  startedBuildId: string;
  assignmentId: string;
  feedbackId: string;
  attachmentId: string;
  tokenId: string;
  connectedAppId: string;
  /** A pending invitation to the workspace (#58), with one role. */
  invitationId: string;
  /** A piece of equipment kept in the second location (#893), and a picture of it (#911). */
  equipmentId: string;
  equipmentFileId: string;
  /** An ordered order of two devices, of which one arrived and made a record (#895). */
  equipmentOrderId: string;
  equipmentItemId: string;
  orderEquipmentId: string;
  /** Two received Other items, of which the second was added to equipment (#896). */
  olderOrderId: string;
  olderItemId: string;
  addedItemId: string;
};

export type IsolationSide = {
  label: string;
  ids: WorkspaceIds;
  /** The owner's actor in their workspace, with every permission of the owner role. */
  actor: WorkspaceActor;
  /** A personal API token of the owner that reaches every workspace the owner can (only this one). */
  apiToken: string;
  /** A connected app's OAuth access token of the owner, for every workspace, read and write. */
  oauthToken: string;
  /** The owner's Better Auth session cookie. */
  sessionCookie: string;
  /** The random marker in the names the fixture gave this side's records. */
  marker: string;
  /** The workspace's manual USD→EUR rate for 2026-06-01. */
  manualRate: string;
};

const allTools = [...mcpTools, ...adminMcpTools];

/** Runs an operation as the side's owner and returns its result; the fixture's own steps must work. */
export async function runAs<T = Record<string, unknown>>(
  actor: WorkspaceActor,
  name: string,
  input: Record<string, unknown>
): Promise<T> {
  const tool = allTools.find((candidate) => candidate.implementation.operation.name === name);

  assert.ok(tool, `no tool ${name}`);

  const result = await executeOperation(actor, tool.implementation, input);

  assert.ok(result.ok, `${name}: ${JSON.stringify(result)}`);

  return result.data as T;
}

async function signUp(label: string, marker: string) {
  process.env.OSO_AUTH_ALLOW_SIGN_UP = "1";
  const email = `isolation-${label}-${marker}@example.test`;
  const password = "correct horse battery staple";
  const { user } = await auth.api.signUpEmail({
    body: { name: `Isolation ${label} ${marker}`, email, password }
  });
  const signedIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
  const sessionCookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0];

  assert.ok(sessionCookie.includes("session_token"), sessionCookie);

  return { user, sessionCookie };
}

async function connectApp(userId: string, workspaceId: string) {
  const registered = await registerPost(
    new Request(oauthEndpoints.registrationEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: "none",
        client_name: `Isolation app ${randomBytes(4).toString("hex")}`
      })
    })
  );
  const clientId = ((await registered.json()) as { client_id: string }).client_id;
  const verifier = randomBytes(32).toString("base64url");
  const decided = await decideAuthorization(
    userId,
    {
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_challenge: pkceS256Challenge(verifier),
      code_challenge_method: "S256",
      state: "s",
      scope: "mcp",
      resource: oauthEndpoints.resource
    },
    { approve: true, workspaces: [workspaceId], access: "read-write" }
  );

  assert.ok(decided.ok, JSON.stringify(decided));

  const issued = await tokenPost(
    new Request(oauthEndpoints.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: new URL(decided.redirect).searchParams.get("code") ?? "",
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        code_verifier: verifier,
        resource: oauthEndpoints.resource
      }).toString()
    })
  );
  const body = (await issued.json()) as { access_token: string };

  assert.equal(issued.status, 200, JSON.stringify(body));

  const grant = await prisma.oAuthGrant.findFirstOrThrow({
    where: { userId, client: { clientId } },
    select: { id: true }
  });

  return { accessToken: body.access_token, grantId: grant.id };
}

/**
 * What only a live supplier writes — credentials, a price check, the TME category cache, a learned
 * "ignore this attribute" — written straight into the workspace, so the probes have them to find.
 * Only the second workspace gets them: the first one's supplier tools then stop at its own missing
 * credentials and never reach out to a supplier.
 */
async function addSupplierRecords(workspaceId: string, partId: string, optionId: string, marker: string) {
  await prisma.workspaceDigiKeyIntegration.create({
    data: { workspaceId, clientId: `isolation-${marker}`, clientSecret: `isolation-secret-${marker}` }
  });
  await prisma.workspaceTmeIntegration.create({
    data: { workspaceId, clientId: `isolation-${marker}`, clientSecret: `isolation-secret-${marker}` }
  });
  await prisma.workspaceTmeCategoryCache.create({
    data: { workspaceId, country: "PL", categoriesJson: { marker }, fetchedAt: new Date() }
  });
  await prisma.partSupplierPriceCheck.create({
    data: { workspaceId, partId, provider: "DIGIKEY", checkedAt: new Date() }
  });
  await prisma.supplierValueMappingStat.create({
    data: {
      workspaceId,
      provider: "digikey",
      sourceAttributeKey: `isolation-${marker}`,
      sourceValueKey: `isolation-${marker}`,
      targetOptionId: optionId
    }
  });
  await prisma.supplierAttributeIgnoreStat.create({
    data: {
      workspaceId,
      provider: "digikey",
      sourceCategoryKey: `isolation-${marker}`,
      targetCategoryScopeKey: `isolation-${marker}`,
      sourceAttributeKey: `isolation-${marker}`
    }
  });
}

/** One person and their workspace, filled with one record of every kind. */
export async function createIsolationSide(
  label: string,
  options: { supplierRecords?: boolean } = {}
): Promise<IsolationSide> {
  const marker = randomBytes(4).toString("hex");
  const { user, sessionCookie } = await signUp(label, marker);
  const workspace = await createWorkspaceWithPreset({
    userId: user.id,
    name: `Isolation ${label} ${marker}`,
    primaryCurrency: "EUR",
    preset: "parts-and-orders"
  });
  const workspaceId = workspace.id;
  const actor = await resolveMemberActor({ userId: user.id, workspace: { id: workspaceId } });

  assert.ok(actor);

  const unitId = (await getDefaultPartUnitId(prisma, workspaceId)) as string;
  const manufacturer = await prisma.organization.findFirstOrThrow({
    where: { workspaceId, roles: { some: { role: "manufacturer" } } },
    select: { id: true },
    orderBy: { name: "asc" }
  });
  const supplier = await prisma.organization.findFirstOrThrow({
    where: { workspaceId, roles: { some: { role: "supplier" } } },
    select: { id: true },
    orderBy: { name: "asc" }
  });
  const category = await prisma.partCategory.findFirstOrThrow({
    where: { workspaceId, isAssignable: true, parentId: { not: null } },
    select: { id: true, parentId: true },
    orderBy: { name: "asc" }
  });
  const stocked = await prisma.partLocationStock.findFirstOrThrow({
    where: { workspaceId, quantity: { gt: 2 } },
    select: { partId: true, locationId: true, part: { select: { catalogNumber: true } } },
    orderBy: [{ quantity: "desc" }, { partId: "asc" }]
  });
  const part2 = await prisma.part.findFirstOrThrow({
    where: { workspaceId, id: { not: stocked.partId } },
    select: { id: true },
    orderBy: { catalogNumber: "asc" }
  });
  const location2 = await prisma.storageLocation.findFirstOrThrow({
    where: { workspaceId, isAssignable: true, id: { not: stocked.locationId } },
    select: { id: true },
    orderBy: { name: "asc" }
  });

  const attribute = await runAs<{ id: string; choiceOptions: { id: string }[] }>(actor, "create_attribute", {
    name: `Isolation choice ${marker}`,
    type: "CHOICE",
    allowsSeveralOptions: true,
    choiceOptions: [
      { label: `Option ${marker}`, sortOrder: 0 },
      { label: `Second option ${marker}`, sortOrder: 1 }
    ]
  });

  const textAttribute = await runAs<{ id: string }>(actor, "create_attribute", {
    name: `Isolation text ${marker}`,
    type: "TEXT"
  });

  for (const [index, attributeId] of [attribute.id, textAttribute.id].entries()) {
    await runAs(actor, "attach_category_attribute", {
      categoryId: category.id,
      attributeId,
      sortOrder: 98 + index
    });
  }
  await runAs(actor, "save_workspace_attribute_configuration", {
    attributes: [{ attributeId: attribute.id, sortOrder: 0 }]
  });
  // A part with several options of one attribute (#762).
  await runAs(actor, "update_part", {
    id: part2.id,
    attributeValues: { [attribute.id]: [`Option ${marker}`, `Second option ${marker}`] }
  });

  const draftOrder = await prisma.purchaseOrder.findFirstOrThrow({
    where: { workspaceId, status: "DRAFT", items: { some: {} } },
    select: { id: true, items: { select: { id: true }, take: 1, orderBy: { id: "asc" } } }
  });
  const cost = await runAs<{ costId: string }>(actor, "add_purchase_order_cost", {
    orderId: draftOrder.id,
    label: `Shipping ${marker}`,
    amount: "4.50"
  });
  const orderedOrder = await prisma.purchaseOrder.findFirstOrThrow({
    where: { workspaceId, status: "ORDERED", items: { some: { partId: { not: null } } } },
    select: {
      id: true,
      items: { where: { partId: { not: null } }, select: { id: true }, take: 1, orderBy: { id: "asc" } }
    }
  });
  await runAs(actor, "update_purchase_order", {
    orderId: orderedOrder.id,
    parcels: [{ carrier: "OTHER", trackingNumber: `Isolation parcel ${marker}`, trackingUrl: `https://track.example/${marker}` }]
  });
  const parcel = await prisma.purchaseOrderParcel.findFirstOrThrow({ where: { workspaceId }, select: { id: true } });
  const receivedOrder = await runAs<{ id: string }>(actor, "create_purchase_order", { supplierId: supplier.id });
  const { itemId: receivedItemId } = await runAs<{ itemId: string }>(actor, "add_purchase_order_item", {
    orderId: receivedOrder.id,
    partId: part2.id,
    quantity: "5",
    unitPrice: "2"
  });

  await runAs(actor, "mark_purchase_order_ordered", { orderId: receivedOrder.id });
  await runAs(actor, "receive_purchase_order_items", {
    orderId: receivedOrder.id,
    items: [{ itemId: receivedItemId, quantity: "5", locationId: location2.id }]
  });
  await runAs(actor, "return_purchase_order_item", {
    orderId: receivedOrder.id,
    itemId: receivedItemId,
    quantity: "1",
    locationId: location2.id,
    condition: "NEW",
    reason: `Isolation return ${marker}`
  });
  // It raises the average of the pieces received above (#714).
  await runAs(actor, "add_purchase_order_cost", {
    orderId: receivedOrder.id,
    label: `Customs ${marker}`,
    amount: "2.50"
  });
  const receiveFreeText = async (description: string) => {
    const order = await runAs<{ id: string }>(actor, "create_purchase_order", { supplierId: supplier.id });
    const { itemId } = await runAs<{ itemId: string }>(actor, "add_purchase_order_item", {
      orderId: order.id,
      description: `${description} ${marker}`,
      quantity: "1",
      unitPrice: "3"
    });

    await runAs(actor, "mark_purchase_order_ordered", { orderId: order.id });
    await runAs(actor, "receive_purchase_order_items", {
      orderId: order.id,
      items: [{ itemId, quantity: "1", locationId: location2.id }]
    });
    return { orderId: order.id, itemId };
  };
  const { orderId: undoableOrderId } = await receiveFreeText("Isolation solder");
  const { receipts: undoableReceipts } = await runAs<{ receipts: { id: string }[] }>(actor, "get_purchase_order", {
    orderId: undoableOrderId
  });
  const returned = await receiveFreeText("Isolation flux");
  await runAs(actor, "return_purchase_order_item", {
    ...returned,
    quantity: "1"
  });
  const { returns: undoableReturns } = await runAs<{ returns: { id: string }[] }>(actor, "get_purchase_order", {
    orderId: returned.orderId
  });
  const list = await prisma.shoppingList.findFirstOrThrow({
    where: { workspaceId, items: { some: {} } },
    select: { id: true, items: { select: { id: true }, take: 1, orderBy: { id: "asc" } } }
  });

  const design = await runAs<{ id: string; revisions: { id: string }[]; parameters: { id: string }[] }>(
    actor,
    "create_design",
    {
      name: `Isolation board ${marker}`,
      parameters: [{ name: `Length ${marker}`, symbol: "L", unit: "m", defaultValue: "1", minValue: "0.1", maxValue: "10" }]
    }
  );
  const revisionId = design.revisions[0].id;
  const bomLine = await runAs<{ id: string }>(actor, "create_bom_line_item", {
    revisionId,
    designators: "R1, R2",
    pinnedPartId: stocked.partId,
    quantityPerDesignator: "1"
  });

  const started = await runAs<{ id: string; lines: { id: string }[] }>(actor, "create_build", {
    designRevisionId: revisionId,
    targetQuantity: 2,
    outputLocationId: location2.id
  });

  await runAs(actor, "set_build_line_allocations", {
    buildId: started.id,
    lineId: started.lines[0].id,
    entries: [{ partId: stocked.partId, sourceLocationId: stocked.locationId, quantity: 4 }]
  });
  await runAs(actor, "start_build", { buildId: started.id });
  // The first unit is assembled and received; the second is still being built.
  await runAs(actor, "assemble_build_unit", { buildId: started.id, unitIndex: 1 });
  await runAs(actor, "receive_build_units", { buildId: started.id, unitIndexes: [1] });

  const assembly = await runAs<{ units: { entries: { assignmentId: string }[] }[] }>(
    actor,
    "get_build_assembly_list",
    { buildId: started.id }
  );
  const allocating = await runAs<{ id: string; lines: { id: string }[] }>(actor, "create_build", {
    designRevisionId: revisionId,
    targetQuantity: 1,
    outputLocationId: location2.id
  });

  await runAs(actor, "set_part_price", {
    id: stocked.partId,
    supplierId: supplier.id,
    currency: "EUR",
    supplierSku: `SKU-${marker}`,
    breaks: [{ minQuantity: "1", unitPrice: "0.1234" }]
  });
  // A rate of its own on a day both workspaces set one: the other workspace must never see it.
  const manualRate = `0.9${String(randomBytes(4).readUInt32BE(0) % 10_000_000).padStart(7, "0")}`;

  await runAs(actor, "save_exchange_rate", { from: "USD", to: "EUR", date: "2026-06-01", rate: manualRate });
  await runAs(actor, "save_supplier_matching", {
    provider: "digikey",
    sourceCategoryKey: `Isolation category ${marker}`,
    targetCategoryId: category.id,
    attributeMappings: [
      { sourceAttributeKey: `Isolation attribute ${marker}`, targetAttributeId: attribute.id }
    ],
    sourceManufacturerKey: `Isolation maker ${marker}`,
    targetManufacturerName: `Isolation maker ${marker}`
  });
  await runAs(actor, "create_inventory_entry", {
    partId: part2.id,
    entryType: "RECEIPT",
    quantity: "3",
    toLocationId: location2.id,
    note: `Isolation receipt ${marker}`,
    requestId: `isolation-${marker}`
  });
  const equipment = await runAs<{ id: string }>(actor, "create_equipment", {
    name: `Isolation scope ${marker}`,
    manufacturerName: `Isolation maker ${marker}`,
    serialNumber: `SN-${marker}`,
    locationId: location2.id,
    purchase: { supplierId: supplier.id, netPrice: "100", currency: "EUR", orderNumber: `SO-${marker}` }
  });

  const equipmentOrder = await runAs<{ id: string }>(actor, "create_purchase_order", { supplierId: supplier.id });
  const { itemId: equipmentItemId } = await runAs<{ itemId: string }>(actor, "add_purchase_order_item", {
    orderId: equipmentOrder.id,
    isEquipment: true,
    description: `Isolation meter ${marker}`,
    quantity: "2",
    unitPrice: "40"
  });
  await runAs(actor, "mark_purchase_order_ordered", { orderId: equipmentOrder.id });
  await runAs(actor, "receive_purchase_order_items", {
    orderId: equipmentOrder.id,
    items: [
      {
        itemId: equipmentItemId,
        quantity: "1",
        locationId: location2.id,
        equipment: { serialNumbers: [`OSN-${marker}`], warrantyMonths: 24 }
      }
    ]
  });
  const olderOrder = await runAs<{ id: string }>(actor, "create_purchase_order", { supplierId: supplier.id });
  const olderItemIds: string[] = [];
  for (const description of [`Isolation iron ${marker}`, `Isolation supply ${marker}`]) {
    const { itemId } = await runAs<{ itemId: string }>(actor, "add_purchase_order_item", {
      orderId: olderOrder.id,
      description,
      quantity: "1"
    });
    olderItemIds.push(itemId);
  }
  await runAs(actor, "mark_purchase_order_ordered", { orderId: olderOrder.id });
  await runAs(actor, "receive_purchase_order_items", {
    orderId: olderOrder.id,
    items: olderItemIds.map((itemId) => ({ itemId, quantity: "1", locationId: null }))
  });
  await runAs(actor, "add_received_item_to_equipment", {
    orderId: olderOrder.id,
    itemId: olderItemIds[1],
    locationId: location2.id
  });
  const pieces = await prisma.purchaseOrderEquipment.findFirstOrThrow({
    where: { workspaceId, purchaseOrderItemId: equipmentItemId },
    select: { equipmentId: true }
  });

  // The record of a file (#910); it has no content, as no probe may come as far as to ask for it.
  const equipmentFile = await prisma.storedFile.create({
    data: {
      workspaceId,
      equipmentId: equipment.id,
      name: `isolation-${marker}.png`,
      contentType: "image/png",
      size: 1,
      pictureState: "READY",
      createdByUserId: user.id
    }
  });

  await runAs(actor, "send_feedback", {
    kind: "idea",
    message: `Isolation feedback ${marker}`,
    attachments: [
      {
        name: `isolation-${marker}.txt`,
        contentBase64: Buffer.from(`Isolation attachment ${marker}`).toString("base64")
      }
    ]
  });
  const feedback = await prisma.feedbackReport.findFirstOrThrow({
    where: { userId: user.id, message: `Isolation feedback ${marker}` },
    select: { id: true, attachments: { select: { id: true } } }
  });

  await runAs(actor, "comment_on_my_feedback", {
    feedbackId: feedback.id,
    body: `Isolation comment ${marker}`
  });

  const invited = await runAs<{ invitation: { id: string } }>(actor, "invite_workspace_member", {
    email: `isolation-invitee-${label}-${marker}@example.test`,
    roles: ["reader"]
  });

  const apiToken = await createApiToken(user.id, {
    name: `Isolation token ${marker}`,
    workspaceIds: [workspaceId],
    access: "read-write"
  });
  const app = await connectApp(user.id, workspaceId);

  if (options.supplierRecords) {
    await addSupplierRecords(workspaceId, stocked.partId, attribute.choiceOptions[0].id, marker);
  }

  return {
    label,
    marker,
    manualRate,
    actor,
    apiToken: apiToken.value,
    oauthToken: app.accessToken,
    sessionCookie,
    ids: {
      workspaceId,
      workspaceSlug: workspace.slug,
      userId: user.id,
      userEmail: user.email,
      unitId,
      manufacturerId: manufacturer.id,
      supplierId: supplier.id,
      categoryId: category.id,
      parentCategoryId: category.parentId as string,
      attributeId: attribute.id,
      optionId: attribute.choiceOptions[0].id,
      textAttributeId: textAttribute.id,
      partId: stocked.partId,
      partCatalogNumber: stocked.part.catalogNumber,
      part2Id: part2.id,
      locationId: stocked.locationId,
      location2Id: location2.id,
      draftOrderId: draftOrder.id,
      draftItemId: draftOrder.items[0].id,
      draftCostId: cost.costId,
      parcelId: parcel.id,
      orderedOrderId: orderedOrder.id,
      orderedItemId: orderedOrder.items[0].id,
      receivedOrderId: receivedOrder.id,
      receivedItemId,
      receivedLocationId: location2.id,
      undoableOrderId,
      undoableReceiptId: undoableReceipts[0].id,
      returnOrderId: returned.orderId,
      undoableReturnId: undoableReturns[0].id,
      listId: list.id,
      listItemId: list.items[0].id,
      designId: design.id,
      parameterId: design.parameters[0].id,
      revisionId,
      bomLineId: bomLine.id,
      buildId: allocating.id,
      buildLineId: allocating.lines[0].id,
      startedBuildId: started.id,
      assignmentId: assembly.units[1].entries[0].assignmentId,
      feedbackId: feedback.id,
      attachmentId: feedback.attachments[0].id,
      tokenId: apiToken.token.id,
      connectedAppId: app.grantId,
      invitationId: invited.invitation.id,
      equipmentId: equipment.id,
      equipmentFileId: equipmentFile.id,
      equipmentOrderId: equipmentOrder.id,
      equipmentItemId,
      orderEquipmentId: pieces.equipmentId,
      olderOrderId: olderOrder.id,
      olderItemId: olderItemIds[0]!,
      addedItemId: olderItemIds[1]!
    }
  };
}
