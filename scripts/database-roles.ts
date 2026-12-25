import { DatabaseConfigurationError } from "@/server/db/databaseRoles";
import { DatabaseRoleError, provisionDatabaseRoles } from "@/server/db/provisionDatabaseRoles";

// The third part of the migration step (`pnpm migrate`, #554): after the migrations and the job
// queue's tables, the app's restricted database role and its rights.
provisionDatabaseRoles()
  .then((result) => {
    console.log(JSON.stringify({ event: "database-roles-ready", ...result }));

    if (!result.databaseClosed) {
      console.warn(
        JSON.stringify({
          event: "database-open-to-other-roles",
          database: result.database,
          hint: "Run as the database's owner: REVOKE CONNECT ON DATABASE … FROM PUBLIC; then GRANT CONNECT to the two roles."
        })
      );
    }
  })
  .catch((error) => {
    const known = error instanceof DatabaseRoleError || error instanceof DatabaseConfigurationError;

    console.error(
      JSON.stringify({ event: "database-roles-failed", error: known ? error.message : String(error) })
    );
    process.exit(1);
  });
