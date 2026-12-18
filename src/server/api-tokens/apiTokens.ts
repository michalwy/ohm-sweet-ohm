import "server-only";

import { z } from "zod";

import type { Prisma } from "@/generated/prisma/client";
import type { PermissionKey } from "@/server/access-control/permissions";
import { isInstanceAdmin } from "@/server/admin/instanceAdmin";
import { isExternalIdentity } from "@/server/auth/identitySource";
import {
  API_TOKEN_ACCESS_LEVELS,
  FEEDBACK_TRIAGE_ACCESS,
  isApiTokenPermissionKey,
  resolveApiTokenPermissions,
  type ApiTokenAccess
} from "@/server/api-tokens/apiTokenPermissions";
import {
  generateApiTokenValue,
  hashApiTokenValue,
  isWellFormedApiToken
} from "@/server/api-tokens/apiTokenValue";
import { prisma, userDb, withUserScope } from "@/server/db/prisma";
import { isFeedbackEnabled } from "@/server/feedback/feedbackSetting";

/**
 * Personal API tokens (ADR 0030, #273). A token belongs to one user, reaches a chosen set of that
 * user's workspaces or all of them (#349, ADR 0032 § 3), holds one permission set, and may expire.
 * Its value is returned once, by `createApiToken`; only its SHA-256 hash is stored. Revoking
 * deletes it.
 *
 * Verification (`verifyApiToken`) checks only the token itself — shape, hash, expiry — and says
 * what its scope is. The workspace side (membership, archived workspaces, the intersection with
 * the user's roles in the workspace of a call) is `apiTokenAccess.ts`'s, through the same
 * `resolveMemberActor` a session uses.
 */

export const API_TOKEN_NAME_MAX_LENGTH = 100;

/** How often, at most, a token's last-used time is written: once a minute, not on every request. */
const LAST_USED_RESOLUTION_MS = 60_000;

export const createApiTokenInputSchema = z.object({
  workspaceIds: z
    .array(z.string().min(1))
    .default([])
    .describe("The workspaces the token reaches; ignored when allWorkspaces is true."),
  workspaceId: z
    .string()
    .min(1)
    .optional()
    .describe("Shorthand for a token that reaches one workspace, added to workspaceIds."),
  allWorkspaces: z
    .boolean()
    .default(false)
    .describe("True: every workspace the user is a member of when a call is made, later ones too."),
  name: z
    .string()
    .trim()
    .min(1, "api-token-name-required")
    .max(API_TOKEN_NAME_MAX_LENGTH, "api-token-name-too-long")
    .describe("A name that tells the user what the token is for."),
  access: z.enum(API_TOKEN_ACCESS_LEVELS).describe("read-only, read-write, custom, or feedback-triage."),
  permissions: z
    .array(z.string())
    .default([])
    .describe("The permission keys of a custom token; ignored for the presets."),
  expiresAt: z
    .union([z.iso.datetime(), z.null()])
    .default(null)
    .describe("When the token stops working, or null for no expiry.")
});

export type CreateApiTokenInput = z.input<typeof createApiTokenInputSchema>;

export type ApiTokenError =
  | "invalid-input"
  | "api-token-name-required"
  | "api-token-name-too-long"
  | "api-token-permissions-required"
  | "api-token-invalid-permission"
  | "api-token-expiry-in-past"
  | "api-token-feedback-triage-admin-only"
  | "api-token-feedback-triage-disabled"
  | "workspace-not-found"
  | "api-token-not-found"
  | "api-tokens-unavailable";

export class ApiTokenDomainError extends Error {
  constructor(readonly code: ApiTokenError) {
    super(code);
    this.name = "ApiTokenDomainError";
  }
}

export type ApiTokenStatus = "active" | "expired" | "workspace-archived" | "no-access";

type WorkspaceRef = { id: string; name: string; slug: string };

export type ApiTokenSummary = {
  id: string;
  name: string;
  /** The token's one workspace when it was given exactly one; `null` for several or all (#349). */
  workspace: WorkspaceRef | null;
  /** True: the token reaches every workspace of its user, later ones too (#349). */
  allWorkspaces: boolean;
  /** The chosen workspaces, in the order they were chosen; empty for "all". */
  workspaces: WorkspaceRef[];
  access: ApiTokenAccess;
  /** The token's own set, before the intersection with its user's roles. */
  permissions: PermissionKey[];
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  status: ApiTokenStatus;
};

/** What a verified API token says about itself. */
export type VerifiedApiToken = {
  tokenId: string;
  userId: string;
  /** The pre-#349 column: one workspace of the scope. The scope is the two fields below. */
  workspaceId: string;
  permissions: PermissionKey[];
  /** True: every workspace the user is a member of when a call is made (#349). */
  allWorkspaces: boolean;
  /** The chosen workspaces, when not `allWorkspaces`. */
  workspaceIds: string[];
  /** True: a feedback triage token (#537), which reaches the feedback administration tools only. */
  feedbackTriage: boolean;
};

const summarySelect = {
  id: true,
  name: true,
  access: true,
  permissions: true,
  allWorkspaces: true,
  createdAt: true,
  expiresAt: true,
  lastUsedAt: true,
  // Which workspaces, not what they are: a workspace's row is read as the token's owner (#554).
  workspaces: {
    orderBy: [{ createdAt: "asc" }, { workspaceId: "asc" }],
    select: { workspaceId: true }
  }
} satisfies Prisma.ApiTokenSelect;

type TokenRow = Prisma.ApiTokenGetPayload<{ select: typeof summarySelect }>;

function parseCreateInput(raw: CreateApiTokenInput) {
  const parsed = createApiTokenInputSchema.safeParse(raw);

  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message;

    if (message === "api-token-name-required" || message === "api-token-name-too-long") {
      throw new ApiTokenDomainError(message);
    }

    throw new ApiTokenDomainError("invalid-input");
  }

  return parsed.data;
}

function toAccess(value: string): ApiTokenAccess {
  return (API_TOKEN_ACCESS_LEVELS as readonly string[]).includes(value)
    ? (value as ApiTokenAccess)
    : "custom";
}

/**
 * Creates a token for `userId`. Its scope is the chosen workspaces, each an active one the user is
 * a member of, or all of them (#349); a token needs at least one active workspace either way.
 * Returns the token's summary and its value — the only time the value exists outside the caller's
 * hands.
 *
 * The permission set is not limited to what the user holds today: the intersection with the user's
 * roles is taken on every request, in the workspace of the call, so a role granted later widens the
 * token up to its own set.
 */
export async function createApiToken(
  userId: string,
  raw: CreateApiTokenInput,
  now: Date = new Date()
): Promise<{ token: ApiTokenSummary; value: string }> {
  // In external identity mode the provider issues the tokens for the API and MCP, and the app
  // issues none, by any path (ADR 0045 § 7).
  if (isExternalIdentity()) {
    throw new ApiTokenDomainError("api-tokens-unavailable");
  }

  const input = parseCreateInput(raw);

  let permissions: string[] = [];

  if (input.access === "custom") {
    if (input.permissions.some((key) => !isApiTokenPermissionKey(key))) {
      throw new ApiTokenDomainError("api-token-invalid-permission");
    }

    permissions = [...new Set(input.permissions)];

    if (permissions.length === 0) {
      throw new ApiTokenDomainError("api-token-permissions-required");
    }
  }

  // No triage token while in-app feedback is off (#546): there would be no tool for it to use.
  if (input.access === FEEDBACK_TRIAGE_ACCESS && !isFeedbackEnabled()) {
    throw new ApiTokenDomainError("api-token-feedback-triage-disabled");
  }

  // Only an instance administrator triages feedback, so only one makes a triage token (#537).
  if (input.access === FEEDBACK_TRIAGE_ACCESS && !(await isInstanceAdmin(userId))) {
    throw new ApiTokenDomainError("api-token-feedback-triage-admin-only");
  }

  const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;

  if (expiresAt && expiresAt.getTime() <= now.getTime()) {
    throw new ApiTokenDomainError("api-token-expiry-in-past");
  }

  const chosen = input.allWorkspaces
    ? []
    : [...new Set([...(input.workspaceId ? [input.workspaceId] : []), ...input.workspaceIds])];
  const memberships = await userDb(userId).workspaceMember.findMany({
    where: {
      userId,
      workspace: { archivedAt: null },
      ...(input.allWorkspaces ? {} : { workspaceId: { in: chosen } })
    },
    orderBy: { createdAt: "asc" },
    select: { workspaceId: true }
  });
  const active = new Set(memberships.map(({ workspaceId }) => workspaceId));

  // "All" needs one active workspace for the pre-#349 column; a chosen list needs every one active.
  if (
    memberships.length === 0 ||
    (!input.allWorkspaces && (chosen.length === 0 || chosen.some((id) => !active.has(id))))
  ) {
    throw new ApiTokenDomainError("workspace-not-found");
  }

  const value = generateApiTokenValue();
  const created = await prisma.apiToken.create({
    data: {
      userId,
      // One workspace of the scope (the column a token had before #349): the first chosen, or for
      // "all" the user's oldest active membership.
      workspaceId: input.allWorkspaces ? memberships[0].workspaceId : chosen[0],
      allWorkspaces: input.allWorkspaces,
      workspaces: input.allWorkspaces
        ? undefined
        : {
            create: chosen.map((workspaceId, index) => ({
              workspaceId,
              // Distinct times keep the chosen order when listed.
              createdAt: new Date(now.getTime() + index)
            }))
          },
      name: input.name,
      tokenHash: hashApiTokenValue(value),
      access: input.access,
      permissions,
      expiresAt
    },
    select: summarySelect
  });

  return { token: (await summarizeTokens(userId, [created], now))[0], value };
}

/** Every token of `userId`, newest first, with whether it would be accepted now. */
export async function listApiTokensForUser(
  userId: string,
  now: Date = new Date()
): Promise<ApiTokenSummary[]> {
  const tokens = await prisma.apiToken.findMany({
    where: { userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: summarySelect
  });

  return summarizeTokens(userId, tokens, now);
}

/**
 * A token's status: `active` when it reaches an active workspace and has not expired. A token that
 * reaches none is `workspace-archived` when the user is still a member of a workspace of its scope
 * (all of them archived), and `no-access` when they are a member of none.
 */
async function summarizeTokens(
  userId: string,
  tokens: TokenRow[],
  now: Date
): Promise<ApiTokenSummary[]> {
  const memberships = await userDb(userId).workspaceMember.findMany({
    where: { userId },
    select: { workspaceId: true, workspace: { select: { id: true, name: true, slug: true, archivedAt: true } } }
  });
  const archivedByMembership = new Map(
    memberships.map(({ workspaceId, workspace }) => [workspaceId, workspace.archivedAt !== null])
  );
  const workspaceOfMembership = new Map(
    memberships.map(({ workspaceId, workspace }) => [
      workspaceId,
      { id: workspace.id, name: workspace.name, slug: workspace.slug }
    ])
  );

  return tokens.map((token) => {
    // The chosen workspaces the user is still a member of: the others are no longer theirs to see.
    const workspaces = token.workspaces.flatMap(({ workspaceId }) => {
      const workspace = workspaceOfMembership.get(workspaceId);

      return workspace ? [workspace] : [];
    });
    const scope = token.allWorkspaces
      ? [...archivedByMembership.keys()]
      : token.workspaces.map(({ workspaceId }) => workspaceId);
    const memberOf = scope.filter((id) => archivedByMembership.has(id));
    let status: ApiTokenStatus = "active";

    if (memberOf.length === 0) {
      status = "no-access";
    } else if (memberOf.every((id) => archivedByMembership.get(id))) {
      status = "workspace-archived";
    } else if (token.expiresAt && token.expiresAt.getTime() <= now.getTime()) {
      status = "expired";
    }

    return {
      id: token.id,
      name: token.name,
      workspace: !token.allWorkspaces && workspaces.length === 1 ? workspaces[0] : null,
      allWorkspaces: token.allWorkspaces,
      workspaces: token.allWorkspaces ? [] : workspaces,
      access: toAccess(token.access),
      permissions: resolveApiTokenPermissions(token.access, token.permissions),
      createdAt: token.createdAt,
      expiresAt: token.expiresAt,
      lastUsedAt: token.lastUsedAt,
      status
    };
  });
}

/** Revokes (deletes) one of `userId`'s own tokens; another user's token is "not found". */
export async function revokeApiToken(userId: string, tokenId: string) {
  const { count } = await prisma.apiToken.deleteMany({ where: { id: tokenId, userId } });

  if (count === 0) {
    throw new ApiTokenDomainError("api-token-not-found");
  }
}

/**
 * Checks a raw token value: well formed, known by its hash, not expired. `null` otherwise. It also
 * says what the token's scope is; which workspaces that reaches now, and with which permissions, is
 * `apiTokenAccess.ts`'s.
 */
export async function verifyApiToken(
  value: string,
  now: Date = new Date()
): Promise<VerifiedApiToken | null> {
  if (!isWellFormedApiToken(value)) {
    return null;
  }

  const token = await prisma.apiToken.findUnique({
    where: { tokenHash: hashApiTokenValue(value) },
    select: {
      id: true,
      userId: true,
      workspaceId: true,
      access: true,
      permissions: true,
      expiresAt: true,
      allWorkspaces: true,
      workspaces: { select: { workspaceId: true } }
    }
  });

  if (!token) {
    return null;
  }

  if (token.expiresAt && token.expiresAt.getTime() <= now.getTime()) {
    return null;
  }

  return {
    tokenId: token.id,
    userId: token.userId,
    workspaceId: token.workspaceId,
    permissions: resolveApiTokenPermissions(token.access, token.permissions),
    allWorkspaces: token.allWorkspaces,
    workspaceIds: token.allWorkspaces ? [] : token.workspaces.map(({ workspaceId }) => workspaceId),
    feedbackTriage: token.access === FEEDBACK_TRIAGE_ACCESS
  };
}

/** Records that a token was used, at most once a minute per token. */
export async function recordApiTokenUse(tokenId: string, now: Date = new Date()) {
  await prisma.apiToken.updateMany({
    where: {
      id: tokenId,
      OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - LAST_USED_RESOLUTION_MS) } }]
    },
    data: { lastUsedAt: now }
  });
}

/**
 * Before a workspace is deleted: a token whose pre-#349 column names it, but whose scope reaches
 * other workspaces too, is moved to one of them, so that the column's cascade does not delete the
 * token. A token left with no other workspace is deleted with the workspace, as before.
 */
export async function moveApiTokensOffWorkspace(tx: Prisma.TransactionClient, workspaceId: string) {
  const tokens = await tx.apiToken.findMany({
    where: { workspaceId },
    select: { id: true, userId: true, allWorkspaces: true }
  });

  for (const token of tokens) {
    const next = token.allWorkspaces
      ? // The owner's other workspaces are theirs to see, not the deleted workspace's (#554).
        await withUserScope(tx, token.userId, (asUser) =>
          asUser.workspaceMember.findFirst({
            where: { userId: token.userId, workspaceId: { not: workspaceId } },
            orderBy: { createdAt: "asc" },
            select: { workspaceId: true }
          })
        )
      : await tx.apiTokenWorkspace.findFirst({
          where: { tokenId: token.id, workspaceId: { not: workspaceId } },
          orderBy: { createdAt: "asc" },
          select: { workspaceId: true }
        });

    if (next) {
      await tx.apiToken.update({ where: { id: token.id }, data: { workspaceId: next.workspaceId } });
    }
  }
}
