// Before any module that loads Next.js: server actions need its request scope (isolation/requestScope.ts).
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { before, describe, test } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { REST_API_BASE_PATH, restEndpoints, type RestEndpoint } from "../../src/server/api/restEndpoints";
import { prisma } from "./ownerPrisma";
import { adminMcpTools, mcpTools, type McpTool } from "../../src/server/mcp/tools";
import { WORKSPACE_ARGUMENT, WORKSPACE_HEADER } from "../../src/server/mcp/workspaceArgument";
import { scanServerActions, sourceFiles } from "../support/serverActionScan";
import { bearer } from "./apiFixtures";
import { actionIsolation, type ActionProbe } from "./isolation/actionProbes";
import {
  createIsolationSide,
  oauthEndpoints,
  type IsolationSide,
  type WorkspaceIds
} from "./isolation/fixture";
import {
  REFERENCE_REFUSALS,
  operationIsolation,
  type ProbeContext,
  type ProbeSpec
} from "./isolation/operationProbes";
import { runInRequest } from "./isolation/requestScope";
import {
  CHILD_TABLE_NAMES,
  TABLES_WITHOUT_WORKSPACE_ROWS,
  allTables,
  findSecrets,
  readWorkspaceRows,
  tablesWithWorkspaceId,
  workspaceSecrets,
  type WorkspaceRows
} from "./isolation/snapshot";

/**
 * Workspace isolation (#551): the first person — owner of workspace A, member of nothing else —
 * never reads, lists, changes or deletes anything of workspace B, whatever credential they use
 * (a personal API token, a connected app, the browser session) and whatever identifiers they name.
 * The probes, and how each is judged, are in `isolation/operationProbes.ts`; how to add one for a
 * new path is in `docs/agents/isolation-tests.md` § *Workspace isolation*.
 */

// In-app feedback is off by default (#546); the suite probes it switched on, where it reaches the most.
process.env.OSO_FEEDBACK_ENABLED = "1";

const allTools: readonly McpTool[] = [...mcpTools, ...adminMcpTools];
const toolByName = new Map(allTools.map((tool) => [tool.implementation.operation.name, tool]));

type World = {
  a: IsolationSide;
  b: IsolationSide;
  secrets: string[];
  rowsOfB: WorkspaceRows;
};

let world: World;

/** What a call answered, normalized over MCP, REST and server actions. */
type Outcome = { ok: boolean; code?: string; body: unknown };

type Variant = { label: string; input: Record<string, unknown>; namesB: boolean };

let freshCounter = 0;

function fresh(label: string) {
  freshCounter += 1;

  return `${label} iso${freshCounter}${randomBytes(2).toString("hex")}`;
}

function contextFor(pick: (key: keyof WorkspaceIds) => IsolationSide): ProbeContext {
  return { id: (key) => pick(key).ids[key], fresh };
}

/**
 * The variants of a probe: every identifier from B, then (with more than one) each identifier alone
 * from B; a probe that names no identifier runs once in A.
 */
function variantsOf(spec: ProbeSpec, a: IsolationSide, b: IsolationSide): Variant[] {
  const keys = new Set<keyof WorkspaceIds>();

  spec.input({ id: (key) => (keys.add(key), a.ids[key]), fresh: (label) => label });

  if (keys.size === 0) {
    return [{ label: "names nothing", input: spec.input(contextFor(() => a)), namesB: false }];
  }

  const variants: Variant[] = [
    { label: "every identifier from B", input: spec.input(contextFor(() => b)), namesB: true }
  ];

  if (keys.size > 1) {
    for (const key of keys) {
      variants.push({
        label: `${key} from B`,
        input: spec.input(contextFor((asked) => (asked === key ? b : a))),
        namesB: true
      });
    }
  }

  return variants;
}

const REFUSAL = /(^|-)not-found$|^permission-denied$/;

/**
 * An answer without the ids that its "not found" results repeat from the call (`notFoundResults`).
 * A result is `{ id, ok: false, error }` with the generic not-found error and no other field: one
 * that says anything more about the part keeps its id, and so fails the check. Over MCP the answer
 * comes twice, as an object and as its text; both are treated alike.
 */
function withoutNotFoundIds(body: unknown, sentIds: unknown): unknown {
  const sent = new Set(sentIds as string[]);
  const refusal = JSON.stringify({ code: "part-not-found", message: "The operation failed: part not found." });
  const strip = (answer: { results: Array<{ id: string; ok: boolean; error?: unknown }> }) => ({
    ...answer,
    results: answer.results.map((result) =>
      sent.has(result.id) &&
      Object.keys(result).sort().join() === "error,id,ok" &&
      result.ok === false &&
      JSON.stringify(result.error) === refusal
        ? { ok: result.ok, error: result.error }
        : result
    )
  });
  const answer = body as Partial<{
    results: Array<{ id: string; ok: boolean }>;
    structuredContent: { results: Array<{ id: string; ok: boolean }> };
    content: Array<{ type: string; text: string }>;
  }>;

  if (answer.results) {
    return strip({ ...answer, results: answer.results });
  }

  if (answer.structuredContent && answer.content) {
    return {
      ...answer,
      structuredContent: strip(answer.structuredContent),
      content: answer.content.map((block) => ({ ...block, text: strip(JSON.parse(block.text)) }))
    };
  }

  return body;
}

/** The problems of one answer: B's identifiers in it, or a refusal that did not reach the lookup. */
function judge(where: string, spec: ProbeSpec, variant: Variant, outcome: Outcome): string[] {
  const problems: string[] = [];
  const body = spec.notFoundResults ? withoutNotFoundIds(outcome.body, variant.input.ids) : outcome.body;
  const leaked = findSecrets(body, world.secrets);

  if (leaked.length > 0) {
    problems.push(
      `${where} [${variant.label}] answered with ${leaked.length} identifier(s) of workspace B: ${leaked.join(", ")}`
    );
  }

  if (!outcome.ok) {
    const code = outcome.code ?? "(no code)";

    if (variant.namesB) {
      if (!REFUSAL.test(code) && !REFERENCE_REFUSALS.has(code) && !(spec.refusals && code in spec.refusals)) {
        problems.push(
          `${where} [${variant.label}] was refused with ${code}, not as not found or permission denied`
        );
      }
    } else if (code === "invalid-input" || code === "internal-error" || code === "(no code)") {
      problems.push(`${where} [${variant.label}] failed with ${code}: the probe is broken`);
    }
  }

  return problems;
}

// --- MCP ----------------------------------------------------------------------------------------

async function connectMcp(token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(oauthEndpoints.resource), {
    requestInit: { headers: bearer(token) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-isolation-test", version: "1.0.0" });

  await client.connect(transport);

  return client;
}

function errorCodeOf(content: unknown): string | undefined {
  const [first] = (content ?? []) as { type?: string; text?: string }[];

  try {
    return (JSON.parse(first?.text ?? "") as { error?: { code?: string } }).error?.code;
  } catch {
    return undefined;
  }
}

async function callMcp(client: Client, name: string, args: Record<string, unknown>): Promise<Outcome> {
  try {
    const result = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      structuredContent?: unknown;
      content?: unknown;
    };

    return result.isError
      ? { ok: false, code: errorCodeOf(result.content), body: result }
      : { ok: true, body: result };
  } catch (error) {
    // A tool the caller is not offered (the administrator's) is a protocol error, not a result.
    const code = (error as { code?: unknown }).code;

    return {
      ok: false,
      code: code === -32602 ? "tool-not-found" : `mcp-error-${String(code)}`,
      body: String(error)
    };
  }
}

async function sweepMcp(token: string, credential: string): Promise<string[]> {
  const { a, b } = world;
  const client = await connectMcp(token);
  const problems: string[] = [];

  try {
    for (const tool of allTools) {
      const name = tool.implementation.operation.name;
      const isolation = operationIsolation[name];
      const inWorkspace = tool.implementation.actsIn === "workspace";
      const withWorkspace = (input: Record<string, unknown>, slug: string) =>
        inWorkspace ? { ...input, [WORKSPACE_ARGUMENT]: slug } : input;

      for (const spec of isolation?.probes ?? []) {
        for (const variant of variantsOf(spec, a, b)) {
          const outcome = await callMcp(client, name, withWorkspace(variant.input, a.ids.workspaceSlug));

          problems.push(...judge(`MCP ${name} (${credential})`, adjustForMcp(name, spec), variant, outcome));
        }
      }

      if (inWorkspace && isolation) {
        // Naming workspace B itself: refused before anything runs.
        const input = isolation.probes[0].input(contextFor(() => a));
        const outcome = await callMcp(client, name, withWorkspace(input, b.ids.workspaceSlug));

        if (outcome.ok || outcome.code !== "workspace-not-found") {
          problems.push(
            `MCP ${name} (${credential}) in workspace B answered ${outcome.code ?? "ok"}, not workspace-not-found`
          );
        }

        problems.push(
          ...findSecrets(outcome.body, world.secrets).map((secret) => `MCP ${name} in B leaked ${secret}`)
        );
      }
    }
  } finally {
    await client.close();
  }

  return problems;
}

/** The administrator's tools are not offered to anyone else over MCP: an unknown tool is a refusal. */
function adjustForMcp(name: string, spec: ProbeSpec): ProbeSpec {
  return name.startsWith("admin_")
    ? { ...spec, refusals: { ...spec.refusals, "tool-not-found": "not offered to a member" } }
    : spec;
}

// --- REST ---------------------------------------------------------------------------------------

type RouteHandler = (
  request: Request,
  context: { params: Promise<Record<string, string>> }
) => Promise<Response>;

async function routeHandler(endpoint: RestEndpoint): Promise<RouteHandler> {
  const folder = endpoint.path.replace(/\{(\w+)\}/g, "[$1]");
  const routeModule = (await import(`../../src/app/api/v1${folder}/route`)) as Record<string, RouteHandler>;
  const handler = routeModule[endpoint.method.toUpperCase()];

  assert.ok(handler, `${endpoint.method} ${endpoint.path} has no handler`);

  return handler;
}

async function callRest(
  endpoint: RestEndpoint,
  token: string,
  workspaceSlug: string,
  input: Record<string, unknown>
): Promise<Outcome> {
  const handler = await routeHandler(endpoint);
  const params: Record<string, string> = {};
  const rest = { ...input };
  const path = endpoint.path.replace(/\{(\w+)\}/g, (_match, name: string) => {
    params[name] = String(rest[name]);
    delete rest[name];
    return encodeURIComponent(params[name]);
  });
  const url = new URL(`http://localhost${REST_API_BASE_PATH}${path}`);
  const headers: Record<string, string> = {
    ...(bearer(token) as Record<string, string>),
    ...(endpoint.actsFor === "user" ? {} : { [WORKSPACE_HEADER]: workspaceSlug })
  };
  let body: string | undefined;

  if (endpoint.method === "get") {
    for (const [key, value] of Object.entries(rest)) {
      url.searchParams.set(key, typeof value === "string" ? value : JSON.stringify(value));
    }
  } else {
    headers["content-type"] = "application/json";
    body = JSON.stringify(rest);
  }

  const response = await handler(new Request(url, { method: endpoint.method.toUpperCase(), headers, body }), {
    params: Promise.resolve(params)
  });
  const answer = (await response.json()) as { error?: { code?: string } };

  return response.ok ? { ok: true, body: answer } : { ok: false, code: answer.error?.code, body: answer };
}

async function sweepRest(token: string): Promise<string[]> {
  const { a, b } = world;
  const problems: string[] = [];

  for (const endpoint of restEndpoints) {
    const name = endpoint.operation.name;
    const isolation = operationIsolation[name];
    const where = `REST ${endpoint.method.toUpperCase()} ${endpoint.path}`;

    for (const spec of isolation?.probes ?? []) {
      for (const variant of variantsOf(spec, a, b)) {
        problems.push(
          ...judge(where, spec, variant, await callRest(endpoint, token, a.ids.workspaceSlug, variant.input))
        );
      }
    }

    if (endpoint.actsFor !== "user" && isolation) {
      const outcome = await callRest(
        endpoint,
        token,
        b.ids.workspaceSlug,
        isolation.probes[0].input(contextFor(() => a))
      );

      if (outcome.ok || outcome.code !== "workspace-not-found") {
        problems.push(
          `${where} with workspace B in the header answered ${outcome.code ?? "ok"}, not workspace-not-found`
        );
      }
    }
  }

  return problems;
}

// --- Server actions -----------------------------------------------------------------------------

/** What a server action answered: its `{ ok, error }` result, a thrown error, or a redirect. */
async function callAction(probe: ActionProbe, args: unknown[]): Promise<Outcome> {
  try {
    const result = await runInRequest(world.a.sessionCookie, () => probe.action(...args));

    if (result !== null && typeof result === "object" && "ok" in result) {
      const { ok, error, reason } = result as { ok: unknown; error?: unknown; reason?: unknown };

      return ok
        ? { ok: true, body: result }
        : { ok: false, code: String(error ?? reason ?? "(no code)"), body: result };
    }

    return { ok: true, body: result ?? null };
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;

    if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) {
      return { ok: false, code: `redirect ${digest.split(";")[2]}`, body: digest };
    }

    return { ok: false, code: error instanceof Error ? error.message : String(error), body: String(error) };
  }
}

async function sweepActions(): Promise<string[]> {
  const { a, b } = world;
  const problems: string[] = [];

  for (const [file, actions] of Object.entries(actionIsolation)) {
    for (const [name, isolation] of Object.entries(actions)) {
      if ("excluded" in isolation) continue;

      const where = `action ${file.replace("src/server/", "")}#${name}`;

      for (const probe of isolation.probes) {
        const spec: ProbeSpec = {
          input: (context) => ({ args: probe.args(context, a.ids.workspaceSlug) }),
          refusals: probe.refusals
        };

        for (const variant of variantsOf(spec, a, b)) {
          if (!variant.namesB && probe.notInOwnWorkspace) continue;

          const outcome = await callAction(probe, variant.input.args as unknown[]);

          problems.push(...judge(where, spec, variant, outcome));
        }

        if (probe.workspace !== "none") {
          // Naming workspace B by its slug, with the first workspace's identifiers.
          const outcome = await callAction(
            probe,
            probe.args(
              contextFor(() => a),
              b.ids.workspaceSlug
            )
          );

          if (outcome.ok && !probe.otherWorkspace) {
            problems.push(`${where} with workspace B's slug was not refused`);
          }

          problems.push(
            ...findSecrets(outcome.body, world.secrets).map((secret) => `${where} in B leaked ${secret}`)
          );
        }
      }
    }
  }

  return problems;
}

/**
 * The route handlers outside `/api/v1` and why the sweeps above cover them or they take no
 * workspace. Every `route.ts` under `src/app/api` is either a REST endpoint of `restEndpoints`
 * (swept above) or listed here.
 */
const ROUTES_OUTSIDE_THE_REST_API: Record<string, string> = {
  "src/app/api/mcp/route.ts":
    "The MCP server: every tool is swept above, with an API token and with a connected app.",
  "src/app/api/auth/[...all]/route.ts":
    "Better Auth (sign-up, sign-in, sign-out, the session): it acts on the person's account, never on a workspace.",
  "src/app/api/feedback/route.ts":
    "Sends in-app feedback, instance-wide by design (#325); the workspace slug it may name is kept only for a member, as submitFeedbackAction's probe checks (the same submitFeedback).",
  "src/app/api/version/route.ts":
    "Which build answers (#676): needs no sign-in, reads nothing, answers the build's random id only.",
  "src/app/api/health/live/route.ts":
    "A liveness probe (#550): needs no sign-in, reads nothing, answers a status only.",
  "src/app/api/health/ready/route.ts":
    "A readiness probe (#550): needs no sign-in, checks the database and schema, answers a status only.",
  "src/app/api/plugin/route.ts":
    "Downloads the instance's Claude plugin (#350): the same file for every signed-in person, no workspace data.",
  "src/app/api/oauth/authorize/route.ts":
    "OAuth sign-in for a connected app: the person chooses their own workspaces on the consent screen (oauth-workspace-scope.test.ts).",
  "src/app/api/oauth/register/route.ts": "OAuth client registration: instance-wide, no workspace data.",
  "src/app/api/oauth/token/route.ts":
    "Issues and refreshes a connected app's tokens, for the workspaces of its grant (oauth-workspace-scope.test.ts).",
  "src/app/api/oauth/revoke/route.ts": "Revokes a connected app's own token; no workspace data.",
  "src/app/api/v1/openapi.json/route.ts": "The public OpenAPI document; no workspace data.",
  "src/app/api/v1/[...path]/route.ts": "The JSON 404 for any other path under /api/v1."
};

// --- The suite ----------------------------------------------------------------------------------

describe("workspace isolation (#551)", () => {
  before(async () => {
    // A flagged administrator exists, so neither person is one by being the oldest account (#444).
    await prisma.user.create({
      data: {
        email: `isolation-admin-${randomBytes(4).toString("hex")}@example.test`,
        name: "Isolation administrator",
        emailVerified: true,
        isInstanceAdmin: true
      }
    });

    const a = await createIsolationSide("alpha");
    const b = await createIsolationSide("beta", { supplierRecords: true });
    const secrets = await workspaceSecrets(b.ids.workspaceId, b.ids.userId, [
      b.ids.workspaceSlug,
      b.ids.userEmail,
      b.marker,
      b.manualRate
    ]);

    world = { a, b, secrets, rowsOfB: await readWorkspaceRows(b.ids.workspaceId, b.ids.userId) };
  });

  describe("completeness", () => {
    test("every MCP tool, and so every REST endpoint, has isolation probes", () => {
      const tools = allTools.map((tool) => tool.implementation.operation.name);
      const missing = tools.filter((name) => !operationIsolation[name]?.probes.length);
      const stale = Object.keys(operationIsolation).filter((name) => !toolByName.has(name));
      const restWithoutTool = restEndpoints
        .filter((endpoint) => !toolByName.has(endpoint.operation.name))
        .map((endpoint) => `${endpoint.method} ${endpoint.path}`);

      assert.deepEqual(missing, [], "tools without an isolation entry in isolation/operationProbes.ts");
      assert.deepEqual(stale, [], "isolation entries for tools that no longer exist");
      assert.deepEqual(restWithoutTool, [], "REST endpoints whose operation has no tool, so no probe");
    });

    test("every server action has isolation probes or a reason it has none", () => {
      const { actions } = scanServerActions();
      const missing = [...actions].flatMap(([file, names]) =>
        names.filter((name) => !actionIsolation[file]?.[name]).map((name) => `${file}#${name}`)
      );
      const stale = Object.entries(actionIsolation).flatMap(([file, entries]) =>
        Object.keys(entries)
          .filter((name) => !(actions.get(file) ?? []).includes(name))
          .map((name) => `${file}#${name}`)
      );
      const unreasoned = Object.entries(actionIsolation).flatMap(([file, entries]) =>
        Object.entries(entries)
          .filter(([, entry]) => ("excluded" in entry ? !entry.excluded.trim() : entry.probes.length === 0))
          .map(([name]) => `${file}#${name}`)
      );

      assert.deepEqual(missing, [], "server actions without an entry in isolation/actionProbes.ts");
      assert.deepEqual(stale, [], "entries for server actions that no longer exist");
      assert.deepEqual(unreasoned, [], "entries with neither probes nor a reason");
    });

    test("every route handler is a swept REST endpoint or listed with a reason", () => {
      const endpointRoutes = new Set(
        restEndpoints.map(
          (endpoint) => `src/app/api/v1${endpoint.path.replace(/\{(\w+)\}/g, "[$1]")}/route.ts`
        )
      );
      const routes = sourceFiles("src/app/api")
        .map((file) => file.split(path.sep).join("/"))
        .filter((file) => file.endsWith("/route.ts"));
      const unlisted = routes.filter(
        (file) => !endpointRoutes.has(file) && !ROUTES_OUTSIDE_THE_REST_API[file]
      );
      const stale = Object.keys(ROUTES_OUTSIDE_THE_REST_API).filter((file) => !routes.includes(file));

      assert.deepEqual(
        unlisted,
        [],
        "route handlers neither swept nor listed in ROUTES_OUTSIDE_THE_REST_API"
      );
      assert.deepEqual(stale, []);
    });

    test("the row comparison covers every table", async () => {
      const withWorkspaceId = new Set(await tablesWithWorkspaceId());
      const uncovered = (await allTables()).filter(
        (table) =>
          !withWorkspaceId.has(table) &&
          !CHILD_TABLE_NAMES.includes(table) &&
          !(table in TABLES_WITHOUT_WORKSPACE_ROWS)
      );

      assert.deepEqual(uncovered, [], "tables neither compared nor listed in isolation/snapshot.ts");
    });

    test("the fixture gives workspace B a row in every table it compares", () => {
      const empty = Object.entries(world.rowsOfB)
        .filter(([, rows]) => rows.length === 0)
        .map(([table]) => table);

      assert.deepEqual(empty.sort(), [...EMPTY_TABLES_OF_B].sort());
    });
  });

  describe("sweeps", () => {
    test("MCP with a personal API token", async () => {
      assert.deepEqual(await sweepMcp(world.a.apiToken, "API token"), []);
    });

    test("MCP with a connected app", async () => {
      assert.deepEqual(await sweepMcp(world.a.oauthToken, "connected app"), []);
    });

    test("REST with a personal API token", async () => {
      assert.deepEqual(await sweepRest(world.a.apiToken), []);
    });

    test("server actions with the browser session", async () => {
      assert.deepEqual(await sweepActions(), []);
    });
  });

  describe("by design", () => {
    test("supplier credentials are the workspace's own", async () => {
      const client = await connectMcp(world.a.apiToken);

      try {
        const outcome = await callMcp(client, "get_supplier_integrations", {
          [WORKSPACE_ARGUMENT]: world.a.ids.workspaceSlug
        });
        const { suppliers } = (
          outcome.body as { structuredContent: { suppliers: { configured: boolean }[] } }
        ).structuredContent;

        assert.ok(outcome.ok, JSON.stringify(outcome.body));
        // Workspace B has DigiKey and TME credentials; A has none.
        assert.deepEqual(
          suppliers.map((supplier) => supplier.configured),
          [false, false]
        );
      } finally {
        await client.close();
      }
    });

    test("a manual exchange rate is the workspace's own", async () => {
      const client = await connectMcp(world.a.apiToken);

      try {
        const outcome = await callMcp(client, "get_exchange_rate", {
          from: "USD",
          to: "EUR",
          date: "2026-06-01",
          [WORKSPACE_ARGUMENT]: world.a.ids.workspaceSlug
        });
        const rate = (outcome.body as { structuredContent: { rate: string } }).structuredContent.rate;

        assert.equal(Number(rate), Number(world.a.manualRate));
      } finally {
        await client.close();
      }
    });
  });

  describe("afterwards", () => {
    test("workspace B's rows are exactly as before", async () => {
      const after = await readWorkspaceRows(world.b.ids.workspaceId, world.b.ids.userId);
      const changed = Object.keys(world.rowsOfB).filter(
        (table) => JSON.stringify(after[table]) !== JSON.stringify(world.rowsOfB[table])
      );

      assert.deepEqual(changed, [], "tables of workspace B that changed");
    });

    test("no row of workspace A holds an identifier of workspace B", async () => {
      const rowsOfA = await readWorkspaceRows(world.a.ids.workspaceId, world.a.ids.userId);
      const found = Object.entries(rowsOfA).flatMap(([table, rows]) =>
        rows.flatMap((row) => findSecrets(row, world.secrets).map((secret) => `${table}: ${secret}`))
      );

      assert.deepEqual(found, []);
    });
  });
});

/** Tables the fixture leaves empty in workspace B, with why. */
const EMPTY_TABLES_OF_B: readonly string[] = [
  "OAuthAuthorizationCode" // used up when the connected app exchanged it for its token
];
