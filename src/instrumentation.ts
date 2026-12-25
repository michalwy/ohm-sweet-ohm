/**
 * Runs once when the server process starts. A wrong identity configuration (ADR 0045 § 1) stops the
 * process here, with a message that names the setting, instead of at the first sign-in: falling back
 * to local accounts would open registration on an installation that was meant to have none. So does a
 * secret for the supplier credentials that is too short (ADR 0052): storing them as entered instead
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
}
