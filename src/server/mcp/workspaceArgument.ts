import type { OperationError } from "@/server/api/operations";

/**
 * The `workspace` argument of every MCP tool that acts in a workspace (#348, ADR 0032 § 3), and its
 * REST counterpart, the workspace header (#349). Pure, so unit tests can load it.
 *
 * It is the adapter's, never an operation's: the adapter takes it out of the arguments (or reads
 * the header), chooses the workspace of the call from it, and runs the operation as the caller in
 * that workspace. A tool or endpoint that acts for the user (`whoami`, `list_workspaces`, …) takes
 * none.
 */

export const WORKSPACE_ARGUMENT = "workspace";

/**
 * The REST request header that names the workspace of a request (#349): a workspace's slug or id.
 * Optional when the token reaches exactly one workspace.
 */
export const WORKSPACE_HEADER = "OSO-Workspace";

export const WORKSPACE_HEADER_DESCRIPTION =
  "The workspace the request acts in: its slug or id, as GET /me lists them. May be left out when the token reaches only one workspace; required when it reaches several.";

/** How a caller names the workspace: in the MCP argument (the default) or the REST header. */
export type WorkspaceChoiceSource = "argument" | "header";

const sourceWording: Record<WorkspaceChoiceSource, { caller: string; where: string; path: string }> = {
  argument: {
    caller: "This connection reaches",
    where: "a call must name one in the workspace argument",
    path: WORKSPACE_ARGUMENT
  },
  header: {
    caller: "This token reaches",
    where: `a request must name one in the ${WORKSPACE_HEADER} header`,
    path: WORKSPACE_HEADER
  }
};

type WorkspaceChoice = { id: string; name: string; slug: string };

/**
 * An MCP tool's input schema with the optional `workspace` argument added as its last property. It
 * carries no description: ~125 tools have it, so each character costs ~125 in the tool list's size
 * budget (#347, #408), and the server's instructions already say that it takes a workspace's slug or
 * id, when to name one and that whoami lists them (#462); a wrong value is answered with
 * workspace-not-found, "no workspace with that slug or id" (#514). It is optional: never required.
 */
export function withWorkspaceArgument(inputSchema: Record<string, unknown>): Record<string, unknown> {
  const properties = (inputSchema.properties ?? {}) as Record<string, unknown>;

  if (inputSchema.type !== "object" || WORKSPACE_ARGUMENT in properties) {
    throw new Error("A workspace tool's input must be an object without a workspace property of its own.");
  }

  return {
    ...inputSchema,
    properties: {
      ...properties,
      [WORKSPACE_ARGUMENT]: { type: "string", minLength: 1 }
    }
  };
}

/** Splits a tool call's arguments into the `workspace` argument and the operation's own input. */
export function splitWorkspaceArgument(args: Record<string, unknown>): {
  workspace: unknown;
  input: Record<string, unknown>;
} {
  const { [WORKSPACE_ARGUMENT]: workspace, ...input } = args;

  return { workspace, input };
}

export type WorkspaceArgumentResult =
  | { ok: true; workspace: WorkspaceChoice }
  | { ok: false; error: OperationError };

/**
 * The workspace a call acts in, from its `workspace` argument and the workspaces the connection
 * reaches:
 *
 * - left out: the only workspace reached; with several, `workspace-required`, listing them;
 * - a slug or id of a workspace reached: that one, also when it could have been left out;
 * - anything else: `workspace-not-found` — a workspace outside the scope, one the user left and one
 *   that does not exist are told apart by nobody. For an archived one of the scope,
 *   `explainArchivedWorkspace` then says so.
 */
export function chooseCallWorkspace(
  reachable: readonly WorkspaceChoice[],
  argument: unknown,
  source: WorkspaceChoiceSource = "argument"
): WorkspaceArgumentResult {
  const wording = sourceWording[source];

  if (argument === undefined) {
    if (reachable.length === 1) {
      return { ok: true, workspace: reachable[0] };
    }

    if (reachable.length === 0) {
      return { ok: false, error: workspaceNotFoundError(source) };
    }

    const list = reachable.map((workspace) => `${workspace.slug} (${workspace.name})`).join(", ");

    return {
      ok: false,
      error: {
        code: "workspace-required",
        message: `${wording.caller} several workspaces, so ${wording.where}, by its slug or id: ${list}.`,
        details: { workspaces: reachable.map((workspace) => workspace.slug).join(", ") }
      }
    };
  }

  if (typeof argument !== "string" || argument.length === 0) {
    return {
      ok: false,
      error: {
        code: "invalid-input",
        message: "The input does not match the operation's schema.",
        issues: [
          {
            path: wording.path,
            code: "invalid_type",
            message: "The workspace must be a workspace's slug or id."
          }
        ]
      }
    };
  }

  const workspace = reachable.find(({ id, slug }) => id === argument || slug === argument);

  return workspace ? { ok: true, workspace } : { ok: false, error: workspaceNotFoundError(source) };
}

/**
 * Why a call `chooseCallWorkspace` found no workspace for was refused, when the reason is an
 * archived workspace of the connection's own scope (#586): the one the call names, or, for a call
 * that names none, those that are all the connection reaches. `null` when that is not the reason.
 * `archived` holds only workspaces the user is a member of and the connection was given, so nothing
 * is told about any other.
 */
export function explainArchivedWorkspace(
  archived: readonly (WorkspaceChoice & { deleting: boolean })[],
  argument: unknown,
  source: WorkspaceChoiceSource = "argument"
): OperationError | null {
  const meant =
    argument === undefined
      ? archived
      : archived.filter(({ id, slug }) => id === argument || slug === argument);

  if (meant.length === 0) {
    return null;
  }

  const restorable = meant.some(({ deleting }) => !deleting);
  const states = meant
    .map(({ slug, name, deleting }) => `${slug} (${name}) is ${deleting ? "being deleted" : "archived"}`)
    .join(", ");
  const reason = argument === undefined ? `${sourceWording[source].caller} no active workspace: ${states}.` : `The workspace ${states}.`;

  return {
    code: restorable ? "workspace-archived" : "workspace-deletion-scheduled",
    message: restorable
      ? `${reason} An archived workspace can be used again once an administrator of it restores it.`
      : `${reason} It cannot be used or restored.`,
    details: { workspaces: meant.map(({ slug }) => slug).join(", ") }
  };
}

export function workspaceNotFoundError(source: WorkspaceChoiceSource = "argument"): OperationError {
  return {
    code: "workspace-not-found",
    message: `${sourceWording[source].caller} no workspace with that slug or id.`
  };
}
