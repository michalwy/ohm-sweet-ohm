import type { Instrumentation } from "next";

import { routePattern } from "@/lib/pageRoutes";

/**
 * Next.js takes only one such file, and one in the folder above, where it was once too, wins over this one
 * without a word: `tests/unit/instrumentation.test.ts` keeps it the only one.
 *
 * Runs once when the server process starts. A wrong identity configuration (ADR 0045 § 1) stops the
 * process here, with a message that names the setting, instead of at the first sign-in: falling back
 * to local accounts would open registration on an installation that was meant to have none. So does a
 * secret for the supplier credentials that is too short (ADR 0053): storing them as entered instead
 * would leave readable what was meant to be encrypted.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const { getIdentityConfig, IdentityConfigError } = await import("@/server/auth/identitySource");
  const { CredentialConfigError, readCredentialKeys } = await import("@/server/integrations/credentialEncryption");

  try {
    getIdentityConfig();
    readCredentialKeys();
  } catch (error) {
    if (error instanceof IdentityConfigError || error instanceof CredentialConfigError) {
      console.error(`OhmSweetOhm cannot start: ${error.message}`);
      process.exit(1);
    }

    throw error;
  }

  const { startTelemetry } = await import("@/server/telemetry/telemetry");
  startTelemetry("app");

  // Files that cannot be kept do not stop the app (ADR 0057): it says so here and runs without them.
  const { warnOfFileStoreSetting } = await import("@/server/files/fileStoreSetting");
  warnOfFileStoreSetting();

  if (process.env.OSO_E2E_SUPPLIER_FIXTURE) {
    process.on("uncaughtException", (error: NodeJS.ErrnoException) => {
      if (error.code !== "ECONNRESET" && error.message !== "aborted") throw error;
    });
  }
}

/** What a page, a route handler or a server action threw and nothing caught (#657); Next.js logs it. */
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const { reportError } = await import("@/server/telemetry/telemetry");
  reportError(error, { route: routePattern(context.routePath) });
};
