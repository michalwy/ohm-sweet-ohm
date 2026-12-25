# ADR 0052 — Supplier Credentials Encrypted at Rest

**Status:** Accepted
**Date:** 2026-12-25

Built by #715. The owner decided on 2026-12-25 that the DigiKey and TME credentials a workspace stores
are encrypted in the database, knowing that it takes a new secret in the environment and a one-time
rewrite of what is stored, and that losing the secret means entering the credentials again. The rest is
this ADR's own reading, and the owner can change it.

## Context

A workspace's DigiKey client ID and secret and TME API token and application secret stood in
`WorkspaceDigiKeyIntegration` and `WorkspaceTmeIntegration` as they were entered. Row-level security
(ADR 0047) keeps them from other workspaces, but not from whoever holds a copy or a backup of the
database, and with them that person can use the account at the supplier.

## Decision

1. **The key comes from the environment**: `OSO_SUPPLIER_CREDENTIALS_SECRET`, at least 32 characters. A
   copy of the database alone does not open the credentials; the running app does, so this protects
   copies and backups, not a server that somebody has taken over.
2. **Without the setting nothing changes.** Credentials are stored as entered, as before, so an
   installation keeps working after an update it did nothing for, and can go back to the version before.
   The installer makes the secret for new installations only.
3. **Values, not columns, say which form they have.** `enc:v1:<key id>:<nonce, ciphertext, tag>` in the
   text columns that exist; anything that does not start with `enc:` is read as entered. So there is no
   schema change, both forms can stand side by side, and a row that cannot be opened is never sent to a
   supplier as if it were a credential.
   - AES-256-GCM, a nonce for each value, a key derived with HKDF-SHA256. The key id is derived from the
     secret too: it says which secret a value needs and gives nothing away.
   - Each value is bound to its workspace, supplier and field. Copied into another row it does not open.
   - Both halves are encrypted. TME calls the first one a token.
4. **A second secret that only reads**: `OSO_SUPPLIER_CREDENTIALS_OTHER_SECRET`. Two copies with different
   settings run side by side in every roll-out, so whatever is written has to be readable by the copies
   that are still there. Each change is therefore two steps: every copy gets the new secret as the
   *other* one first, then it becomes the one that writes.
5. **The migration step rewrites what is stored** (`scripts/supplier-credentials.ts`, the last part of
   `pnpm migrate`). It brings every row to what the settings ask for: under the current secret, or as
   entered when there is none. One command thus turns encryption on, replaces the secret and turns
   encryption off, and there is no other tool for it.
   - Each row is written on its own, only if it is still what was read. A run that is cut off leaves both
     forms, which are both readable, and the next run finishes. What somebody saves meanwhile wins.
     Saved by a copy that still runs without the secret, it stays as entered until the next run.
   - It runs as the migration role. The app's role has no way across the workspaces' credentials and gets
     none (ADR 0047 § 2).
   - A row made with a secret that is not configured is left alone and counted. It never stops an update.
6. **A secret that is set but too short stops the app and the step**, naming the setting. Falling back to
   storing as entered would leave readable what was meant to be encrypted.
7. **Credentials that cannot be read count as missing**: a search answers `missing-credentials`, the
   status says not configured, and Settings > Integrations says that they have to be entered again. The log
   names the workspace and the supplier.

`supplierCredentials.ts` is the only module that reads or writes the two columns.

### The order

| To | First | Then | Last |
| --- | --- | --- | --- |
| turn it on | run a version that knows the setting, in every copy; *other* = the secret | *secret* = the secret, *other* empty | |
| replace the secret | *other* = the new one | the two swapped | *other* empty |
| turn it off | *secret* empty, *other* = the secret | *other* empty | |

After each column: the migration step, then new copies. **Before a secret goes for good** (the last column),
the step runs once more with both, after the last copy with the settings before has stopped: what somebody
saved through that copy meanwhile is still under the secret that goes. **To go back to a version from before the setting,
turn encryption off first**; that version would send the encrypted text to the supplier. If nobody did, the
credentials are entered again after going back.

An installation with one copy may skip the first column: until the app has restarted with the secret, a few
seconds, a supplier search says that credentials are missing.

## Consequences

- A backup of the database is not enough any more to restore the credentials. Whoever restores one needs the
  secret too, or enters the credentials again. Everything else in the database is as before.
- Copies made before encryption was turned on keep the credentials as entered until they are deleted. Whoever
  wants to be sure makes new credentials at the supplier.
- What is sent to DigiKey and TME is the same (`supplier-credentials.serial.ts` compares the requests).

## Rejected

- **A key derived from `BETTER_AUTH_SECRET`**, as the app's other keys (ADR 0046), with no new setting:
  replacing that secret only signs people out today, and would silently lose every workspace's credentials.
  It would also have switched every installation at its next update, with no way back to the version before.
- **New columns beside the old ones**: the old ones would have to be emptied for the encryption to mean
  anything, which breaks the version before just the same.
- **Rewriting from the worker or when a credential is used**: a new way for the app's role across all
  workspaces' credentials, or rows that stay as entered until somebody searches.
- **Encryption by the database** (`pgcrypto`): the key would travel in the statements, and into its logs.
- **Refusing to start without the secret**: every self-hosted installation would stop at its next update.
