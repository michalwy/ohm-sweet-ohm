import "server-only";

import type { z } from "zod";

import type { UserActor, WorkspaceActor } from "@/server/access-control/actor";
import type { ScopedConnection } from "@/server/access-control/workspaceScope";
import { resolveApiTokenConnection } from "@/server/api-tokens/apiTokenAccess";
import { readBearerToken } from "@/server/api/bearer";
import { resolveCallActor } from "@/server/api/callWorkspace";
import { getExternalIdentityConfig } from "@/server/auth/identitySource";
import { resolveProviderTokenConnection } from "@/server/auth/providerAccessTokens";
import { protectedResourceMetadataUrl } from "@/server/oauth/oauthValues";
import { errorStatusForCode } from "@/server/api/errorStatus";
import {
  executeOperation,
  type OperationFailure,
  type OperationImplementation
} from "@/server/api/execute";
import { getOperationJsonSchemas } from "@/server/api/operations";
import { readQueryInput } from "@/server/api/queryInput";
import { withBoundedBody } from "@/server/boundedBody";
import { WORKSPACE_HEADER } from "@/server/mcp/workspaceArgument";
import { withRequestOrigin, type RequestOrigin } from "@/server/telemetry/requestOrigin";

/**
 * The REST adapter (#274): turns an operation implementation into a route handler under
 * `/api/v1`. Every endpoint answers JSON; a failure is `{ "error": { code, message, issues?, details? } }`
 * with the status from `errorStatus.ts`, and 401 for a missing or invalid token.
 */

const noStore = { "cache-control": "no-store" };

export function jsonResponse(body: unknown, status = 200, headers: HeadersInit = {}) {
  return Response.json(body, { status, headers: { ...noStore, ...headers } });
}

export function errorResponse({ status, error }: OperationFailure) {
  const headers: HeadersInit = status === 401 ? { "www-authenticate": restChallenge() } : {};

  return jsonResponse({ error }, status, headers);
}

/**
 * The challenge of a 401. In external identity mode it names the REST API's protected resource
 * metadata (RFC 9728 § 5.1), so a client finds the provider from the API's address alone
 * (ADR 0045 § 7); in local mode there is no authorization server for the REST API to name.
 */
function restChallenge() {
  const external = getExternalIdentityConfig();

  return external
    ? `Bearer realm="OhmSweetOhm", resource_metadata="${protectedResourceMetadataUrl(external.publicUrl, "api")}"`
    : 'Bearer realm="OhmSweetOhm"';
}

export const unauthorizedFailure: OperationFailure = {
  status: 401,
  error: {
    code: "unauthorized",
    message:
      "Send a valid personal API token (or, to /api/mcp, a connected app's OAuth access token) as \"Authorization: Bearer <token>\". The token may be missing, malformed, unknown, revoked or expired."
  }
};

/** The same refusal in external identity mode, where only the provider's access tokens are taken. */
const externalUnauthorizedFailure: OperationFailure = {
  status: 401,
  error: {
    code: "unauthorized",
    message:
      "Send a valid access token from this installation's identity provider as \"Authorization: Bearer <token>\". The token may be missing, malformed, expired or not meant for this address."
  }
};

/** The refusal of a request without a usable credential, in this installation's identity mode. */
export function currentUnauthorizedFailure(): OperationFailure {
  return getExternalIdentityConfig() ? externalUnauthorizedFailure : unauthorizedFailure;
}

/**
 * The caller of an API request: a personal API token and the workspaces it reaches (#349). Cookies
 * are never read, and a connected app's OAuth access token is not accepted here (ADR 0031). Nor is
 * a feedback triage token (#537): it is for the feedback tools over MCP only.
 *
 * In external identity mode the only credential is the provider's access token for the REST API
 * (#555, ADR 0045 § 7); the app's own token values are unknown there.
 */
export async function authenticateApiRequest(request: Request): Promise<ScopedConnection | null> {
  const token = readBearerToken(request.headers);

  if (!token) {
    return null;
  }

  if (getExternalIdentityConfig()) {
    return resolveProviderTokenConnection(token, "api");
  }

  const connection = await resolveApiTokenConnection(token);

  return connection?.userActor.feedbackTriageOnly ? null : connection;
}

/**
 * Who runs an operation (#349, ADR 0032 § 3). An operation that acts for the user runs as the
 * token's user and ignores the workspace header. Any other acts in the workspace the
 * `OSO-Workspace` header names — or, without the header, the only one the token reaches; with
 * several, `workspace-required` lists them — and a workspace outside the token's scope is the
 * same `workspace-not-found` as one that does not exist. An archived one of the scope is refused as
 * such (#586).
 */
async function chooseRequestActor(
  request: Request,
  connection: ScopedConnection,
  implementation: OperationImplementation<z.ZodType, z.ZodType>
): Promise<{ ok: true; actor: WorkspaceActor | UserActor } | { ok: false; failure: OperationFailure }> {
  if (implementation.actsIn === "user") {
    return { ok: true, actor: connection.userActor };
  }

  const caller = await resolveCallActor(
    connection,
    request.headers.get(WORKSPACE_HEADER) ?? undefined,
    "header"
  );

  return caller.ok
    ? caller
    : { ok: false, failure: { status: errorStatusForCode(caller.error.code), error: caller.error } };
}

/**
 * What Next.js passes a route handler as its second argument: the dynamic segments of its path,
 * e.g. `{ id }` for `src/app/api/v1/organizations/[id]/route.ts`.
 */
export type RestRouteContext = { params: Promise<Record<string, string | string[] | undefined>> };

/**
 * A route handler for one operation. `GET` reads the input from the query string, every other
 * method from a JSON body (an empty body is `{}`). Path parameters (`/organizations/{id}`, served by
 * a `[id]` route segment) are input fields too, and win over a field of the same name in the query
 * or body (#279).
 */
export function restOperation<TInput extends z.ZodType, TOutput extends z.ZodType>(
  implementation: OperationImplementation<TInput, TOutput>
) {
  const inputJsonSchema = getOperationJsonSchemas(implementation.operation).input;

  async function handle(request: Request, context?: RestRouteContext): Promise<Response> {
    const connection = await authenticateApiRequest(request);

    if (!connection) {
      return errorResponse(currentUnauthorizedFailure());
    }

    const caller = await chooseRequestActor(request, connection, implementation);

    if (!caller.ok) {
      return errorResponse(caller.failure);
    }

    const rawInput = await readRequestInput(request, inputJsonSchema);

    if (!rawInput.ok) {
      return errorResponse(rawInput.failure);
    }

    const pathParams = context ? await context.params : {};
    const input = isPlainObject(rawInput.input)
      ? { ...rawInput.input, ...pathParams }
      : rawInput.input;

    const result = await executeOperation(caller.actor, implementation, input);

    return result.ok ? jsonResponse(result.data) : errorResponse(result);
  }

  const origin: RequestOrigin = { surface: "api", route: () => endpointRoute(implementation.operation.name) };

  return (request: Request, context?: RestRouteContext) =>
    withRequestOrigin(origin, () => handle(request, context));
}

/** An operation's route as a pattern, for telemetry. The list of endpoints is large, so it is loaded only then. */
async function endpointRoute(operationName: string): Promise<string> {
  const { REST_API_BASE_PATH, restEndpoints } = await import("@/server/api/restEndpoints");
  const path = restEndpoints.find(({ operation }) => operation.name === operationName)?.path ?? "/[...path]";

  return `${REST_API_BASE_PATH}${path.replaceAll("{", "[").replaceAll("}", "]")}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The most the body of a request may be: what an MCP call may be without files (`mcp/requestBody.ts`). */
export const REST_BODY_MAX_BYTES = 4 * 1024 * 1024;

const bodyTooLargeFailure: OperationFailure = {
  status: 413,
  error: {
    code: "body-too-large",
    message: "The request body can be at most 4 MiB. Nothing was done. Send the records in several requests."
  }
};

async function readRequestInput(
  request: Request,
  inputJsonSchema: z.core.JSONSchema.BaseSchema
): Promise<{ ok: true; input: unknown } | { ok: false; failure: OperationFailure }> {
  if (request.method === "GET" || request.method === "HEAD") {
    return { ok: true, input: readQueryInput(new URL(request.url).searchParams, inputJsonSchema) };
  }

  const read = await withBoundedBody(request, REST_BODY_MAX_BYTES);

  if (!read) {
    return { ok: false, failure: bodyTooLargeFailure };
  }

  const text = await read.text();

  if (text.trim() === "") {
    return { ok: true, input: {} };
  }

  try {
    return { ok: true, input: JSON.parse(text) };
  } catch {
    return {
      ok: false,
      failure: {
        status: 400,
        error: { code: "invalid-json", message: "The request body is not valid JSON." }
      }
    };
  }
}

/** The answer for any path or method under `/api/v1` that is not an endpoint. */
export function endpointNotFoundResponse() {
  return errorResponse({
    status: 404,
    error: {
      code: "endpoint-not-found",
      message: "There is no such endpoint. The endpoints are listed in /api/v1/openapi.json."
    }
  });
}
