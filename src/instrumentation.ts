/**
 * Runs once when the server process starts. A wrong identity configuration (ADR 0045 § 1) stops the
 * process here, with a message that names the setting, instead of at the first sign-in: falling back
 * to local accounts would open registration on an installation that was meant to have none.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const { getIdentityConfig, IdentityConfigError } = await import("@/server/auth/identitySource");

  try {
    getIdentityConfig();
  } catch (error) {
    if (error instanceof IdentityConfigError) {
      console.error(`OhmSweetOhm cannot start: ${error.message}`);
      process.exit(1);
    }

    throw error;
  }
}
