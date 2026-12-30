import assert from "node:assert/strict";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { auth } from "../../src/server/auth/auth";
import { createPart, deletePart, updatePart } from "../../src/server/parts/createPart";
import { getPartsListPageForWorkspace } from "../../src/server/parts/listActions";
import type { PartsListPageInput } from "../../src/server/parts/getParts";
import {
  ensureDefaultUnitsForWorkspace,
  getDefaultPartUnitId
} from "../../src/server/units/defaultUnits";
import { bearer, createApiTestWorkspace, createTestToken, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";

/** The fields of the part dialog; a list is a field sent once for each of its values. */
type DialogFields = Record<string, string | string[]>;

/**
 * A workspace whose owner uses the parts screen (its server actions, with a session), the REST API
 * and MCP: for a part field that all three must treat alike (#628). A test file that uses it imports
 * `isolation/nextRuntime` before anything else.
 */
export async function createPartScreenFixture(label: string) {
  const { workspace, owner: placeholder } = await createApiTestWorkspace(label);
  const cookie = await signUpAsMemberLike(placeholder.id, workspace.id);

  await ensureDefaultUnitsForWorkspace(prisma, workspace.id);

  const unitId = await getDefaultPartUnitId(prisma, workspace.id);
  assert.ok(unitId);

  const { value: token } = await createTestToken(placeholder.id, workspace.id, { access: "read-write" });

  /** The part dialog's submit, for a new part or a changed one; it always sends these fields. */
  function dialogForm(catalogNumber: string, fields: DialogFields) {
    const data = new FormData();
    const values: DialogFields = { workspaceSlug: workspace.slug, catalogNumber, manufacturerName: "Acme", unitId: unitId!, ...fields };

    for (const [name, value] of Object.entries(values)) {
      for (const entry of [value].flat()) {
        data.append(name, entry);
      }
    }

    return data;
  }

  return {
    workspace,
    token,
    unitId,
    /** Saves the part dialog for a new part. */
    screenCreate: (catalogNumber: string, fields: DialogFields = {}) =>
      runInRequest(cookie, () => createPart(dialogForm(catalogNumber, fields))),
    /** Saves the part dialog for an existing part. */
    screenUpdate: (part: { id: string; catalogNumber: string }, fields: DialogFields) =>
      runInRequest(cookie, () => updatePart(dialogForm(part.catalogNumber, { id: part.id, ...fields }))),
    /** Confirms the parts list's Delete. */
    screenDelete(part: { id: string }) {
      const data = new FormData();

      data.set("workspaceSlug", workspace.slug);
      data.set("id", part.id);

      return runInRequest(cookie, () => deletePart(data));
    },
    /** Runs another server action as the person on the screen. */
    asScreenUser: <T>(action: () => Promise<T>) => runInRequest(cookie, action),
    /** The parts list's page, as the screen reads it. */
    async screenList(input: PartsListPageInput = {}) {
      const result = await runInRequest(cookie, () =>
        getPartsListPageForWorkspace({ workspaceSlug: workspace.slug, ...input })
      );
      assert.ok(result.ok);
      return result.page;
    }
  };
}

/** Gives a person with a session the same roles in the workspace; returns their session cookie. */
async function signUpAsMemberLike(userId: string, workspaceId: string) {
  process.env.OSO_AUTH_ALLOW_SIGN_UP = "1";
  const email = `part-screen-${uniqueSuffix()}@example.test`;
  const password = "correct horse battery staple";
  const { user } = await auth.api.signUpEmail({ body: { name: "Part screen", email, password } });
  const roles = await prisma.workspaceMemberRole.findMany({
    where: { workspaceMember: { userId, workspaceId } },
    select: { roleId: true }
  });

  await prisma.workspaceMember.create({
    data: { userId: user.id, workspaceId, roles: { create: roles } }
  });

  const signedIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });

  return (signedIn.headers.get("set-cookie") ?? "").split(";")[0];
}

export function partRequest(path: string, token: string, method = "GET", body?: unknown) {
  return new Request(`http://localhost/api/v1${path}`, {
    method,
    headers: { ...bearer(token), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

export function withId(id: string) {
  return { params: Promise.resolve({ id }) };
}

/** Runs MCP tool calls with the token; a tool's error is returned as its code. */
export async function withMcp<T>(
  token: string,
  run: (call: (name: string, args: Record<string, unknown>) => Promise<{ data?: unknown; error?: string }>) => Promise<T>
) {
  const client = new Client({ name: "oso-part-screen-test", version: "1.0.0" });

  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(token) },
      fetch: async (input, init) => mcpPost(new Request(input, init))
    })
  );

  try {
    return await run(async (name, args) => {
      const result = await client.callTool({ name, arguments: args });

      if (!result.isError) {
        return { data: result.structuredContent };
      }

      const [content] = result.content as Array<{ text: string }>;
      return { error: (JSON.parse(content.text) as { error: { code: string } }).error.code };
    });
  } finally {
    await client.close();
  }
}
