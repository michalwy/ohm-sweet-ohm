import "server-only";

import { implementUserOperation } from "@/server/api/execute";

import { listApiTokensOperation, revokeApiTokenOperation } from "./apiTokenOperations";
import { listApiTokensForUser, revokeApiToken, type ApiTokenSummary } from "./apiTokens";

/**
 * The API-token MCP tools (#352), over the same functions as Settings → API tokens. They act on the
 * actor's user only; the permission is checked by `executeOperation` before they run.
 */

function toTokenOutput(token: ApiTokenSummary) {
  return {
    id: token.id,
    name: token.name,
    workspace: token.workspace,
    allWorkspaces: token.allWorkspaces,
    workspaces: token.workspaces,
    access: token.access,
    permissions: token.permissions,
    createdAt: token.createdAt.toISOString(),
    expiresAt: token.expiresAt?.toISOString() ?? null,
    lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
    status: token.status
  };
}

export const listApiTokensImplementation = implementUserOperation(listApiTokensOperation, async (actor) => ({
  tokens: (await listApiTokensForUser(actor.user.id)).map(toTokenOutput)
}));

export const revokeApiTokenImplementation = implementUserOperation(
  revokeApiTokenOperation,
  async (actor, input) => {
    await revokeApiToken(actor.user.id, input.tokenId);

    return { revoked: true as const };
  }
);
