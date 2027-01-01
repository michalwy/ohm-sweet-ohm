import "server-only";

import type { z } from "zod";

import { MAX_DESIGNATORS_PER_BUILD, MAX_DESIGNATORS_PER_UNIT } from "@/lib/buildSize";
import { MAX_DESIGNATORS_PER_LINE } from "@/lib/designators";

import {
  actorHasPermission,
  isWorkspaceActor,
  userActorFromWorkspaceActor,
  type UserActor,
  type WorkspaceActor
} from "@/server/access-control/actor";
import {
  parseOperationInput,
  type Operation,
  type InputIssue,
  type OperationError
} from "@/server/api/operations";
import { errorStatusForCode } from "@/server/api/errorStatus";
import { retryableErrorCode } from "@/server/db/retryableErrors";
import { stockRuleErrorCode } from "@/server/db/stockRules";
import { addRecordUrls } from "@/server/api/recordLinks";
import { reportError } from "@/server/telemetry/telemetry";

/**
 * An operation bound to the service function that performs it (ADR 0030, #274, #275).
 *
 * The REST endpoint and the MCP tool for an operation are two adapters over one implementation:
 * both call `executeOperation`, which checks the permission on the actor, validates the input,
 * runs the service function and checks its output against the schema. Neither adapter adds rules
 * of its own, so they cannot drift apart.
 */
/**
 * What a service function returns: the output schema's shape without the `url` of its linked
 * records (#354), which `executeOperation` adds.
 */
export type WithoutRecordUrl<T> = T extends readonly (infer U)[]
  ? WithoutRecordUrl<U>[]
  : T extends object
    ? { [K in keyof T as K extends "url" ? never : K]: WithoutRecordUrl<T[K]> }
    : T;

/**
 * An operation acts either **in a workspace** (`implementOperation`: almost every one) or **for the
 * user** (`implementUserOperation`: `whoami`, the user's workspaces, preferences, feedback, the token
 * and connected-app lists, the administrator's tools — ADR 0032 § 3). The adapters choose the
 * workspace of a workspace operation before it runs (#348); a user operation has none.
 */
export type OperationImplementation<
  TInput extends z.ZodType = z.ZodType,
  TOutput extends z.ZodType = z.ZodType
> =
  | {
      actsIn: "workspace";
      operation: Operation<TInput, TOutput>;
      run(actor: WorkspaceActor, input: z.output<TInput>): Promise<WithoutRecordUrl<z.input<TOutput>>>;
    }
  | {
      actsIn: "user";
      operation: Operation<TInput, TOutput>;
      run(actor: UserActor, input: z.output<TInput>): Promise<WithoutRecordUrl<z.input<TOutput>>>;
    };

export function implementOperation<TInput extends z.ZodType, TOutput extends z.ZodType>(
  operation: Operation<TInput, TOutput>,
  run: (actor: WorkspaceActor, input: z.output<TInput>) => Promise<WithoutRecordUrl<z.input<TOutput>>>
): OperationImplementation<TInput, TOutput> {
  return { actsIn: "workspace", operation, run };
}

export function implementUserOperation<TInput extends z.ZodType, TOutput extends z.ZodType>(
  operation: Operation<TInput, TOutput>,
  run: (actor: UserActor, input: z.output<TInput>) => Promise<WithoutRecordUrl<z.input<TOutput>>>
): OperationImplementation<TInput, TOutput> {
  return { actsIn: "user", operation, run };
}

/** An operation's failure: the shared error shape plus the HTTP status REST answers with. */
export type OperationFailure = { status: number; error: OperationError };

export type OperationResult<T> = { ok: true; data: T } | ({ ok: false } & OperationFailure);

export function permissionDeniedFailure(permission: string): OperationFailure {
  return {
    status: 403,
    error: {
      code: "permission-denied",
      message: `This token does not grant the "${permission}" permission in its workspace.`
    }
  };
}

/**
 * Runs an operation for an actor. The order is fixed: permission (403), input (400), the service
 * function (its domain error codes, `errorStatus.ts`), then the output schema — a service result
 * that does not match its own schema is a server defect (500), never sent half-checked.
 */
export async function executeOperation<TInput extends z.ZodType, TOutput extends z.ZodType>(
  actor: WorkspaceActor | UserActor,
  implementation: OperationImplementation<TInput, TOutput>,
  rawInput: unknown
): Promise<OperationResult<z.output<TOutput>>> {
  const { operation } = implementation;
  let run: (input: z.output<TInput>) => Promise<WithoutRecordUrl<z.input<TOutput>>>;
  let workspaceSlug: string;

  if (implementation.actsIn === "workspace") {
    if (!isWorkspaceActor(actor)) {
      // An adapter must choose the workspace before a workspace operation runs.
      console.error(`Operation ${operation.name} was called without a workspace`);
      return { ok: false, ...internalErrorFailure() };
    }

    run = (input) => implementation.run(actor, input);
    workspaceSlug = actor.workspace.slug;
  } else {
    const userActor = isWorkspaceActor(actor) ? userActorFromWorkspaceActor(actor) : actor;

    run = (input) => implementation.run(userActor, input);
    workspaceSlug = userActor.defaultWorkspace?.slug ?? "";
  }

  if (operation.permission !== null && !actorHasPermission(actor, operation.permission)) {
    return { ok: false, ...permissionDeniedFailure(operation.permission) };
  }

  const input = parseOperationInput(operation, rawInput);

  if (!input.ok) {
    return { ok: false, status: 400, error: input.error };
  }

  let result: WithoutRecordUrl<z.input<TOutput>>;

  try {
    result = await run(input.data);
  } catch (error) {
    return { ok: false, ...toOperationFailure(error) };
  }

  const output = operation.output.safeParse(addRecordUrls(operation.output, result, workspaceSlug));

  if (!output.success) {
    console.error(`Operation ${operation.name} returned output outside its schema`, output.error);
    reportError(output.error);
    return { ok: false, ...internalErrorFailure() };
  }

  return { ok: true, data: output.data };
}

const domainErrorCode = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * A thrown error as the shared error shape. Domain functions throw `new Error("<kebab-code>")` (or
 * an `Error` subclass carrying such a `code`); those codes are passed on as they are. Anything else
 * is unexpected and is reported as `internal-error` without its message, which could carry internals.
 */
export function toOperationFailure(error: unknown): OperationFailure {
  // The database's stock rules (#381) are mapped by the client already; this keeps them mapped
  // should an error reach here unmapped.
  // So are requests the database aborted as overlapping another (#463).
  const code = stockRuleErrorCode(error) ?? retryableErrorCode(error) ?? getDomainErrorCode(error);

  if (code === null) {
    console.error("Unexpected error in an API operation", error);
    reportError(error);
    return internalErrorFailure();
  }

  const issues = getDomainErrorIssues(error);
  const details = getDomainErrorDetails(error);

  return {
    status: errorStatusForCode(code),
    error: {
      code,
      message: getPublicMessage(error) ?? describeDomainError(code),
      ...(issues ? { issues } : {}),
      ...(details ? { details } : {})
    }
  };
}

/** What a domain error says for itself where its code alone does not tell what to send (#906). */
function getPublicMessage(error: unknown): string | null {
  return error instanceof Error && "publicMessage" in error && typeof error.publicMessage === "string"
    ? error.publicMessage
    : null;
}

/** A domain error's `issues`: the input fields it refuses, e.g. `InvalidAttributeValueError`'s (#624). */
function getDomainErrorIssues(error: unknown): InputIssue[] | null {
  if (!(error instanceof Error) || !("issues" in error) || !Array.isArray(error.issues)) {
    return null;
  }

  const issues = (error.issues as Array<Partial<InputIssue> | null>).flatMap((issue) =>
    typeof issue?.path === "string" && typeof issue.code === "string" && typeof issue.message === "string"
      ? [{ path: issue.path, code: issue.code, message: issue.message }]
      : []
  );

  return issues.length > 0 ? issues : null;
}

/** A domain error's `details` (string values only), e.g. `ExchangeRateUnavailableError`'s (#282). */
function getDomainErrorDetails(error: unknown): Record<string, string> | null {
  if (!(error instanceof Error) || !("details" in error)) {
    return null;
  }

  const { details } = error as { details: unknown };

  if (typeof details !== "object" || details === null) {
    return null;
  }

  const entries = Object.entries(details).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string"
  );

  return entries.length > 0 ? Object.fromEntries(entries) : null;
}

function getDomainErrorCode(error: unknown): string | null {
  if (!(error instanceof Error)) {
    return null;
  }

  const candidate =
    "code" in error && typeof error.code === "string" ? error.code : error.message;

  return domainErrorCode.test(candidate) ? candidate : null;
}

/** Codes whose generic description would not tell the caller what to do. */
const domainErrorMessages: Record<string, string> = {
  // The files of a report sent over MCP (#644, FEEDBACK_MCP_ATTACHMENTS_MAX_TOTAL_BYTES).
  "feedback-attachments-over-mcp-limit":
    "The files can be at most 6,000,000 bytes together when sent this way, counted before base64. Nothing was saved. Send fewer or smaller files, or attach them in the app's Send feedback dialog.",
  "too-many-designators": `A BOM line can have at most ${MAX_DESIGNATORS_PER_LINE} designators. Split it into several lines.`,
  "build-too-large": `A build can have at most ${MAX_DESIGNATORS_PER_UNIT} designators in one unit and ${MAX_DESIGNATORS_PER_BUILD} in all its units together. Make several smaller builds.`,
  // External identity mode (ADR 0045 § 6): a grant is presented only in the browser.
  "workspace-grant-required":
    "This installation creates a workspace only in the browser, with a grant from its sign-in provider; it cannot be created through the API or MCP."
};

function describeDomainError(code: string) {
  return domainErrorMessages[code] ?? `The operation failed: ${code.replaceAll("-", " ")}.`;
}

export function internalErrorFailure(): OperationFailure {
  return {
    status: 500,
    error: { code: "internal-error", message: "The server could not complete the operation." }
  };
}
