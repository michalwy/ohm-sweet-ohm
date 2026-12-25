"use server";

import "server-only";

import { isPageOfThisBuild, PAGE_TOO_OLD } from "@/lib/pageBuild";
import {
  ApiTokenDomainError,
  createApiToken,
  listApiTokensForUser,
  revokeApiToken,
  type ApiTokenError,
  type ApiTokenSummary,
  type CreateApiTokenInput
} from "@/server/api-tokens/apiTokens";
import { getCurrentSession } from "@/server/auth/currentContext";

/**
 * The signed-in user's management of their own API tokens (#273). Tokens are personal: these
 * actions act on the session's user only. MCP lists and revokes them too (`apiTokenApi.ts`, #352),
 * but a token can never create a token (the owner, 2026-12-16). Every export of this module is a
 * server action.
 */

type ActionError = ApiTokenError | "unauthenticated" | "database-unavailable" | typeof PAGE_TOO_OLD;

export type ApiTokenActionResult<T> = { ok: true; data: T } | { ok: false; error: ActionError };

function toActionError(error: unknown): { ok: false; error: ActionError } {
  if (error instanceof ApiTokenDomainError) {
    return { ok: false, error: error.code };
  }

  return { ok: false, error: "database-unavailable" };
}

/** The value is shown only once, so a page of another build is refused first (#688). */
export async function issueApiTokenAction({
  pageBuild,
  ...input
}: CreateApiTokenInput & { pageBuild: string }): Promise<
  ApiTokenActionResult<{ token: ApiTokenSummary; value: string; tokens: ApiTokenSummary[] }>
> {
  if (!isPageOfThisBuild(pageBuild)) {
    return { ok: false, error: PAGE_TOO_OLD };
  }

  const session = await getCurrentSession();

  if (!session) {
    return { ok: false, error: "unauthenticated" };
  }

  try {
    const created = await createApiToken(session.user.id, input);
    const tokens = await listApiTokensForUser(session.user.id);

    return { ok: true, data: { ...created, tokens } };
  } catch (error) {
    return toActionError(error);
  }
}

export async function revokeApiTokenAction(
  tokenId: string
): Promise<ApiTokenActionResult<{ tokens: ApiTokenSummary[] }>> {
  const session = await getCurrentSession();

  if (!session) {
    return { ok: false, error: "unauthenticated" };
  }

  try {
    await revokeApiToken(session.user.id, String(tokenId));

    return { ok: true, data: { tokens: await listApiTokensForUser(session.user.id) } };
  } catch (error) {
    return toActionError(error);
  }
}
