import { CredentialConfigError } from "@/server/integrations/credentialEncryption";
import { rewriteStoredCredentials } from "@/server/integrations/rewriteStoredCredentials";

// The last part of the migration step (`pnpm migrate`, #715): the stored supplier credentials are
// brought to what OSO_SUPPLIER_CREDENTIALS_SECRET asks for. It logs counts, never a workspace's data.
rewriteStoredCredentials()
  .then((result) => {
    console.log(JSON.stringify({ event: "supplier-credentials-ready", ...result }));

    if (result.unreadable > 0) {
      console.warn(
        JSON.stringify({
          event: "supplier-credentials-unreadable",
          rows: result.unreadable,
          hint: "They were encrypted with a secret that is not configured. Set it as OSO_SUPPLIER_CREDENTIALS_OTHER_SECRET and run this step again, or enter the credentials again in Settings > Integrations."
        })
      );
    }
  })
  .catch((error) => {
    // A failed query's error can hold the values of the call, so only its code is logged.
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "unknown";

    console.error(
      JSON.stringify({
        event: "supplier-credentials-failed",
        error: error instanceof CredentialConfigError ? error.message : code
      })
    );
    process.exit(1);
  });
