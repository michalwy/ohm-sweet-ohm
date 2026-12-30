import "server-only";

import { z } from "zod";

import { BROWSER_FILE } from "@/lib/browserErrorForm";
import { isPageOfThisBuild } from "@/lib/pageBuild";
import { OTHER_ROUTE, PAGE_ROUTES } from "@/lib/pageRoutes";
import { auth } from "@/server/auth/auth";
import { consumeRateLimit } from "@/server/db/rateLimits";
import { readBoundedBody } from "@/server/feedback/feedbackAttachmentPolicy";
import { heldToForm, MAX_CAUSES, MAX_PLACES, type DescribedError } from "@/server/telemetry/errorReport";
import { KNOWN_ERROR_MESSAGES } from "@/server/telemetry/knownMessages";
import { reportBrowserError, reportError, reportsBrowserErrors } from "@/server/telemetry/telemetry";

/**
 * Takes an error of a signed-in person's browser and passes it on (#658, ADR 0054). Anybody can send
 * anything here, so **nothing of it is believed**: known fields only, each held again to the form of a
 * report. Who sent it decides only whether it is taken, and is not in the report.
 */

export const BROWSER_ERROR_MAX_BYTES = 16 * 1024;
export const BROWSER_ERROR_RATE_LIMIT = { limit: 10, windowMs: 10 * 60 * 1000 } as const;

const position = z.number().int().min(0).max(100_000_000);

/** Fields it does not name are dropped. */
const bodySchema = z.object({
  build: z.string(),
  route: z.string(),
  errors: z
    .array(
      z.object({
        type: z.string(),
        code: z.string().nullable(),
        message: z.string().nullable(),
        places: z.array(z.object({ file: z.string(), line: position, column: position })).max(MAX_PLACES)
      })
    )
    .min(1)
    .max(MAX_CAUSES + 1)
});

/** The status to answer with. While errors are not reported, there is no such address. */
export async function takeBrowserError(request: Request): Promise<number> {
  if (!reportsBrowserErrors()) {
    return 404;
  }

  // Another site can send neither this type without asking first, nor this header.
  const site = request.headers.get("sec-fetch-site");

  if (request.headers.get("content-type") !== "application/json" || (site !== null && site !== "same-origin")) {
    return 403;
  }

  try {
    const session = await auth.api.getSession({ headers: request.headers });

    if (!session) {
      return 401;
    }

    if (!(await consumeRateLimit(`browser-error:user:${session.user.id}`, BROWSER_ERROR_RATE_LIMIT))) {
      return 429;
    }
  } catch (error) {
    console.error("A browser's error could not be taken", error);
    reportError(error, { route: "/api/browser-errors" });
    return 500;
  }

  const bytes = await readBoundedBody(request, BROWSER_ERROR_MAX_BYTES).catch(() => null);

  if (!bytes) {
    return 413;
  }

  const body = parsed(bytes);

  if (!body) {
    return 400;
  }

  // A page from before an update runs scripts this version does not have, and what broke it is often that.
  if (isPageOfThisBuild(body.build)) {
    reportBrowserError(body.errors.map(held), PAGE_ROUTES.includes(body.route) ? body.route : OTHER_ROUTE);
  }

  return 204;
}

function parsed(bytes: Uint8Array) {
  try {
    return bodySchema.safeParse(JSON.parse(new TextDecoder().decode(bytes))).data;
  } catch {
    return undefined;
  }
}

function held({ type, code, message, places }: z.infer<typeof bodySchema>["errors"][number]): DescribedError {
  return {
    type: heldToForm(type),
    code: code === null ? null : heldToForm(code),
    message: message !== null && KNOWN_ERROR_MESSAGES.has(message) ? message : null,
    places: places.filter(({ file }) => BROWSER_FILE.test(file))
  };
}
