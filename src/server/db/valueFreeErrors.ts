/**
 * A failed query's error without the values of the call or of the rows it touched (#646). Prisma's
 * and PostgreSQL's texts can repeat them, and an unexpected error is logged as it is, by our own
 * code, by Next.js and by the libraries. So the values are taken out where the error leaves the
 * client (`prisma.ts`), and whoever logs it need not think of it.
 *
 * What stays is what finds the fault: the class and the codes (Prisma's `P…`, PostgreSQL's
 * SQLSTATE), the model and operation, the names of constraints, tables and columns, and the frames of
 * the stack. **A text is kept only when it is known to hold names alone**; one of any other kind,
 * also of a kind a later version adds, is replaced.
 *
 * The error object stays the same one, so `instanceof`, `code` and `meta.target` work as before.
 * Pure (no Prisma), so unit tests can load it.
 */

export const TEXT_LEFT_OUT = "(text left out: it can hold values)";

/** Prisma's codes whose text names models, fields and constraints, and no value. */
const PRISMA_CODES_WITH_NAMES_ONLY = new Set(["P2002", "P2003", "P2024", "P2025", "P2028", "P2034", "P2037"]);

/**
 * PostgreSQL's conditions whose *message* names only database objects, by class (the first two
 * characters of the SQLSTATE) or whole: connections (08), constraints (23), transaction states (25,
 * 40), resources (53), locks (55), an operator's stop (57), and rights and unknown objects of class
 * 42. The row or key behind a broken constraint is in the *detail*, which is always left out.
 */
const SQL_STATE_CLASSES_WITH_NAMES_ONLY = new Set(["08", "23", "25", "40", "53", "55", "57"]);
const SQL_STATES_WITH_NAMES_ONLY = new Set(["42501", "42P01", "42703", "42883"]);

/** The properties of a Prisma error's `meta` that hold names or codes. */
const META_NAMES = new Set([
  "modelName",
  "target",
  "constraint",
  "table",
  "column",
  "column_name",
  "field_name",
  "relation_name",
  "code"
]);

/** The properties of a database error (the `cause` of a `DriverAdapterError`) that hold names or codes. */
const CAUSE_NAMES = new Set([
  "kind",
  "code",
  "originalCode",
  "severity",
  "constraint",
  "table",
  "column",
  "db",
  "host",
  "port"
]);

type Fields = Record<string, unknown>;

/** `error` itself; when it is a failed query's, its texts no longer hold values. */
export function withoutCallValues(error: unknown): unknown {
  if (!(error instanceof Error)) {
    return error;
  }

  const fields = error as unknown as Fields;

  switch (error.name) {
    case "PrismaClientValidationError":
      replaceText(error, joined(invocationOf(error.message), refusedArgument(error.message)));
      break;
    case "PrismaClientKnownRequestError":
      cleanKnownRequestError(error, fields);
      break;
    case "PrismaClientUnknownRequestError":
      replaceText(error, joined(invocationOf(error.message), TEXT_LEFT_OUT));
      break;
    case "DriverAdapterError":
      cleanDriverAdapterError(error);
      break;
  }

  return error;
}

function cleanKnownRequestError(error: Error, fields: Fields) {
  const meta = isFields(fields.meta) ? fields.meta : undefined;
  const databaseError = meta?.driverAdapterError;

  if (!PRISMA_CODES_WITH_NAMES_ONLY.has(String(fields.code))) {
    const sqlState = sqlStateOf(databaseError) ?? sqlStateIn(meta?.code);

    replaceText(
      error,
      joined(
        invocationOf(error.message),
        `${String(fields.code)}${sqlState ? `, SQLSTATE ${sqlState}` : ""}`,
        databaseTextOf(databaseError) ?? TEXT_LEFT_OUT
      )
    );

    if (meta) {
      keepOnly(meta, (key) => META_NAMES.has(key) || key === "driverAdapterError");
    }
  }

  if (databaseError instanceof Error) {
    cleanDriverAdapterError(databaseError);
  } else if (isFields(databaseError) && isFields(databaseError.cause)) {
    cleanCause(databaseError.cause);
    delete databaseError.message;
  }
}

/** The driver adapter's error: PostgreSQL's own, as `cause`, with its text as the message. */
function cleanDriverAdapterError(error: Error) {
  const cause = isFields(error.cause) ? error.cause : undefined;
  const sqlState = sqlStateOf(error);

  // An error without an SQLSTATE did not come from a statement: its text is about the connection.
  if (sqlState && !hasNamesOnly(sqlState)) {
    replaceText(error, `${typeof cause?.kind === "string" ? cause.kind : "error"}, SQLSTATE ${sqlState} ${TEXT_LEFT_OUT}`);
  }

  if (cause) {
    cleanCause(cause);
  }
}

function cleanCause(cause: Fields) {
  const sqlState = sqlStateIn(cause.originalCode) ?? sqlStateIn(cause.code);
  const textStays = sqlState !== null && hasNamesOnly(sqlState);

  if (sqlState !== null) {
    keepOnly(cause, (key) => CAUSE_NAMES.has(key) || (textStays && (key === "message" || key === "originalMessage")));
  }
}

function hasNamesOnly(sqlState: string) {
  return SQL_STATE_CLASSES_WITH_NAMES_ONLY.has(sqlState.slice(0, 2)) || SQL_STATES_WITH_NAMES_ONLY.has(sqlState);
}

function sqlStateOf(error: unknown): string | null {
  const cause = isFields(error) && isFields(error.cause) ? error.cause : undefined;

  return sqlStateIn(cause?.originalCode) ?? sqlStateIn(cause?.code);
}

/** PostgreSQL's own message, when it is one that names only objects; Prisma's text around it is not used. */
function databaseTextOf(error: unknown): string | null {
  const sqlState = sqlStateOf(error);
  const text = isFields(error) && isFields(error.cause) ? error.cause.originalMessage : undefined;

  return sqlState !== null && hasNamesOnly(sqlState) && typeof text === "string" ? text : null;
}

function sqlStateIn(code: unknown): string | null {
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : null;
}

/** "Invalid `prisma.part.create()` invocation", with which Prisma's texts begin; empty when it is not there. */
function invocationOf(message: string) {
  return /^\s*(Invalid `[\w$.]+\(\)` invocation)/.exec(message)?.[1] ?? "";
}

/**
 * Which argument a validation error is about, from the text's last line; the call with its values
 * is printed above it, as JSON, so no value can begin a line of its own. Prisma's explanation after
 * the name is left out.
 */
function refusedArgument(message: string) {
  const lastLine = message.trimEnd().split("\n").at(-1) ?? "";
  const named = /^((?:Unknown argument|Unknown field|Invalid value for argument|Argument) `\w+`)/.exec(lastLine)?.[1];

  return named ? `${named} ${TEXT_LEFT_OUT}` : TEXT_LEFT_OUT;
}

function joined(...parts: string[]) {
  return parts.filter(Boolean).join(": ");
}

/** Sets the message, also at the head of the stack, which starts with it; the frames stay. */
function replaceText(error: Error, message: string) {
  const stack = error.stack ?? "";
  const at = error.message ? stack.indexOf(error.message) : -1;
  const frames = at >= 0 ? stack.slice(at + error.message.length) : "";

  error.message = message;
  error.stack = `${error.name}: ${message}${/^\s*\n\s+at /.test(frames) ? frames : ""}`;
}

function keepOnly(fields: Fields, keep: (key: string) => boolean) {
  for (const key of Object.keys(fields)) {
    if (!keep(key)) {
      delete fields[key];
    }
  }
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null;
}
