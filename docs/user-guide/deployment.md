---
title: Deploying OSO on Your Own Server
---

This page is for running OhmSweetOhm (OSO) on an always-on server you control — for
example a Raspberry Pi or a small home/VPS box — as opposed to the
[local-use setup](index.md#run-oso-on-your-computer-local-use) on your own computer.

The deployment runs a **prebuilt image** from GitHub Container Registry with Docker
Compose, and connects to a **PostgreSQL database that you provide and own**.

## What You Need

- A server with **Docker Engine** and the **Docker Compose v2** plugin installed.
- A **PostgreSQL database** that already exists and is reachable from the server. OSO does
  not create, run, or back up this database — that is your responsibility. Postgres 16+ is
  recommended (the project develops against Postgres 18). It must be built with ICU support, as
  the official images and the packages of the common distributions are. The locale the database was
  created with does not matter: OSO brings its own rule for searching and sorting names.
- A **database role that owns that database** and may create one more role (`CREATEROLE`): OSO
  makes a second, restricted role for the app itself. If you would rather create that role by hand,
  see [Database roles](#database-roles).
- The public URL or address where the app will be reachable.

> OSO applies its own schema migrations, in a step of their own that runs before the app starts
> (see [Updates](#updates)). You only need to provide an empty (or existing OSO) database and a
> connection string.

## Install

Run the installer on the server and follow the prompts:

```bash
curl -fsSL https://raw.githubusercontent.com/michalwy/ohm-sweet-ohm/main/scripts/install.sh | bash
```

The script will:

1. Check that Docker and Docker Compose are available.
2. Ask for an install directory (default `./ohm-sweet-ohm`).
3. Download `docker-compose.prod.yml` and an environment template.
4. Ask you a few questions and write a local `.env`:
   - **DATABASE_URL** — your external PostgreSQL connection string, for the role that owns the
     database (see [Database roles](#database-roles)). If Postgres runs on the same host but
     outside Docker, use `host.docker.internal` as the host name.
   - **Public app URL** (`BETTER_AUTH_URL`).
   - **Host port** to expose (default `3000`).
   - **Auth secret** — it can generate a strong `BETTER_AUTH_SECRET` for you.

   On a new installation it also makes the secret that
   [encrypts supplier credentials](#encrypting-supplier-credentials), without asking.
5. Pull the image, migrate the database, and start the app and background worker.

When it finishes, open the app at the URL you configured and create your account on the
sign-up screen.

All configuration lives in the `.env` file in the install directory. You never edit the
compose file. To change a setting later, edit `.env` and run the update command below.

## Who Can Create an Account

New-account registration is **closed by default**. On a new instance with no accounts, the sign-up
screen lets you create the first account; once any account exists, sign-up is refused (the sign-up
screen says so, the sign-in screen no longer offers it, and the sign-up API refuses too).

To let anyone who can reach the instance create an account, add `OSO_AUTH_ALLOW_SIGN_UP=1` to `.env`
and apply it as described below. This value is only the default: the instance administrator (the
first account) can open or close registration at runtime in the
[instance administration](admin.md) panel, and that setting then wins until it is changed again.

An instance that already has accounts and is updated to this version starts with registration closed.
Existing accounts, sessions and API tokens keep working.

## Signing In Through Your Own Identity Provider

By default an installation keeps its own accounts, as described above. It can instead take identity
from **one OpenID Connect provider** (for example a sign-in system you already run for other
applications). Then:

- there is no registration, no sign-in form and no password in OSO: opening it sends the browser to
  the provider, and after signing in there the person comes back to the page they asked for;
- only a person who is a **member of a workspace** in this installation, or who arrives with the
  provider's **grant to create a workspace** (below), is let in. Anyone else sees a plain *No access*
  page and no account is created for them. An email address the provider has not verified is refused
  too;
- a person's account row is kept in step with the name and email the provider reports, at each
  sign-in. An **Account** link beside *Sign out* leads to the person's account at the provider;
- a session lasts **24 hours** from sign-in and is then renewed by going through the provider again
  (usually without a prompt). *Sign out* signs the person out of OSO and then at the provider;
- the **instance administration** panel, sign-up invitations and the registration switch do not
  exist, and nobody is the instance administrator: such an installation is administered outside the
  app;
- a workspace is created only with a **grant** from the provider (below);
- the REST API and the MCP server take **access tokens issued by the provider** (below), and OSO
  issues none of its own: it creates no API tokens and is no OAuth server for connected apps.
  **Settings → API tokens** and **Settings → Connected apps** only link to the person's account at
  the provider.

A plain provider therefore signs in people who are already members, and nothing more. Configure it in
`.env`:

| Setting | Meaning |
| --- | --- |
| `OSO_IDENTITY_SOURCE` | `external`. Left out or empty means local accounts. |
| `OSO_OIDC_ISSUER` | The provider's issuer address (`https`). OSO reads `<issuer>/.well-known/openid-configuration`. |
| `OSO_OIDC_CLIENT_ID`, `OSO_OIDC_CLIENT_SECRET` | The app's credentials at the provider. |
| `OSO_OIDC_ACCOUNT_URL` | Where a person manages their account at the provider (the *Account* link). |
| `OSO_OIDC_NEW_WORKSPACE_URL` | Optional: where *New workspace* leads. Without it the control is not shown. |
| `OSO_OIDC_WORKSPACES_URL` | Optional: the person's full list of workspaces at the provider (below). Without it OSO shows its own list. |
| `OSO_OIDC_FEEDBACK_MAIL` | Optional: `1` when the provider sends mail about a person's feedback reports (when somebody writes to them, and when a report is done), with the switch for it on the page at `OSO_OIDC_ACCOUNT_URL`. OSO sends no such mail itself: it only says on **My feedback** that mail comes and where to turn it off. |
| `OSO_OIDC_API_AUDIENCE` | Optional: one more audience accepted on access tokens, on both the REST API and MCP (below). |

At the provider, register OSO as a confidential client using the authorization code flow, with the
scopes `openid email profile`, the redirect address `<BETTER_AUTH_URL>/api/auth/callback/oidc` and the
sign-out return address `<BETTER_AUTH_URL>/signed-out`. ID tokens must be signed with the provider's
published keys and carry `email` and `email_verified`.

### A list of workspaces at the provider

If one provider serves several OSO installations, a person's workspaces may be spread over them, while
each installation lists only its own. When the provider has a page with the full list, set
`OSO_OIDC_WORKSPACES_URL` to its address. **Switch workspace**, signing in with no workspace to return
to, and the *Back to workspaces* links then lead there. A person who last opened a workspace of this
installation still returns straight to it.

The provider's page should link to `<BETTER_AUTH_URL>/w/<address>/parts` for a workspace, and to
`<BETTER_AUTH_URL>/workspaces` for a pending invitation or an archived workspace: OSO's own list stays
at that address, and it is where an invitation is accepted and an archived workspace restored.

### Creating a workspace with a grant

The provider decides who may create a workspace and under which address. It sends the person's
browser to `<BETTER_AUTH_URL>/workspaces/new?grant=<grant>`, where the grant is a token it signs with
one of its published keys (the ones at its `jwks_uri`, as for ID tokens), with:

| Where | Value |
| --- | --- |
| header `typ` | `oso-workspace-grant+jwt` |
| `iss` | the provider's issuer address, as in `OSO_OIDC_ISSUER` |
| `aud` | OSO's client id at the provider (`OSO_OIDC_CLIENT_ID`) |
| `sub` | the person it is for, as in their ID tokens |
| `iat`, `exp` | when it was issued and when it ends; at most 10 minutes apart |
| `jti` | an identifier unique at the provider |
| `oso_workspace_slug` | the workspace's address: lower-case letters and digits, single hyphens between them, 63 characters at most |
| `oso_workspace_name` | optional: the workspace's name; without it the person chooses one |

OSO keeps the grant in a cookie while it signs the person in when needed (a grant lets in a person who
is not a member of anything yet), shows the address and the name, and creates the workspace when the
person has chosen its currency and starting data. It refuses, creating nothing, a grant whose
signature, issuer, audience or type does not match, one that has ended or lives longer than
10 minutes, one for someone other than the signed-in person, one used before, and an address already
taken in this installation. Clocks may differ by a minute. `OSO_OIDC_NEW_WORKSPACE_URL` is where
**New workspace** sends a person to ask the provider for a grant.

### Access tokens for the REST API and MCP

Scripts and MCP clients call OSO with an access token the provider issues (a JWT access token after
RFC 9068), sent as `Authorization: Bearer <token>`. OSO checks it against the provider's published
keys, with no call to the provider per request, and accepts it only with:

| Where | Value |
| --- | --- |
| signature | one of the provider's keys at its `jwks_uri`; RS256, PS256, ES256 or EdDSA |
| header `typ` | `at+jwt` (an ID token or a grant is never accepted) |
| `iss` | the provider's issuer address, as in `OSO_OIDC_ISSUER` |
| `aud` | the address of what is called: `<BETTER_AUTH_URL>/api/mcp` or `<BETTER_AUTH_URL>/api/v1` (a token may name both), or `OSO_OIDC_API_AUDIENCE` when set |
| `sub` | the person, as in their ID tokens |
| `iat`, `exp` | when it was issued and when it ends; at most one hour apart |
| `oso_workspaces` | `"*"` for every workspace of the person, or a list of workspace addresses (slugs) |
| `oso_access` | `read-only` or `read-write` |
| `email`, `email_verified`, `name` | optional; OSO keeps the person's account in step with them, as at sign-in |

A token acts as its person, in one of the workspaces it names per call, with its access level and
never more than the person's roles in that workspace. A token that fails any check is answered
`401` without saying which, with a challenge naming
`<BETTER_AUTH_URL>/.well-known/oauth-protected-resource/api/mcp` (or `…/api/v1`), whose
`authorization_servers` names the provider, so a client finds the provider from OSO's address. OSO
keeps the provider's keys for ten minutes and fetches them again at once for a key it does not know.

OSO keeps nothing per token and asks the provider nothing about one, so a token revoked at the
provider still works until it ends: at most an hour. A deleted account and a lost membership or role
take effect on the next call. A person who calls with a token before ever signing in is let in only
on a pending invitation for the verified `email` the token carries; a workspace is never created over
the API or MCP.

A missing or unknown setting stops OSO at start with a message naming the setting; it never falls back
to local accounts. If the provider cannot be reached when OSO starts, OSO keeps trying and sign-in
works again once the provider answers. Running sessions are not affected while the provider is down.

Switching an installation that already has local accounts to `external` is not supported: those
accounts are not reachable while the source is `external`, and come back when it is set to local
again.

## In-app feedback

In-app feedback ([Sending feedback](feedback.md)) is **off by default**. A report sent in the app is
stored in this installation's own database: it reaches you, the operator, and nobody else. While it
is off, the app shows a **Report an issue on GitHub** link to the project's issues instead, and
`POST /api/feedback` and the feedback MCP tools are not there.

Turn it on only if you read and answer the reports people send: add `OSO_FEEDBACK_ENABLED=1` to
`.env` and apply it as described below. The install script does not ask about it.

An installation that had feedback before this setting existed shows the GitHub link after it updates,
until the setting is added. Its stored reports are kept, and are there again once it is on. Turning
it off later keeps them the same way (unless you set how long closed ones are kept, below).

**How long closed reports are kept.** By default, for good. To have them deleted, add
`OSO_FEEDBACK_RETENTION_DAYS` to `.env`, a whole number of days above zero:

```bash
OSO_FEEDBACK_RETENTION_DAYS=365
```

- A report is then deleted **permanently**, with its files and its conversation, that many days after
  it was closed (*Resolved* or *Closed without change*). The worker does it once a day, and the first
  run also deletes the reports that are already old enough, so take a
  [backup](#backups) first if you may want them.
- An open report is never deleted. One that is opened again counts from its next closing. A question
  on a closed report opens it too, and the reporter's answer closes it again.
- Any other value (`0`, `1.5`, `30d`) counts as not set: nothing is deleted, and the worker says so in
  its log when it starts (`setting-ignored`).
- It applies to stored reports also while in-app feedback is off.
- **My feedback** tells people the number of days, so give the app and the worker the same value. The
  compose file above does. With fewer than 30 days, a report is gone before the 30 days in which it can
  be reopened are over.

OSO sends no mail about reports: people see on **My feedback**, and by the number in the menu, that
something waits for them. Where an [external sign-in provider](#signing-in-through-your-own-identity-provider) sends such
mail, `OSO_OIDC_FEEDBACK_MAIL=1` makes **My feedback** say so; with the installation's own accounts the
setting is ignored.

## Files

People can add files to their records: pictures, manuals, receipts. **This is off until you say where the files are to be
kept**, because they are kept outside the database, and you have to look after that place as you do after the database.
Until then nothing about files is offered, and everything else works as it does without them. (Files attached to feedback
reports are something else; those stay in the database.)

**In this version only workshop equipment takes files**: on its [page](equipment.md#pictures-and-files) and
[through the API and MCP](api-and-mcp.md#files-of-a-record).

### Turning it on

**In a directory of the server.** Make a directory, name it in `.env`, and add the overlay to `COMPOSE_FILE`:

```bash
mkdir -p /srv/oso-files
```

```
COMPOSE_FILE=docker-compose.prod.yml:docker-compose.files.yml
OSO_FILES_PATH=/srv/oso-files
```

If `docker-compose.files.yml` is not beside your `docker-compose.prod.yml` yet, run the installer again, or download it from
the repository. **Every copy of the app and every worker must see this same directory.** On more than one server that means a
shared disk, or the other way:

**In an S3-compatible storage**, your own or a provider's. Make a bucket for OSO alone, which nobody else can read, and a key
that may read, write, list and delete in it:

```
OSO_FILE_STORE=s3
OSO_FILE_STORE_S3_ENDPOINT=https://storage.example.com
OSO_FILE_STORE_S3_REGION=us-east-1
OSO_FILE_STORE_S3_BUCKET=workshop-files
OSO_FILE_STORE_S3_ACCESS_KEY_ID=…
OSO_FILE_STORE_S3_SECRET_ACCESS_KEY=…
```

The region is `us-east-1` if you leave it out, which most storages accept; the others tell you theirs. People's browsers never
talk to the storage, only the app and the worker do.

Then apply it with `docker compose up -d`. If you run the app without the compose file, give the **same settings to the app and
the worker**; for a directory they are `OSO_FILE_STORE=directory` and `OSO_FILE_STORE_DIRECTORY=/the/path`.

**If nothing about files appears**, look at the log: a setting that is wrong or missing is named there in a line with
`setting-ignored` (its value is not written), and OSO runs on without files.

### What it needs

- **The largest file** is 25 MB; `OSO_FILE_MAX_MB` changes that. A reverse proxy often has a limit of its own, which has to be
  at least as high (nginx: `client_max_body_size`; Caddy has none).
- **Room for uploads on their way.** Each copy of the app takes at most four at a time and keeps them in its temporary
  directory meanwhile: four times the largest file, 100 MB unless you change it.
- **Memory for the worker.** It makes smaller versions of each picture, one picture at a time. For most this takes little; the
  largest it takes, 50 megapixels, can need about 400 MB. If you limit the worker's memory, allow for that.

How much space each workspace's files take is shown in its **Settings → General**. There is no limit on it.

### Good to know

- **Files are not searched for viruses.** Only pictures (JPEG, PNG, WebP and GIF) are shown in the browser; anything else is
  downloaded, and never opened as a page of OSO. What is in a file, people should trust as far as they trust who added it.
- **Pictures lose their hidden data when they are added**: where they were taken, with what camera, comments and the like. The
  picture itself stays as sharp as it was. HEIC pictures, as some phones make them, are refused with a request to save
  them as JPEG.
- **Deleted files** go from the storage within minutes. When the storage cannot be reached they wait, and the log says
  `stored-files-not-deleted` if that goes on for hours.
- **While the storage is away**, only files are not available. Everything else works.
- **Turning it off** again deletes nothing: take the settings out, and the files are there when you put them back.

### Backing up and restoring

**Back the files up together with the database**: the database says which file belongs to what, the directory or the
bucket holds their contents, and neither is of use without the other. Copy the database first and the files after it, so that
every file the copy of the database knows is in the copy of the files.

**Before you start OSO on an older copy of the database**, set `OSO_FILE_STORE_CLEAN_UP=off`. Every night OSO removes files that
it finds in the storage and not in the database, and after going back to an earlier day every file added since is one. It takes only
files older than a day, and stops by itself when there are more than 50 (`file-clean-up-stopped` in the log), but do not rely
on that. Once you are sure that you will not go forward again, set it to `all` for one night to have those files removed,
and then take the setting out.

**Do not run a copy of your database against the same storage**, for instance to try something out: to OSO the two are one
installation, and what you delete in one is gone from both. Give the copy a storage of its own, or none.

**To move to another storage**, stop OSO, copy everything under the same names, change the settings and start it again.

## Error Reports

OSO can report its unexpected errors to an error tracker of yours, so that you learn of them without
reading the log. This is **off by default, and there is no default address**: unless you set it up, nothing
is sent to anybody, and nothing ever goes to OSO's author.

You need an address that takes events in PostHog's format, your own installation of it or an account you
have there. Add to `.env`:

```bash
OSO_TELEMETRY=errors
OSO_TELEMETRY_URL=https://errors.example.com
OSO_TELEMETRY_TOKEN=the-token-of-your-project
OSO_TELEMETRY_UNIT=workshop
```

| Setting | Meaning |
| --- | --- |
| `OSO_TELEMETRY` | `off` (the default), `errors`, or `all`: errors and [counted use](#counted-use). |
| `OSO_TELEMETRY_URL` | The address of your error tracker, without the path of an endpoint. Reports go there and nowhere else. |
| `OSO_TELEMETRY_TOKEN` | The token of your project there, which every report carries. |
| `OSO_TELEMETRY_UNIT` | A name for this installation, to tell several apart: letters, digits, `_` and `-`. Left out, it is `unnamed`. |

Give the app and the worker the same values; the compose file above does. When it is on, both say so in
their log as they start (`telemetry-on`).

**What a report holds:**

- the kind of error and its code, such as `TypeError` or `P2010`;
- the places in OSO's own code where it happened;
- the route as a pattern, such as `/w/[workspaceSlug]/parts`, never the address somebody was at, or the kind
  of background job;
- the name of your installation, OSO's version, and whether it was the app, the worker or somebody's browser.

**What it never holds:** names, email addresses, anything people typed or stored, file names, links, prices,
quantities, identifiers of people or things, or who was signed in. The error's own message goes along only when
it is one of a fixed list of sentences that hold no value. The full message is in your own log.

**Browsers.** Errors in the browser of somebody who is signed in are reported too. The browser sends them to
OSO itself, never to your error tracker, and OSO checks them and passes them on in the same form, without
saying whose browser it was. Pages that people see without signing in report nothing, and nothing is stored
in the browser. The places are those of the built scripts, not of OSO's source.

**It never gets in the way.** A report is sent in the background. One that cannot be sent is lost, and the
log says so once (`telemetry-not-sent`). With a wrong setting OSO runs as usual, reports nothing, and names the
setting in its log (`setting-ignored`).

### Counted Use

If you run OSO for several workspaces, you can also count which parts of it are used. This too is **off by
default**. Add to the settings above:

```bash
OSO_TELEMETRY=all
OSO_TELEMETRY_KEY=a-long-random-secret
```

`OSO_TELEMETRY_KEY` is a secret of at least 32 characters, for example from `openssl rand -hex 32`. OSO makes a
code from it and each workspace, which stands in the events in place of the workspace. Keep the key as it is: with
another one, every workspace counts as a new one. Without a key, nothing is sent, errors included.

**What is counted**, once it is done: a workspace is created, somebody is invited or joins, a part is created
(by hand or from which supplier's data), stock is added by hand, a stock-take is posted, a shopping list becomes
an order, an order is placed, a delivery is received, a design is created, a build is started or completed,
feedback is sent.

**What an event holds:** which of these it was, whether it was done in the app, through MCP or through the REST
API, the workspace's code, the time, the name of your installation and OSO's version. It does not name anybody, and it does
not say who in the workspace did it or what it was about. It is not anonymous: a workspace is often one person.

**Each workspace can say no.** Its administrators find the switch in **Settings → General**, which is there only
where use is counted. It is on at the start; tell the people in your workspaces about it. Switched off, new events stop at once;
what was sent before stays where you sent it. The switch does not cover errors, nor feedback sent from outside
a workspace.

## Everyday Management

Run these from the install directory. They read the compose file list from `.env`
(the `COMPOSE_FILE` key), so no `-f` flags are needed:

```bash
# View logs
docker compose logs -f

# Apply configuration changes / update to the latest image
docker compose pull && docker compose run --rm migrate && docker compose up -d --remove-orphans

# Stop everything
docker compose down
```

Re-running the installer is safe and doubles as a reconfigure step: it re-runs the interview
with your current `.env` values pre-filled as defaults, so you can change individual settings
(or press Enter/OK to keep each one). Only the keys you change are written — any other keys in
`.env` are preserved — and then it refreshes the compose files, migrates the database and restarts
the stack.

## Connecting to a Database on a Shared Docker Network

By default the app reaches PostgreSQL over a network address — either a port published on
the host, or `host.docker.internal` for a database running on the host outside Docker.

If you prefer **not to publish any database port** and instead run PostgreSQL as a
container on a dedicated Docker network, the deployment can join that network directly:

1. Create the network and attach your PostgreSQL container to it, for example:

   ```bash
   docker network create oso
   docker network connect oso <your-postgres-container>
   ```

2. When the installer asks *"Is PostgreSQL on a shared Docker network?"*, answer **yes**
   and give the network name (default `oso`). It offers to create the network for you if it
   does not exist yet.
3. Set `DATABASE_URL` to use the PostgreSQL **container name** as the host and its internal
   port, e.g. `postgresql://oso:password@oso-postgres:5432/ohm_sweet_ohm?schema=public`.

Under the hood this enables an optional overlay (`docker-compose.network.yml`) by setting
`COMPOSE_FILE=docker-compose.prod.yml:docker-compose.network.yml` and `OSO_DB_NETWORK` in
`.env`. To toggle it on an existing install, edit those two keys in `.env` and run
`docker compose up -d`. No database port is exposed to the host in this mode.

## Database roles

OSO uses **two database roles**, so that the running app holds as few rights as it can:

- **The migration role** owns the tables. It is the role in `DATABASE_URL`. Only the migration
  step (the `migrate` service) connects with it.
- **The app's role** can read and write rows and nothing else. It cannot create, change or drop a
  table, and the database itself shows it only the rows of the workspace a request is acting for
  (row-level security), so one workspace's data stays apart from another's even if the app has a
  defect. The app and the worker connect with it.

**You normally do nothing.** The migration step creates the app's role the first time it runs —
on a new installation and on the first update of an existing one — and checks it on every update.
The role is named after your database with `_app` added (database `ohm_sweet_ohm` gives the role
`ohm_sweet_ohm_app`), and its password is derived from the password in `DATABASE_URL`, so there is
nothing new to store. If you change the password of the role in `DATABASE_URL`, the next run of the
migration step brings the app's role back in step.

The step also **closes the database to every other role of the server**: only the two roles above
(and superusers) can connect to it. If you have another role that reads this database — for
monitoring or backups — and it is not a superuser, grant it access again by name:
`GRANT CONNECT ON DATABASE "<database>" TO "<role>";`.

Optional settings in `.env`:

| Setting | What it does |
| --- | --- |
| `OSO_APP_DATABASE_ROLE` | Another name for the app's role, in place of `<database>_app`. The password is still derived. |
| `OSO_APP_DATABASE_URL` | A complete connection string for the app's role. You choose the name and the password; nothing is derived, and OSO never changes that role's password. |

### Several installations on one PostgreSQL server

Each installation needs **its own database**. Roles belong to the whole server, so each
installation also gets **its own app role**: the default name follows the database's name, which
the server keeps unique. The migration step refuses a role that already has access to another
database of the server, and closes each database to the other installations' roles, so one
installation's roles cannot connect to another's database.

### Creating the app's role by hand

If the role in `DATABASE_URL` may not create roles, the migration step stops with a message that
names the role it wanted to create, and nothing else changes: the running version keeps working.
Create the role yourself, as a role that may (a superuser, for example):

```sql
CREATE ROLE "ohm_sweet_ohm_app" LOGIN PASSWORD 'a-long-random-password';
```

Then put its connection string in `.env` — the same host, port and database as `DATABASE_URL`,
with the new role's name and password — and run the migration step again:

```bash
OSO_APP_DATABASE_URL=postgresql://ohm_sweet_ohm_app:a-long-random-password@db-host:5432/ohm_sweet_ohm?schema=public
```

```bash
docker compose run --rm migrate && docker compose up -d --remove-orphans
```

The step gives the role its rights (you do not grant anything yourself) and checks it. It refuses a
role that could get around the restrictions: a superuser, a role with `BYPASSRLS`, the role of
`DATABASE_URL` itself or a member of it. Create the role with `LOGIN` and nothing else.

If the role in `DATABASE_URL` is not the database's owner, the step cannot close the database to
other roles and says so in its output (`database-open-to-other-roles`); everything else works. Run
`REVOKE CONNECT ON DATABASE "<database>" FROM PUBLIC;` as the database's owner, then
`GRANT CONNECT ON DATABASE "<database>" TO` the two roles.

### Keeping the owner's password away from the app

By default the app's containers still receive `DATABASE_URL` in their environment (they derive
their own role's connection from it) but never connect with it. To keep the owner's credentials
out of the running app altogether, set `OSO_APP_DATABASE_URL` and give `DATABASE_URL` only to the
migration step — in your own compose file or orchestrator; the app and the worker start with
`OSO_APP_DATABASE_URL` alone.

The app reports itself **not ready** (`GET /api/health/ready`) while it is connected with a role
that the restrictions do not bind, for example when `OSO_APP_DATABASE_URL` points at the owner.

## Encrypting Supplier Credentials

The DigiKey and TME credentials that a workspace saves in **Settings > Integrations** can be stored
encrypted, with a secret from `.env`. A copy or a backup of the database alone then does not give them
away. An installation made with the current installer has this from the start; an older one keeps
storing them as entered until you turn it on.

The setting is `OSO_SUPPLIER_CREDENTIALS_SECRET`, at least 32 random characters
(`openssl rand -base64 48` makes one). Each installation has its own. The migration step
(`docker compose run --rm migrate`) rewrites what is already stored, each time to what the settings ask
for, and says so in its log line `supplier-credentials-ready`: how many it has rewritten, and how many it
could not read.

**To turn it on:**

1. Update first, and let the new version start. A version from before this setting would send the
   encrypted text to the supplier.
2. Put the secret in `.env` and run the update command once more:

   ```bash
   docker compose pull && docker compose run --rm migrate && docker compose up -d --remove-orphans
   ```

   Until the app has restarted, a few seconds, a supplier search can say that credentials are missing.

**Keep the secret** where you keep your other passwords, not only next to the database's backups. If it is
lost, or a backup is restored without it, only these credentials are affected: a supplier search says that
they are missing, and Settings > Integrations asks for them again.

**To replace the secret:** put the new one in `OSO_SUPPLIER_CREDENTIALS_SECRET` and the old one in
`OSO_SUPPLIER_CREDENTIALS_OTHER_SECRET`, which is only read with. Run the update command, and then
`docker compose run --rm migrate` once more, for credentials that somebody saved while the app was being
replaced. Then take the old one out.

**To turn it off**, which you also have to do **before you go back to a version from before this
setting:** move the secret to `OSO_SUPPLIER_CREDENTIALS_OTHER_SECRET`, leave
`OSO_SUPPLIER_CREDENTIALS_SECRET` empty, run the update command and then `docker compose run --rm migrate`
once more. The credentials are stored as entered again, and you can take the secret out.

**With several copies of the app** no copy has to miss a credential at any moment: before you turn it on
or replace the secret, give every copy the new secret as `OSO_SUPPLIER_CREDENTIALS_OTHER_SECRET` first, and
go on once they all run with it.

Copies of the database that you made before keep the credentials as they were entered. To be sure, make new
ones at the supplier once encryption is on.

## Updates

New images are published only when a new **release** is tagged, so `latest` always points at
the newest release (never at an in-progress `main` commit). The deployment tracks `latest`, so
you update on your own schedule with the update command above:

```bash
docker compose pull && docker compose run --rm migrate && docker compose up -d --remove-orphans
```

The running version is shown at the bottom of the app's left sidebar (e.g. `OSO v1.4.0`) while the
sidebar is not collapsed, so you can see at a glance which release is deployed.

An update applies any new database changes on its own, in three steps:

1. **`pull`** downloads the new image; nothing running changes yet.
2. **`run --rm migrate`** applies the new version's database migrations, makes sure the app's
   database role is in place ([Database roles](#database-roles)), brings the stored supplier
   credentials to [what the settings ask for](#encrypting-supplier-credentials) and exits, while the running app
   keeps serving: a migration only adds to the schema, so the version before it works against the
   new one. If it fails, the `&&` stops there and the running version stays as it was.
3. **`up -d`** replaces the app and the worker. Each old container is stopped cleanly: the app
   takes no new requests and finishes the ones it is serving, the worker finishes the jobs it has
   in hand (or gives them back to the queue after 25 seconds). The app is unreachable only while
   the new one starts, a few seconds. Pages people have open go on working
   ([When OSO is updated while you work](index.md#when-oso-is-updated-while-you-work)).

The shorter `docker compose pull && docker compose up -d --remove-orphans` also works: the
`migrate` service runs before the new app and worker start, but Compose stops the old ones first,
so the app is down for the whole migration.

The app does not migrate the database when it starts, and it reports itself ready only once the
schema has every migration it needs (see [Running more than one copy](#running-more-than-one-copy)).

**Installations from an earlier installer** keep updating with the command they always used: their
compose file still migrates when the app starts. Re-run the installer once (it keeps your `.env`)
to switch to the separate migration step and the shorter stop.

To hear about new releases, watch the repository's releases on GitHub (*Watch → Custom →
Releases*).

**There are no automatic updates.** Earlier installs could switch on a
[Watchtower](https://containrrr.dev/watchtower/) container that pulled new images on its own.
Watchtower is no longer maintained, so it was removed. If your `.env` still says
`COMPOSE_PROFILES=autoupdate`, the stack keeps starting normally — the setting no longer
starts anything, and you can clear it. The first `docker compose up -d --remove-orphans` (or a
re-run of the installer, which also clears the setting) removes the old Watchtower container;
without `--remove-orphans`, Compose only warns that it found it.

## Running More Than One Copy

The app can run as several copies against one database — two web processes behind one address, two
workers, or the old and the new version side by side during an update. The stack above runs one of
each; running more is up to you (your own compose file, several servers, or an orchestrator such as
Kubernetes). What OSO provides for it:

- **Two health addresses**, which need no sign-in and say nothing beyond the status:
  - `GET /api/health/live` answers `200 {"status":"alive"}` while the process is up. Restart a
    copy that stops answering.
  - `GET /api/health/ready` answers `200 {"status":"ready"}` once the database answers and has
    every migration this version needs, and `503 {"status":"not-ready"}` otherwise. Send requests
    to a copy only while it is ready. The stack's health check uses it.
- **The migration step is a command of the image**: `pnpm migrate` (the `migrate` service). Run
  it once per update, before the new version starts; it is safe to run again. It also creates and
  checks the app's database role ([Database roles](#database-roles)); it is the only thing that
  connects as the role in `DATABASE_URL`.
- **A clean stop.** On `SIGTERM` the web process takes no new requests and finishes the ones it is
  serving; the worker takes no new jobs, finishes the ones in hand within 25 seconds
  (`OSO_WORKER_STOP_TIMEOUT_MS`) and gives back any still running, which another copy then does.
  Give the containers time to stop: the compose file allows 30 seconds for the app and 40 for the
  worker.
- **Nothing a request relies on lives in one copy's memory.** Sign-in and feedback limits are
  counted in the database; what one copy signs (sessions, MCP questions in progress), any other
  copy with the same `BETTER_AUTH_SECRET` accepts. What stays per copy is only a cache or a
  safeguard of that process's own memory.
- **All configuration comes from the environment**, and nothing that must survive is written to
  the container's disk. [Files](#files), if you keep any, are in a directory that all copies share, or in a storage of their own. Give every copy the same `.env` — above all the same `DATABASE_URL` and
  `BETTER_AUTH_SECRET`.

## Rolling Back

Pin a specific image instead of `latest` by setting `OSO_IMAGE_TAG` in `.env` to a specific
build — either a version tag (e.g. `1.4.0`) or a commit tag (e.g. `sha-a1b2c3d`) — then run
`up -d`. The pin holds until you change it. The previous release works against the schema the
newer one left, because a release's migrations only add to it; its migration step finds nothing
to do. One thing comes first if you encrypt supplier credentials and go back to a version from before that
setting: [turn it off](#encrypting-supplier-credentials).

## HTTPS with a Reverse Proxy

The app itself serves plain HTTP on `OSO_HTTP_PORT`. To reach it over HTTPS on your own
domain, put a **reverse proxy** in front of it: the proxy holds the TLS certificate, answers
on ports 80 and 443, and forwards each request to the app's port. OSO ships no proxy of its
own — you install and run the one you prefer, and the OSO stack stays as it is.

### What OSO needs from you

1. **`BETTER_AUTH_URL` is the public HTTPS URL**, exactly as people type it in the browser,
   with no trailing slash — for example `BETTER_AUTH_URL="https://oso.example.com"`.
   Sign-in checks that each request comes from this address, and when the URL starts with
   `https://` the session cookies are marked secure, so the browser only sends them over
   HTTPS.
2. **The proxy forwards to the app's host port** — `http://127.0.0.1:3000` with the default
   `OSO_HTTP_PORT` — and passes the original `Host` header through. Caddy, Traefik, and the
   nginx example below all do this.
3. **Everyone uses the HTTPS address.** Once `BETTER_AUTH_URL` is `https://…`, signing in
   through the old `http://your-server:3000` address no longer works. That is expected: use
   the proxy's address, also on your home network.

The claude.ai custom connector ([API and MCP](api-and-mcp.md#claudeai-custom-connector)) relies on
the same setting: OSO builds its sign-in addresses for connected apps from `BETTER_AUTH_URL`, and
claude.ai reaches them from the internet — `/api/mcp`, `/.well-known/…`, `/oauth/authorize` and
`/api/oauth/…` must all be forwarded to the app, as a proxy forwarding everything does.

With in-app feedback on, feedback from people who are not signed in is rate-limited by their network address, read from the
**last** value of `X-Forwarded-For` — the one your proxy appends (`$proxy_add_x_forwarded_for` in
the nginx example). A proxy that replaces the header instead, or none at all, leaves the per-address
limit to whatever the client claims; the instance-wide limit on such reports still holds
([Sending feedback](feedback.md#what-happens-next)).

After changing `BETTER_AUTH_URL`, apply it:

```bash
docker compose up -d
```

### Keep the app port off the network (recommended)

By default the app's port is published on every network interface of the server, so the app
can still be reached over plain HTTP, around the proxy. When the proxy runs on the same server
(outside Docker), publish the port on the loopback address only, by setting this in `.env`:

```bash
OSO_HTTP_PORT=127.0.0.1:3000
```

Then run `docker compose up -d`. The proxy still reaches `127.0.0.1:3000`; nothing else can.

### Recommended: Caddy

[Caddy](https://caddyserver.com/) gets and renews a free
[Let's Encrypt](https://letsencrypt.org/) certificate on its own, with no extra setup. It
needs:

- a **domain name** whose DNS record points at your server's public IP address, and
- **ports 80 and 443** reachable from the internet (forwarded from your router to the
  server, for a server at home) — Let's Encrypt connects to them to check that you control
  the domain.

Install Caddy on the server with your system's package manager — on Debian, Ubuntu, and
Raspberry Pi OS follow [Caddy's install guide](https://caddyserver.com/docs/install) — then
replace the contents of `/etc/caddy/Caddyfile` with:

```text
oso.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Use your own domain and, if you changed `OSO_HTTP_PORT`, its port. Reload Caddy:

```bash
sudo systemctl reload caddy
```

Open `https://oso.example.com`. The first request can take a few seconds while the
certificate is issued; `journalctl -u caddy` shows what Caddy is doing if it fails.

**Only on your home network, without a public domain?** Let's Encrypt cannot reach a server
that is not on the internet. Caddy can instead issue a certificate from its own local
authority — write `tls internal` inside the site block — but each browser then warns about
the certificate until you install Caddy's root certificate on that computer
(`caddy trust` explains how).

### Alternatives

Any reverse proxy works as long as it meets the three points under
[What OSO needs from you](#what-oso-needs-from-you).

- **nginx** does not get certificates by itself; pair it with
  [Certbot](https://certbot.eff.org/), which obtains the Let's Encrypt certificate and
  edits the nginx configuration for you. The site block forwards to the app like this:

  ```nginx
  server {
      server_name oso.example.com;

      location / {
          proxy_pass http://127.0.0.1:3000;
          proxy_set_header Host $host;
          proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
          proxy_set_header X-Forwarded-Proto $scheme;
      }

      # listen 443 ssl; and the certificate lines are added by Certbot.
  }
  ```

- **Traefik**, or a proxy you already run **in a Docker container**: a proxy inside Docker
  cannot reach `127.0.0.1` on the host. Either forward to the host's address (on Linux,
  `host.docker.internal` works when the proxy container is started with
  `--add-host=host.docker.internal:host-gateway`) and leave `OSO_HTTP_PORT` on all
  interfaces, or attach the proxy to the same shared Docker network as OSO (see
  [Connecting to a Database on a Shared Docker Network](#connecting-to-a-database-on-a-shared-docker-network))
  and forward to the app container by its name on port `3000` — `docker compose ps` in the
  install directory shows the name.

### Security headers

OSO sends a few standard security headers with every answer, so your proxy does not have to add them: no other page can show
OSO in a frame (`Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`), a file is only taken for the
type it is sent as (`X-Content-Type-Options`), and a site you follow a link to learns at most the address of your
installation, not the page (`Referrer-Policy`).

**HTTPS only (HSTS)** is not sent by OSO, because it is a decision about your server's name and not only about OSO: a browser
that has seen it opens **everything under that name** over HTTPS only, on every port, and remembers it for as long as the header
says. If every service under the name OSO uses has HTTPS, you can turn it on in the proxy. In Caddy, inside the site block:

```text
header Strict-Transport-Security "max-age=31536000"
```

**OSO inside a dashboard.** If you show OSO in a frame of another page, such as a home automation dashboard, allow that page
in the proxy. In Caddy, with the dashboard's address in place of the example:

```text
reverse_proxy 127.0.0.1:3000 {
    header_down -X-Frame-Options
    header_down Content-Security-Policy "frame-ancestors 'none'" "frame-ancestors https://dashboard.example.com"
}
```

The second line changes only that part of the header, so the stricter rules OSO sends with a file attached to feedback stay. Signing in
works in a frame only when both addresses belong to the same domain, or are the same host with another port.

### The API and MCP server

The [REST API and MCP server](api-and-mcp.md) are part of the app: `/api/v1` and `/api/mcp` are
paths on the same address, served by the same container. The reverse proxy above already forwards
them, and **nothing extra is published** — no other port, container or proxy rule. Both refuse any
request without a valid personal API token (or, with your own identity provider, the provider's
access token), so a signed-in browser alone cannot call them.

Two things are worth knowing:

- An MCP client on another computer reaches OSO at the same HTTPS address you use in the browser.
  A **claude.ai custom connector** is called from Claude's servers, so it works only if that
  address is reachable from the internet; an instance kept to your home network can still be used
  from Claude Code or Claude Desktop on that network.
- Requests to `/api/mcp` are short, ordinary `POST` requests answered with JSON (no long-lived
  streams), so the proxy needs no special timeout or buffering settings for them.

## Backups

**Database backups** are your responsibility, since you own the database. Back it up with
your usual PostgreSQL tooling. If you keep [files](#files), they belong to the same backup. Keep a copy of `.env` as well, in another place: without
`OSO_SUPPLIER_CREDENTIALS_SECRET` a restored database asks for the
[supplier credentials](#encrypting-supplier-credentials) again.

**After an update of PostgreSQL itself** (a newer image or package), its log may warn that the
collation `und-x-icu` "has version mismatch". The library that says how names are sorted has changed,
and the indexes on names were built with the old one. Build them again, once, as a superuser of the
server and connected to OSO's database:

```sql
REINDEX DATABASE ohm_sweet_ohm;   -- your database's name
ALTER COLLATION pg_catalog."und-x-icu" REFRESH VERSION;
```
