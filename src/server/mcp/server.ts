import "server-only";

import {
  McpServer,
  ProtocolError,
  ProtocolErrorCode,
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler,
  isLegacyRequest,
  type CallToolResult,
  type ContentBlock,
  type McpRequestContext,
  type InputRequiredResult,
  type ReadResourceResult,
  type ServerContext,
  type Tool,
  type ToolAnnotations
} from "@modelcontextprotocol/server";

import {
  actorHasPermission,
  isWorkspaceActor,
  type UserActor,
  type WorkspaceActor
} from "@/server/access-control/actor";
import type { ScopedConnection } from "@/server/access-control/workspaceScope";
import { resolveApiTokenConnection } from "@/server/api-tokens/apiTokenAccess";
import { resolveCallActor } from "@/server/api/callWorkspace";
import { executeOperation, toOperationFailure } from "@/server/api/execute";
import {
  getOperationJsonSchemas,
  parseOperationInput,
  type OperationError
} from "@/server/api/operations";
import { withSuppliedExchangeRates } from "@/server/currency/exchangeRates";
import { readBearerToken } from "@/server/api/bearer";
import { getExternalIdentityConfig } from "@/server/auth/identitySource";
import { resolveProviderTokenConnection } from "@/server/auth/providerAccessTokens";
import { currentUnauthorizedFailure, jsonResponse } from "@/server/api/rest";
import {
  connectedAppUserActor,
  listConnectedAppArchivedWorkspaces,
  listConnectedAppWorkspaces,
  resolveConnectedAppWorkspaceActor
} from "@/server/oauth/connectedAppAccess";
import {
  getOAuthBaseUrl,
  isOAuthAccessToken,
  recordOAuthGrantUse,
  resolveOAuthConnection
} from "@/server/oauth/oauthServer";
import { protectedResourceMetadataUrl } from "@/server/oauth/oauthValues";
import { isInstanceAdmin } from "@/server/admin/instanceAdmin";
import { getAppVersion } from "@/lib/version";
import {
  adminMcpTools,
  isFeedbackTool,
  isFeedbackTriageTool,
  isFileTool,
  isLocalCredentialTool,
  mcpTools,
  type McpTool,
  type McpToolBehavior
} from "@/server/mcp/tools";
import { getMcpAppView, type McpAppView } from "@/server/mcp/apps/views";
import {
  takesListPage,
  withMcpDefaultPageSize,
  withMcpPageSizeDescription
} from "@/server/mcp/listPageSize";
import { withoutNameEchoes } from "@/server/mcp/nameEchoes";
import { withNullableTypes } from "@/server/mcp/nullableTypes";
import { REQUIRED_FIELDS_INSTRUCTION, withoutCompleteRequired } from "@/server/mcp/requiredFields";
import { compactOutputSchema } from "@/server/mcp/sharedShapes";
import {
  MCP_APP_MIME_TYPE,
  MCP_APP_RESOURCE_META,
  renderMcpAppView
} from "@/server/mcp/apps/viewDocument";
import { getMcpSkills, type McpSkills } from "@/server/mcp/skills";
import {
  CONFIRMED_TOOLS,
  DELETE_PARTS_TOOL,
  RECEIVE_TOOL,
  ask,
  confirmKey,
  confirmOperation,
  confirmPartDeletion,
  createElicitationStateCodec,
  declinedError,
  fillReceivingLocations,
  locationsKey,
  readElicitation,
  supplyExchangeRate
} from "@/server/mcp/elicitation";
import {
  MCP_CALL_MAX_BYTES,
  MCP_LARGE_CALLS_AT_ONCE,
  mcpCallRefused,
  readMcpCall
} from "@/server/mcp/requestBody";
import { splitWorkspaceArgument, withWorkspaceArgument } from "@/server/mcp/workspaceArgument";
import { createConcurrencyGate } from "@/server/feedback/feedbackAttachmentPolicy";
import { isFeedbackEnabled } from "@/server/feedback/feedbackSetting";
import { keepsFiles } from "@/server/files/fileStoreSetting";

/**
 * The MCP server at `/api/mcp` (#275): Streamable HTTP, inside the app (ADR 0030, ADR 0032).
 *
 * **Two generations of the protocol, one address** (#346): a client of revision 2026-07-28 (the
 * per-request `_meta` envelope, `server/discover`) is served through the SDK's HTTP entry,
 * `createMcpHandler`; a client of the 2025-era revisions (the `initialize` handshake) is served as
 * before, by a stateless Streamable HTTP transport answering with plain JSON. Which leg a request
 * takes is the SDK's own classification, `isLegacyRequest`, so the two never disagree. One factory,
 * `createMcpServer`, builds the server for both, so they cannot offer different tools.
 *
 * **Stateless** in both: every HTTP request is authenticated by its own bearer token, *before* the
 * SDK sees it, and served by a fresh server bound to that token's caller. No MCP session id and no
 * stream that outlives a request. Nothing outlives a request, so a revoked token, a changed scope
 * or a lost role takes effect on the next call, and the app needs no session store.
 *
 * **One workspace per call** (#348, #349, ADR 0032 § 3): a connected app or a personal API token
 * may reach several workspaces, so every tool that acts in a workspace takes an optional `workspace` argument, and the caller is
 * resolved in that workspace for that call only (`workspaceArgument.ts`).
 *
 * **MCP App views** (#355, ADR 0033): a tool declared with a `view` names its `ui://` resource in
 * `_meta.ui` of its `tools/list` entry, and the server offers those views as resources. A host
 * without MCP Apps ignores both; no tool's result changes.
 *
 * **Asking the user** (#357, ADR 0044): a client of revision 2026-07-28 that declares elicitation is
 * asked for a missing exchange rate, for the location of a received part line without one, and to
 * confirm a tool that deletes something or ends it for good (`elicitation.ts`). Every other client
 * gets each tool's result as before.
 *
 * **Skills** (#351): the server declares MCP's Skills extension and serves the plugin's skills
 * (#350) from the same folder (`skills.ts`). A client that does not load skills still gets every
 * tool; the skills only describe workflows over them.
 */

/** The large calls this copy of the app is handling (#644). */
const largeCalls = createConcurrencyGate(MCP_LARGE_CALLS_AT_ONCE);

const SERVER_INFO = { name: "ohm-sweet-ohm", title: "OhmSweetOhm" };

const INSTRUCTIONS =
  `OhmSweetOhm manages a home electronics workshop: parts, stock in storage locations, suppliers, purchase orders, designs and builds. You act as the connection's user, in the workspaces the connection reaches; every call acts in exactly one of them. Call whoami to see which workspaces, and which permissions you hold in each. When the connection reaches several, name one in each call's workspace argument (its slug or id). A tool needing a permission you lack returns a permission-denied error. ${REQUIRED_FIELDS_INSTRUCTION}`;

export async function handleMcpRequest(
  request: Request,
  {
    tools = mcpTools,
    adminTools = adminMcpTools
  }: { tools?: readonly McpTool[]; adminTools?: readonly McpTool[] } = {}
): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json(
      {
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method not allowed: this MCP server is stateless and answers POST only."
        },
        id: null
      },
      { status: 405, headers: { allow: "POST" } }
    );
  }

  const connection = await authenticateMcpRequest(request);

  if (!connection) {
    return mcpUnauthorizedResponse(readBearerToken(request.headers) !== null);
  }

  // The admin tools (#324) are offered to an instance administrator only; each checks it again.
  // A feedback triage token (#537) is offered the feedback administration tools and nothing else.
  // While in-app feedback is off (#546), no feedback tool is offered, so a triage token gets none.
  const isAdmin = await isInstanceAdmin(connection.userActor.user.id);
  const all = connection.userActor.feedbackTriageOnly
    ? isAdmin
      ? adminTools.filter(isFeedbackTriageTool)
      : []
    : isAdmin
      ? [...tools, ...adminTools]
      : tools;
  const feedbackOffered = isFeedbackEnabled() ? all : all.filter((tool) => !isFeedbackTool(tool));
  // In external identity mode the app holds no API tokens or connected apps to list or revoke: the
  // person manages them at the provider (ADR 0045 § 8).
  const offered = getExternalIdentityConfig()
    ? feedbackOffered.filter((tool) => !isLocalCredentialTool(tool))
    : feedbackOffered;
  const caller: McpCaller = { ...connection, tools: offered, skills: await getMcpSkills() };

  // Read only now, so that nobody without a valid token has a body held (#644).
  const body = await readMcpCall(request, largeCalls);

  if (!body.ok) {
    return mcpCallRefused(body.reason);
  }

  try {
    return await serveMcpCall(
      new Request(request.url, { method: "POST", headers: request.headers, body: body.bytes, signal: request.signal }),
      caller
    );
  } finally {
    body.release();
  }
}

async function serveMcpCall(request: Request, caller: McpCaller): Promise<Response> {
  if (await isLegacyRequest(request, undefined, { maxRequestBodySize: MCP_CALL_MAX_BYTES })) {
    return serveLegacyRequest(request, caller);
  }

  // `authInfo` only carries the caller to the factory; no handler reads its token fields.
  return modernHandler.fetch(request, {
    authInfo: { token: "", clientId: "", scopes: [], extra: { [CALLER]: caller } }
  });
}

/** A connection and the tools offered to it: what the factory needs. */
type McpCaller = ScopedConnection & { tools: readonly McpTool[]; skills: McpSkills };

const CALLER = "ohmSweetOhmCaller";

/**
 * Signs the answers a call collects over its rounds of questions (#357). Bound to the caller's user:
 * a state minted for one user is refused for another.
 */
const elicitationState = createElicitationStateCodec((ctx: ServerContext) => {
  const caller = ctx.http?.authInfo?.extra?.[CALLER] as McpCaller | undefined;

  return caller?.userActor.user.id ?? "";
});

/**
 * Revision 2026-07-28, through the SDK's HTTP entry. It verifies no token itself, so the app hands
 * it the caller it has already authenticated, in `authInfo` — never derived from the request by the
 * SDK. Its 2025-era leg is switched off (`legacy: 'reject'`): those requests never reach it.
 */
const modernHandler = createMcpHandler(
  ({ authInfo }: McpRequestContext) => {
    const caller = authInfo?.extra?.[CALLER] as McpCaller | undefined;

    if (!caller) {
      throw new Error("An MCP request reached the server without an authenticated caller.");
    }

    return createMcpServer(caller, caller.tools, caller.skills);
  },
  { legacy: "reject", maxRequestBodySize: MCP_CALL_MAX_BYTES }
);

/**
 * The 2025-era revisions, exactly as before #346: a stateless transport that answers each POST
 * with one plain JSON body. Kept in place of the SDK entry's own stateless fallback, which would
 * answer the same request as an event stream (ADR 0032 § 2 allows either).
 */
async function serveLegacyRequest(request: Request, caller: McpCaller) {
  const server = createMcpServer(caller, caller.tools, caller.skills);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: MCP_CALL_MAX_BYTES
  });

  await server.connect(transport);

  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}

/**
 * The caller of an MCP request. Cookies are never read.
 *
 * - A personal API token (#273) reaches the workspaces of its own scope (#349).
 * - A connected app's OAuth access token (#322) reaches the workspaces of its grant's scope
 *   (#348).
 *
 * - In external identity mode, only the provider's access token (#555, ADR 0045 § 7), reaching the
 *   workspaces it names.
 *
 * Null, and so a 401, only when the credential itself is not valid. One whose workspaces are all
 * archived or left is still a connection, whose calls say so (#586): a client takes a 401 for the
 * end of the connection and asks for a new sign-in, which would change nothing.
 */
async function authenticateMcpRequest(request: Request): Promise<ScopedConnection | null> {
  const token = readBearerToken(request.headers);

  if (!token) {
    return null;
  }

  // In external identity mode the only credential is the provider's access token for MCP (#555,
  // ADR 0045 § 7); the app's own token values are unknown there.
  if (getExternalIdentityConfig()) {
    return resolveProviderTokenConnection(token, "mcp");
  }

  if (!isOAuthAccessToken(token)) {
    return resolveApiTokenConnection(token);
  }

  const connection = await resolveOAuthConnection(token);

  if (!connection) {
    return null;
  }

  const reachable = await listConnectedAppWorkspaces(connection);

  await recordOAuthGrantUse(connection.grantId);

  return {
    userActor: connectedAppUserActor(connection, reachable),
    reachable,
    listArchived: () => listConnectedAppArchivedWorkspaces(connection),
    actorIn: (workspaceId) => resolveConnectedAppWorkspaceActor(connection, workspaceId)
  };
}

/**
 * 401 with the challenge an OAuth client needs to discover the authorization server from the MCP
 * URL alone (RFC 9728 § 5.1): `resource_metadata` names the protected-resource metadata.
 */
export function mcpUnauthorizedResponse(tokenPresented: boolean) {
  const metadataUrl = protectedResourceMetadataUrl(getOAuthBaseUrl(), "mcp");
  const challenge = [
    'Bearer realm="OhmSweetOhm"',
    `resource_metadata="${metadataUrl}"`,
    ...(tokenPresented ? ['error="invalid_token"'] : [])
  ].join(", ");

  return jsonResponse({ error: currentUnauthorizedFailure().error }, 401, {
    "www-authenticate": challenge,
    "access-control-expose-headers": "WWW-Authenticate"
  });
}

/**
 * An MCP server whose tools all run as the connection's caller.
 *
 * Built on the SDK's `McpServer` (#351), because the Skills extension attaches to one; the tools are
 * still answered by the low-level handlers below, so their wire shape is unchanged. The views and
 * the skills' files are its resources.
 */
export function createMcpServer(
  connection: ScopedConnection,
  tools: readonly McpTool[],
  skills: McpSkills
) {
  const mcp = new McpServer(
    // The app's real version (#346): "dev" outside a release.
    { ...SERVER_INFO, version: getAppVersion() },
    {
      // Tools are declared below, not here: declared here, `McpServer` would install its own tool
      // handlers (and `listChanged`). A stateless server never tells a client that a list changed.
      capabilities: { resources: { listChanged: false } },
      instructions: INSTRUCTIONS,
      // The tool list differs per caller (an instance administrator is offered more tools), so on
      // revision 2026-07-28 it is declared private: no shared cache may store it (ADR 0032 § 2).
      cacheHints: { "tools/list": { ttlMs: 0, cacheScope: "private" } },
      // The answers of earlier rounds of a call that asked the user (#357) are verified before the
      // call runs again; a state that fails is refused (`Invalid or expired requestState`).
      requestState: { verify: elicitationState.verify }
    }
  );
  const server = mcp.server;

  server.registerCapabilities({ tools: {} });

  const toolsByName = new Map(tools.map((tool) => [tool.implementation.operation.name, tool]));

  server.setRequestHandler("tools/list", async () => ({
    tools: (keepsFiles() ? tools : tools.filter((tool) => !isFileTool(tool))).map(describeTool)
  }));

  // The MCP App views of the offered tools (#355): static pages, the same for every caller. A view
  // holds no data; what it shows comes from tool calls, which are checked as any other call.
  for (const view of offeredViews(tools)) {
    mcp.registerResource(
      view.name,
      view.uri,
      { title: view.title, description: view.description, mimeType: MCP_APP_MIME_TYPE },
      async (): Promise<ReadResourceResult> => ({
        contents: [
          {
            uri: view.uri,
            mimeType: MCP_APP_MIME_TYPE,
            text: renderMcpAppView(view),
            _meta: MCP_APP_RESOURCE_META
          }
        ]
      })
    );
  }

  // The skills (#351): `skills/list`, `skills/get`, and their files through `resources/read`.
  skills.attach(mcp);

  server.setRequestHandler(
    "tools/call",
    async (request, ctx): Promise<CallToolResult | InputRequiredResult> => {
      const tool = toolsByName.get(request.params.name);

      if (!tool) {
        // The SDK's first generation prefixed every protocol error's message with "MCP error <code>: ";
        // the second does not. The prefix is kept, so that the error a client sees is unchanged (#345).
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          `MCP error ${ProtocolErrorCode.InvalidParams}: Unknown tool: ${request.params.name}`
        );
      }

      // A list tool's page is smaller by default over MCP than over REST (#347, `listPageSize.ts`).
      const args = takesListPage(tool.implementation.operation.input)
        ? withMcpDefaultPageSize(request.params.arguments ?? {})
        : (request.params.arguments ?? {});
      let actor: UserActor | WorkspaceActor;
      let input: Record<string, unknown>;

      if (tool.implementation.actsIn === "user") {
        actor = connection.userActor;
        input = args;
      } else {
        // The workspace of the call (#348): chosen, checked against the scope, and the caller
        // resolved there with its roles, before the operation's own checks run.
        const split = splitWorkspaceArgument(args);
        const caller = await resolveCallActor(connection, split.workspace, "argument");

        if (!caller.ok) {
          return toolError(caller.error);
        }

        actor = caller.actor;
        input = split.input;
      }

      // Asking the user (#357): only a client that can be asked, and only for a call that would run
      // — one the caller may make, with valid input. Otherwise the call answers as it always did.
      const elicitation = wouldRun(tool, actor, input) ? readElicitation(ctx, request.params.name) : null;

      if (elicitation && CONFIRMED_TOOLS.has(request.params.name)) {
        const confirmation =
          request.params.name === DELETE_PARTS_TOOL && isWorkspaceActor(actor)
            ? // `wouldRun` has checked the input.
              await confirmPartDeletion(elicitation, actor, input.ids as string[])
            : confirmOperation(elicitation, tool.title, input);

        if (confirmation.kind === "declined") {
          return toolError(declinedError);
        }

        if (confirmation.kind === "ask") {
          return ask(elicitation, elicitationState, confirmKey, confirmation.question);
        }
      }

      if (elicitation && request.params.name === RECEIVE_TOOL && isWorkspaceActor(actor)) {
        const filled = await fillReceivingLocations(elicitation, actor, input);

        if (filled.kind === "ask") {
          return ask(elicitation, elicitationState, locationsKey, filled.question);
        }

        input = filled.input;
      }

      const run = () =>
        withSuppliedExchangeRates(elicitation?.answers.rates ?? [], () =>
          executeOperation(actor, tool.implementation, input)
        );
      let result = await run();

      while (!result.ok && elicitation) {
        const rate = supplyExchangeRate(elicitation, result.error);

        if (rate.kind === "ask") {
          return ask(elicitation, elicitationState, rate.key, rate.question);
        }

        if (rate.kind === "fail") {
          break;
        }

        result = await run();
      }

      if (!result.ok) {
        return toolError(result.error);
      }

      const data = result.data as Record<string, unknown>;
      let extra: ContentBlock[] = [];

      if (tool.content) {
        try {
          // Only a tool that acts in a workspace uses its caller, and has had one chosen above.
          extra = await tool.content(input, actor as WorkspaceActor);
        } catch (error) {
          return toolError(toOperationFailure(error).error);
        }
      }

      const notice: ContentBlock[] = tool.notice ? [{ type: "text", text: tool.notice }] : [];

      return {
        content: [...notice, { type: "text", text: JSON.stringify(data) }, ...extra],
        structuredContent: data
      };
    }
  );

  return mcp;
}

/**
 * Whether a call would run (#357): the caller holds the operation's permission and the input is
 * valid. A call that would be refused anyway is refused at once, without asking the user first.
 */
function wouldRun(tool: McpTool, actor: UserActor | WorkspaceActor, input: Record<string, unknown>) {
  const { operation } = tool.implementation;

  if (operation.permission !== null && !actorHasPermission(actor, operation.permission)) {
    return false;
  }

  return parseOperationInput(operation, input).ok;
}

function toolError(error: OperationError): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error }) }] };
}

/**
 * A tool's entry in `tools/list`. The same for every caller, so each is built once per process: the
 * schemas come from zod, and the output schema refers to another tool for a shape that tool
 * describes in full (#347, `sharedShapes.ts`).
 */
const toolDescriptions = new WeakMap<McpTool, Tool>();

function describeTool(tool: McpTool): Tool {
  let described = toolDescriptions.get(tool);

  if (!described) {
    described = buildToolDescription(tool);
    toolDescriptions.set(tool, described);
  }

  return described;
}

/** The same schema in fewer characters: every conversation pays for the tool list (#347). */
function withShortText(schema: Parameters<typeof withoutRedundantKeywords>[0]) {
  return withNullableTypes(withoutNameEchoes(withoutRedundantKeywords(schema)));
}

function buildToolDescription(tool: McpTool): Tool {
  const { operation } = tool.implementation;
  const schemas = getOperationJsonSchemas(operation);
  const description = operation.permission
    ? `${operation.description} Permission: ${operation.permission}.`
    : operation.description;
  const operationInput = withoutDialect(schemas.input);
  const inputSchema = takesListPage(operation.input)
    ? withMcpPageSizeDescription(operationInput)
    : operationInput;

  return {
    name: operation.name,
    title: tool.title,
    description,
    inputSchema: withShortText(
      tool.implementation.actsIn === "workspace" ? withWorkspaceArgument(inputSchema) : inputSchema
    ) as Tool["inputSchema"],
    outputSchema: withShortText(
      withoutCompleteRequired(
        withoutClosedObjects(compactOutputSchema(operation.name, withoutDialect(schemas.output)).schema)
      )
    ) as Tool["outputSchema"],
    annotations: toAnnotations(tool.behavior),
    ...(tool.view ? { _meta: viewToolMeta(getMcpAppView(tool.view)) } : {})
  };
}

/**
 * Where a host finds a tool's view: `_meta.ui.resourceUri`, and the same address under the flat
 * key `ui/resourceUri` that earlier hosts read — what the SDK's `registerAppTool` writes.
 */
export function viewToolMeta(view: McpAppView) {
  return { ui: { resourceUri: view.uri }, "ui/resourceUri": view.uri };
}

function offeredViews(tools: readonly McpTool[]): McpAppView[] {
  const names = [...new Set(tools.flatMap((tool) => (tool.view ? [tool.view] : [])))];

  return names.map(getMcpAppView);
}

/**
 * The hints a tool's behaviour gives (#275). The display name is the tool's own `title`, which every
 * protocol revision this server speaks (2025-11-25 on) reads first, so it is not repeated as
 * `annotations.title`; `idempotentHint` is written only when true, false being its default. Both
 * trims keep the tool list within its budget (#513, `tests/unit/mcpToolListBudget.test.ts`) and
 * tell a client exactly what they told it before.
 */
export function toAnnotations(behavior: McpToolBehavior): ToolAnnotations {
  if (behavior.readOnly) {
    return { readOnlyHint: true, openWorldHint: behavior.openWorld ?? false };
  }

  return {
    readOnlyHint: false,
    destructiveHint: behavior.destructive,
    ...(behavior.idempotent ? { idempotentHint: true } : {}),
    openWorldHint: behavior.openWorld ?? false
  };
}

const SAFE_INTEGER_BOUNDS = { minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER };

/**
 * Drops what a JSON Schema repeats without telling a client anything (#437): the regular
 * expression zod writes beside `"format": "date-time"` (the format already says it, and the
 * expression is ~300 characters a field; a `"date"` has one of ~220), the ±(2^53 − 1) bounds it writes on every integer, and
 * `"minLength": 1` (an id, a name or a text that is sent is not empty, #788; ~5,000 characters).
 * The service still validates every input and result with the full zod schema; only what
 * `tools/list` describes is shorter. Applied after `compactOutputSchema`, whose shape matching
 * reads the full schema.
 */
export function withoutRedundantKeywords(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(withoutRedundantKeywords);
  }

  if (typeof node !== "object" || node === null) {
    return node;
  }

  const entries = Object.entries(node as Record<string, unknown>).filter(([key, value]) => {
    const record = node as Record<string, unknown>;

    if (key === "pattern" && (record.format === "date-time" || record.format === "date")) {
      return false;
    }

    // As a keyword, a number; a property of that name is an object.
    if (key === "minLength" && value === 1) {
      return false;
    }

    if (record.type === "integer" && key in SAFE_INTEGER_BOUNDS) {
      return value !== SAFE_INTEGER_BOUNDS[key as keyof typeof SAFE_INTEGER_BOUNDS];
    }

    return true;
  });

  return Object.fromEntries(entries.map(([key, value]) => [key, withoutRedundantKeywords(value)]));
}

/**
 * An output schema without the `"additionalProperties": false` zod writes on every object of a
 * result (#509): it tells a client only that the server adds no field it does not describe, and it
 * was ~7,000 characters of `tools/list`. Output schemas only — an input schema keeps it, since it
 * tells a client which arguments it may send. Results are still checked against the full zod
 * schema (`executeOperation`); applied after `compactOutputSchema`, whose shape matching reads the
 * full schema.
 */
export function withoutClosedObjects(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(withoutClosedObjects);
  }

  if (typeof node !== "object" || node === null) {
    return node;
  }

  return Object.fromEntries(
    Object.entries(node as Record<string, unknown>)
      .filter(([key, value]) => !(key === "additionalProperties" && value === false))
      .map(([key, value]) => [key, withoutClosedObjects(value)])
  );
}

function withoutDialect(schema: object) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { $schema, ...rest } = schema as Record<string, unknown>;
  return rest;
}
