import "server-only";

import {
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  inputResponse,
  type ElicitRequestFormParams,
  type InputRequest,
  type InputRequiredResult,
  type ServerContext
} from "@modelcontextprotocol/server";

import type { WorkspaceActor } from "@/server/access-control/actor";
import type { OperationError } from "@/server/api/operations";
import { executeOperation } from "@/server/api/execute";
import { deriveKey } from "@/server/auth/authSecret";
import { parsePositiveRate, type SuppliedExchangeRate } from "@/server/currency/exchangeRates";
import { workspaceDb } from "@/server/db/prisma";
import { listLocationsImplementation } from "@/server/inventory/locationApi";
import { previewPartDeletions, type PartDeletionPreview } from "@/server/parts/partMutations";
import { getPurchaseOrderImplementation } from "@/server/purchase-orders/purchaseOrderApi";

/**
 * Asking the user in the middle of a tool call (#357, ADR 0044): MCP elicitation.
 *
 * Three situations ask, and no others (the owner, 2026-12-16):
 *
 * 1. a call that fails with `exchange-rate-unavailable` asks for that rate and runs again with it,
 *    for that call only (`withSuppliedExchangeRates`);
 * 2. `receive_purchase_order_items` with a part line that has no location asks where to put it,
 *    before anything runs;
 * 3. a tool in `CONFIRMED_TOOLS` asks the user to confirm before it runs, and does nothing when the
 *    user declines or cancels. `delete_parts` lists every part of the call in that question, and the
 *    answer holds for those parts only (#687).
 *
 * **Only a client that can be asked is asked**: one of protocol revision 2026-07-28 that declares
 * the `elicitation` capability (form mode) in the request's envelope. The server answers such a
 * call with an `input_required` result carrying the question; the client asks the user and calls
 * the tool again with the answer (the multi-round-trip pattern of that revision). Every other
 * client — a 2025-era one (this server is stateless, so it cannot send a request of its own and
 * wait for the answer), or one without the capability — gets exactly today's behaviour.
 *
 * **State between rounds**: the answers of earlier rounds of one call travel in `requestState`,
 * signed with a key derived from the installation's secret (`createRequestStateCodec`, HMAC-SHA256),
 * bound to the caller and the tool, and valid for ten minutes. Every copy of the app derives the same
 * key, so a round may come back to another copy, or to a restarted one (#550). No new setting or
 * secret is needed for it.
 */

/**
 * The tools that ask the user to confirm (#357, situation 3): those that delete something, and
 * those that end something for good (a closed or cancelled order or build cannot be reopened, except
 * a closed order by a return for a replacement, #423).
 *
 * Not on the list, though annotated destructive: updates, sets and saves (what they overwrite can
 * be written again), archiving a workspace (it can be restored), reverting an order to draft (it can
 * be marked ordered again), detaching an attribute from a category (the parts' values survive, and
 * it can be attached again).
 */
export const CONFIRMED_TOOLS: ReadonlySet<string> = new Set([
  // Deletes a record
  "delete_organization",
  "delete_part_category",
  "delete_attribute",
  "delete_attribute_choice_option",
  "delete_unit",
  "delete_part",
  "delete_parts",
  "delete_supplier_matchings",
  "delete_shopping_list",
  "remove_shopping_list_item",
  "delete_build",
  "delete_design",
  "delete_bom_line_item",
  "delete_location",
  "delete_purchase_order",
  "remove_purchase_order_item",
  "delete_purchase_order_cost",
  "revoke_api_token",
  "disconnect_connected_app",
  "remove_workspace_member",
  "cancel_workspace_invitation",
  "admin_delete_user",
  "admin_delete_user_data",
  "admin_delete_workspace",
  "admin_revoke_invitation",
  "admin_detach_user",
  // Ends something for good
  "close_build",
  "cancel_build",
  "close_purchase_order",
  "cancel_purchase_order"
]);

/** Its question lists the parts, and its confirmation holds for those only (`confirmPartDeletion`). */
export const DELETE_PARTS_TOOL = "delete_parts";

export const RECEIVE_TOOL = "receive_purchase_order_items";

/** The keys of the questions in `inputRequests`; a rate's names its pair and day. */
const CONFIRM_KEY = "confirm";
const LOCATIONS_KEY = "locations";

function rateKey(from: string, to: string, date: string) {
  return `exchange-rate:${from}:${to}:${date}`;
}

/** What the user answered in earlier rounds of one call, carried in `requestState`. */
export type ElicitationAnswers = {
  confirmed?: true;
  /** The parts the user was asked about, by what the question said would happen to them. */
  partsShown?: PartsShown;
  /** A location per order item the user chose one for. */
  locations?: Record<string, string>;
  rates?: SuppliedExchangeRate[];
};

type PartsShown = { workspaceId: string; deletable: string[]; refused: string[] };

type ElicitationState = { tool: string; answers: ElicitationAnswers };

/** One call's asking: the answers so far, and this round's responses. */
export type Elicitation = {
  tool: string;
  answers: ElicitationAnswers;
  responses: Record<string, unknown> | undefined;
  ctx: ServerContext;
};

/**
 * The codec of `requestState`: a key derived from the installation's secret, the same in every copy
 * of the app (#550), binding each state to the method and to the caller `bindCaller` names (the
 * user id).
 */
export function createElicitationStateCodec(bindCaller: (ctx: ServerContext) => string) {
  return createRequestStateCodec<ElicitationState>({
    key: deriveKey("mcp-elicitation-request-state"),
    ttlSeconds: 600,
    bind: (ctx) => `${ctx.mcpReq.method}\0${bindCaller(ctx)}`
  });
}

export type ElicitationStateCodec = ReturnType<typeof createElicitationStateCodec>;

/**
 * True when the client of this request can be asked: revision 2026-07-28, and form-mode elicitation
 * declared in the request's envelope (an empty `elicitation` object means form mode).
 */
export function clientCanElicit(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as
    | { elicitation?: { form?: unknown; url?: unknown } }
    | undefined;
  const elicitation = capabilities?.elicitation;

  if (!elicitation || typeof elicitation !== "object") {
    return false;
  }

  return elicitation.form !== undefined || elicitation.url === undefined;
}

/** The call's asking, or null when its client cannot be asked. */
export function readElicitation(ctx: ServerContext, tool: string): Elicitation | null {
  if (!clientCanElicit(ctx)) {
    return null;
  }

  const state = ctx.mcpReq.requestState<ElicitationState | string>();
  // A state minted for another tool is not this call's: it starts afresh.
  const answers = typeof state === "object" && state?.tool === tool ? { ...state.answers } : {};

  return { tool, answers, responses: ctx.mcpReq.inputResponses, ctx };
}

/** Asks `question`, carrying the answers so far. */
export async function ask(
  elicitation: Elicitation,
  codec: ElicitationStateCodec,
  key: string,
  question: InputRequest
): Promise<InputRequiredResult> {
  return inputRequired({
    inputRequests: { [key]: question },
    requestState: await codec.mint({ tool: elicitation.tool, answers: elicitation.answers }, elicitation.ctx)
  });
}

function formQuestion(message: string, requestedSchema: ElicitRequestFormParams["requestedSchema"]) {
  return inputRequired.elicit({ message, requestedSchema });
}

export const declinedError: OperationError = {
  code: "declined-by-user",
  message: "The user did not confirm the operation; nothing was changed."
};

// ── 3. Confirmation ──────────────────────────────────────────────────────────────────────────────

export type ConfirmationOutcome = { kind: "go" } | { kind: "ask"; question: InputRequest } | { kind: "declined" };

/**
 * Whether a confirmed tool may run: yes once the user confirmed (this round or an earlier one), no
 * when they declined, cancelled or left the box unticked, and otherwise the question to ask.
 */
export function confirmOperation(
  elicitation: Elicitation,
  title: string,
  args: Record<string, unknown>
): ConfirmationOutcome {
  if (elicitation.answers.confirmed) {
    return { kind: "go" };
  }

  const answer = readConfirmation(elicitation);

  if (answer === "yes") {
    elicitation.answers.confirmed = true;
    return { kind: "go" };
  }

  return answer === "no"
    ? { kind: "declined" }
    : { kind: "ask", question: confirmationQuestion(confirmationMessage(title, args)) };
}

/** This round's answer to a confirmation: null when the user was not asked in the round before. */
function readConfirmation(elicitation: Elicitation): "yes" | "no" | null {
  const response = inputResponse(elicitation.responses, CONFIRM_KEY);

  if (response.kind !== "elicit") {
    return null;
  }

  return response.action === "accept" && response.content?.confirm === true ? "yes" : "no";
}

function confirmationQuestion(message: string) {
  return formQuestion(message, {
    type: "object",
    properties: {
      confirm: {
        type: "boolean",
        title: "Yes, go ahead",
        description: "This cannot be undone.",
        default: false
      }
    },
    required: ["confirm"]
  });
}

export const confirmKey = CONFIRM_KEY;

function confirmationMessage(title: string, args: Record<string, unknown>) {
  const shown = Object.entries(args)
    .filter(([, value]) => value !== undefined && value !== null && typeof value !== "object")
    .map(([name, value]) => `${name}: ${String(value)}`)
    .join(", ");

  return `OhmSweetOhm: ${title}${shown ? ` (${shown})` : ""}. This cannot be undone. Go ahead?`;
}

/**
 * The confirmation of `delete_parts` (#687): one question that lists every part of the call, those
 * that will be deleted apart from those already known to be refused. Nothing is asked when no part
 * can be deleted: the call goes on and answers why.
 *
 * **The answer holds only for what the question showed.** `requestState` carries the workspace and the
 * parts as they were shown, and a round whose call names other parts or another workspace, or in
 * which a part shown as refused could now be deleted, asks again. A part that can no longer be
 * deleted needs no new question: its deletion is refused.
 */
export async function confirmPartDeletion(
  elicitation: Elicitation,
  actor: WorkspaceActor,
  ids: readonly string[]
): Promise<ConfirmationOutcome> {
  const previews = await previewPartDeletions(actor, ids);
  const deletable = previews.filter((preview) => preview.refusal === null);
  const refused = previews.filter((preview) => preview.refusal !== null);
  const shown = elicitation.answers.partsShown;
  const answer = readConfirmation(elicitation);

  if (answer && shown && coversDeletion(shown, actor.workspace.id, previews)) {
    return answer === "yes" ? { kind: "go" } : { kind: "declined" };
  }

  if (deletable.length === 0) {
    return { kind: "go" };
  }

  elicitation.answers.partsShown = {
    workspaceId: actor.workspace.id,
    deletable: deletable.map((preview) => preview.id),
    refused: refused.map((preview) => preview.id)
  };

  return { kind: "ask", question: confirmationQuestion(partDeletionMessage(deletable, refused)) };
}

function coversDeletion(shown: PartsShown, workspaceId: string, previews: readonly PartDeletionPreview[]) {
  const deletable = new Set(shown.deletable);
  const all = new Set([...shown.deletable, ...shown.refused]);

  return (
    shown.workspaceId === workspaceId &&
    all.size === previews.length &&
    previews.every(({ id, refusal }) => all.has(id) && (refusal !== null || deletable.has(id)))
  );
}

const REFUSAL_TEXTS: Record<NonNullable<PartDeletionPreview["refusal"]>, string> = {
  "not-found": "not found",
  "stock-or-history": "has stock or stock movement history",
  referenced: "used by a purchase order, shopping list, design or build"
};

/** Every part on a line of its own, never cut short: the user confirms what they can read. */
function partDeletionMessage(deletable: readonly PartDeletionPreview[], refused: readonly PartDeletionPreview[]) {
  const count = deletable.length === 1 ? "1 part" : `${deletable.length} parts`;
  const lines = [
    `OhmSweetOhm: Delete ${count}. This cannot be undone. Go ahead?`,
    "",
    "Will be deleted:",
    ...deletable.map((preview) => `- ${describePart(preview)}${describePins(preview)}`)
  ];

  if (refused.length > 0) {
    lines.push("", "Will not be deleted:");

    for (const preview of refused) {
      lines.push(`- ${describePart(preview)}: ${REFUSAL_TEXTS[preview.refusal ?? "not-found"]}`);
    }
  }

  return lines.join("\n");
}

/** Deleting a part unpins the BOM lines pinned to it, which the user should know before agreeing. */
function describePins({ pinnedBomLines }: PartDeletionPreview) {
  if (pinnedBomLines === 0) {
    return "";
  }

  return pinnedBomLines === 1
    ? "; 1 BOM line is pinned to it and loses the pin"
    : `; ${pinnedBomLines} BOM lines are pinned to it and lose the pin`;
}

/** One line, whatever a name holds: a line break in it could pass for another part of the list. */
function describePart({ id, part }: PartDeletionPreview) {
  const text = part
    ? `${part.manufacturerName} ${part.catalogNumber}, stock ${part.stock} ${part.unitSymbol}`
    : id;

  return text.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
}

// ── 2. Receiving locations ───────────────────────────────────────────────────────────────────────

type ReceiveLine = { itemId: string; quantity: string; locationId: string | null };

export type LocationsOutcome =
  | { kind: "go"; input: Record<string, unknown> }
  | { kind: "ask"; question: InputRequest };

/**
 * For a receipt whose part lines have no location: the locations the user chose (this round or an
 * earlier one) filled in, or the question that asks for them — one choice per line, among the
 * workspace's locations that can take stock, preselecting the part's default location, else the
 * workspace's. When the user declines or cancels, or nothing can be asked (the order or the
 * locations cannot be read, or none can take stock), the input goes on as it came, and the receipt
 * fails as it does today, receiving nothing.
 */
export async function fillReceivingLocations(
  elicitation: Elicitation,
  actor: WorkspaceActor,
  input: Record<string, unknown>
): Promise<LocationsOutcome> {
  const lines = Array.isArray(input.items) ? (input.items as ReceiveLine[]) : null;
  const orderId = typeof input.orderId === "string" ? input.orderId : null;

  if (!lines || !orderId || !lines.some((line) => line && line.locationId == null)) {
    return { kind: "go", input };
  }

  const order = await executeOperation(actor, getPurchaseOrderImplementation, { orderId });

  if (!order.ok) {
    return { kind: "go", input };
  }

  const orderItems = new Map(order.data.items.map((item) => [item.id, item]));
  const missing = lines.filter(
    (line) => line && line.locationId == null && orderItems.get(line.itemId)?.partId != null
  );

  if (missing.length === 0) {
    return { kind: "go", input };
  }

  const locations = await executeOperation(actor, listLocationsImplementation, {});

  if (!locations.ok) {
    return { kind: "go", input };
  }

  const choices = locations.data.items
    .filter((location) => location.isAssignable && !location.isArchived)
    .sort((a, b) => a.path.localeCompare(b.path));
  const allowed = new Set(choices.map((location) => location.id));

  if (choices.length === 0) {
    return { kind: "go", input };
  }

  const chosen = { ...elicitation.answers.locations };
  const response = inputResponse(elicitation.responses, LOCATIONS_KEY);

  if (response.kind === "elicit") {
    if (response.action !== "accept") {
      return { kind: "go", input };
    }

    for (const line of missing) {
      const value = response.content?.[line.itemId];

      if (typeof value === "string" && allowed.has(value)) {
        chosen[line.itemId] = value;
      }
    }
  }

  const unanswered = missing.filter((line) => !chosen[line.itemId]);

  if (unanswered.length === 0 || response.kind === "elicit") {
    // Answered (or answered in part: a line left without a choice is received as it came, and the
    // receipt fails as it does today).
    elicitation.answers.locations = chosen;

    return {
      kind: "go",
      input: {
        ...input,
        items: lines.map((line) =>
          line && line.locationId == null && chosen[line.itemId] ? { ...line, locationId: chosen[line.itemId] } : line
        )
      }
    };
  }

  const workspace = await workspaceDb(actor.workspace.id).workspace.findUnique({
    where: { id: actor.workspace.id },
    select: { defaultLocationId: true }
  });
  const properties: Record<string, ElicitRequestFormParams["requestedSchema"]["properties"][string]> = {};

  for (const line of unanswered) {
    const item = orderItems.get(line.itemId);
    const preferred = [item?.partDefaultLocationId, workspace?.defaultLocationId].find(
      (id): id is string => typeof id === "string" && allowed.has(id)
    );
    const name = [item?.manufacturerName, item?.partCatalogNumber].filter(Boolean).join(" ") || "Part";

    properties[line.itemId] = {
      type: "string",
      title: `${name} × ${line.quantity}`,
      ...(item?.partDescription ? { description: item.partDescription } : {}),
      oneOf: choices.map((location) => ({ const: location.id, title: location.path })),
      ...(preferred ? { default: preferred } : {})
    };
  }

  return {
    kind: "ask",
    question: formQuestion(
      unanswered.length === 1
        ? "Where should the received part go? Choose a storage location."
        : "Where should the received parts go? Choose a storage location for each.",
      { type: "object", properties, required: unanswered.map((line) => line.itemId) }
    )
  };
}

export const locationsKey = LOCATIONS_KEY;

// ── 1. Exchange rates ────────────────────────────────────────────────────────────────────────────

export type RateOutcome =
  | { kind: "retry" }
  | { kind: "ask"; key: string; question: InputRequest }
  | { kind: "fail" };

/**
 * After a call failed with `exchange-rate-unavailable`: run it again when the user gave the rate it
 * lacked in this round, ask for it when they have not been asked, and give up (today's error) when
 * they declined, cancelled, typed no usable rate, or the call still fails for a rate they gave.
 */
export function supplyExchangeRate(elicitation: Elicitation, error: OperationError): RateOutcome {
  const { from, to, date } = error.details ?? {};

  if (error.code !== "exchange-rate-unavailable" || !from || !to || !date) {
    return { kind: "fail" };
  }

  const rates = elicitation.answers.rates ?? [];

  if (rates.some((rate) => rate.from === from && rate.to === to && rate.date === date)) {
    return { kind: "fail" };
  }

  const key = rateKey(from, to, date);
  const response = inputResponse(elicitation.responses, key);

  if (response.kind === "elicit") {
    const typed = response.action === "accept" ? readRate(response.content?.rate) : null;

    if (!typed) {
      return { kind: "fail" };
    }

    elicitation.answers.rates = [...rates, { from, to, date, rate: typed }];

    return { kind: "retry" };
  }

  return {
    kind: "ask",
    key,
    question: formQuestion(
      `OhmSweetOhm has no exchange rate from ${from} to ${to} for ${date}. How many ${to} is 1 ${from}? The rate is used for this operation only; it is not saved as the workspace's rate.`,
      {
        type: "object",
        properties: {
          rate: {
            type: "number",
            title: `1 ${from} in ${to}`,
            description: `The rate on ${date}, greater than zero.`,
            minimum: 0
          }
        },
        required: ["rate"]
      }
    )
  };
}

/** A typed rate as a decimal string, or null when it is not a number greater than zero. */
function readRate(value: unknown): string | null {
  const text = typeof value === "number" ? (Number.isFinite(value) ? String(value) : "") : value;

  if (typeof text !== "string" || /e/i.test(text)) {
    return null;
  }

  try {
    return parsePositiveRate(text).toString();
  } catch {
    return null;
  }
}
