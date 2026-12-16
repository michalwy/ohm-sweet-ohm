import "server-only";

import {
  ProtocolError,
  ProtocolErrorCode,
  Server,
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler,
  isLegacyRequest,
  type CallToolResult,
  type McpRequestContext,
  type Tool,
  type ToolAnnotations
} from "@modelcontextprotocol/server";

import type { WorkspaceActor } from "@/server/access-control/actor";
import { executeOperation } from "@/server/api/execute";
import { getOperationJsonSchemas } from "@/server/api/operations";
import { readBearerToken } from "@/server/api/bearer";
import { jsonResponse, unauthorizedFailure } from "@/server/api/rest";
import { resolveWorkspaceActor } from "@/server/auth/currentActor";
import { getOAuthBaseUrl, isOAuthAccessToken } from "@/server/oauth/oauthServer";
import { oauthUrls } from "@/server/oauth/oauthValues";
import { isInstanceAdmin } from "@/server/admin/instanceAdmin";
import { getAppVersion } from "@/lib/version";
import { adminMcpTools, mcpTools, type McpTool, type McpToolBehavior } from "@/server/mcp/tools";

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
 * SDK sees it, and served by a fresh server bound to that token's actor. No MCP session id and no
 * stream that outlives a request. Nothing outlives a request, so a revoked token or a lost role
 * takes effect on the next call, and the app needs no session store.
 */

const SERVER_INFO = { name: "ohm-sweet-ohm", title: "OhmSweetOhm" };

const INSTRUCTIONS =
  "OhmSweetOhm manages a home electronics workshop: parts, stock in storage locations, suppliers, purchase orders, designs and builds. You act as the token's user, in the one workspace the token is bound to; call whoami to see which, and which permissions you hold. A tool needing a permission you lack returns a permission-denied error.";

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

  const actor = await authenticateMcpRequest(request);

  if (!actor) {
    return mcpUnauthorizedResponse(readBearerToken(request.headers) !== null);
  }

  // The admin tools (#324) are offered to an instance administrator only; each checks it again.
  const offered = (await isInstanceAdmin(actor.user.id)) ? [...tools, ...adminTools] : tools;
  const caller: McpCaller = { actor, tools: offered };

  if (await isLegacyRequest(request)) {
    return serveLegacyRequest(request, caller);
  }

  // `authInfo` only carries the caller to the factory; no handler reads its token fields.
  return modernHandler.fetch(request, {
    authInfo: { token: "", clientId: "", scopes: [], extra: { [CALLER]: caller } }
  });
}

/** Who a request was authenticated as, and the tools offered to them: what the factory needs. */
type McpCaller = { actor: WorkspaceActor; tools: readonly McpTool[] };

const CALLER = "ohmSweetOhmCaller";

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

    return createMcpServer(caller.actor, caller.tools);
  },
  { legacy: "reject" }
);

/**
 * The 2025-era revisions, exactly as before #346: a stateless transport that answers each POST
 * with one plain JSON body. Kept in place of the SDK entry's own stateless fallback, which would
 * answer the same request as an event stream (ADR 0032 § 2 allows either).
 */
async function serveLegacyRequest(request: Request, { actor, tools }: McpCaller) {
  const server = createMcpServer(actor, tools);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  });

  await server.connect(transport);

  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}

/**
 * The actor for an MCP request: a personal API token (#273) or, from a connected app such as a
 * claude.ai custom connector, an OAuth access token (#322) — both through `resolveWorkspaceActor`.
 * Cookies are never read.
 */
async function authenticateMcpRequest(request: Request): Promise<WorkspaceActor | null> {
  const token = readBearerToken(request.headers);

  if (!token) {
    return null;
  }

  return resolveWorkspaceActor({ kind: isOAuthAccessToken(token) ? "oauth" : "token", token });
}

/**
 * 401 with the challenge an OAuth client needs to discover the authorization server from the MCP
 * URL alone (RFC 9728 § 5.1): `resource_metadata` names the protected-resource metadata.
 */
export function mcpUnauthorizedResponse(tokenPresented: boolean) {
  const metadataUrl = oauthUrls(getOAuthBaseUrl()).protectedResourceMetadata;
  const challenge = [
    'Bearer realm="OhmSweetOhm"',
    `resource_metadata="${metadataUrl}"`,
    ...(tokenPresented ? ['error="invalid_token"'] : [])
  ].join(", ");

  return jsonResponse({ error: unauthorizedFailure.error }, 401, {
    "www-authenticate": challenge,
    "access-control-expose-headers": "WWW-Authenticate"
  });
}

/** An MCP server whose tools all run as `actor`. */
export function createMcpServer(actor: WorkspaceActor, tools: readonly McpTool[]) {
  const server = new Server(
    // The app's real version (#346): "dev" outside a release.
    { ...SERVER_INFO, version: getAppVersion() },
    {
      capabilities: { tools: {} },
      instructions: INSTRUCTIONS,
      // The tool list differs per caller (an instance administrator is offered more tools), so on
      // revision 2026-07-28 it is declared private: no shared cache may store it (ADR 0032 § 2).
      cacheHints: { "tools/list": { ttlMs: 0, cacheScope: "private" } }
    }
  );
  const toolsByName = new Map(tools.map((tool) => [tool.implementation.operation.name, tool]));

  server.setRequestHandler("tools/list", async () => ({
    tools: tools.map(describeTool)
  }));

  server.setRequestHandler("tools/call", async (request): Promise<CallToolResult> => {
    const tool = toolsByName.get(request.params.name);

    if (!tool) {
      // The SDK's first generation prefixed every protocol error's message with "MCP error <code>: ";
      // the second does not. The prefix is kept, so that the error a client sees is unchanged (#345).
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `MCP error ${ProtocolErrorCode.InvalidParams}: Unknown tool: ${request.params.name}`
      );
    }

    const result = await executeOperation(
      actor,
      tool.implementation,
      request.params.arguments ?? {}
    );

    if (!result.ok) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: result.error }) }]
      };
    }

    const data = result.data as Record<string, unknown>;

    return {
      content: [{ type: "text", text: JSON.stringify(data) }],
      structuredContent: data
    };
  });

  return server;
}

function describeTool(tool: McpTool): Tool {
  const { operation } = tool.implementation;
  const schemas = getOperationJsonSchemas(operation);
  const description = operation.permission
    ? `${operation.description} Requires the ${operation.permission} permission.`
    : operation.description;

  return {
    name: operation.name,
    title: tool.title,
    description,
    inputSchema: withoutDialect(schemas.input) as Tool["inputSchema"],
    outputSchema: withoutDialect(schemas.output) as Tool["outputSchema"],
    annotations: toAnnotations(tool.title, tool.behavior)
  };
}

export function toAnnotations(title: string, behavior: McpToolBehavior): ToolAnnotations {
  if (behavior.readOnly) {
    return { title, readOnlyHint: true, openWorldHint: behavior.openWorld ?? false };
  }

  return {
    title,
    readOnlyHint: false,
    destructiveHint: behavior.destructive,
    idempotentHint: behavior.idempotent ?? false,
    openWorldHint: behavior.openWorld ?? false
  };
}

function withoutDialect(schema: object) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { $schema, ...rest } = schema as Record<string, unknown>;
  return rest;
}
