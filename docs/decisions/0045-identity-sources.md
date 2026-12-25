# ADR 0045 — Identity sources: local accounts or an external OpenID Connect provider

**Status:** Accepted
**Date:** 2026-12-18
**Amends:** [ADR 0006](0006-authentication-provider.md),
[ADR 0007](0007-workspace-registration-and-routing.md), [ADR 0030](0030-public-api-and-mcp.md),
[ADR 0031](0031-oauth-for-the-mcp-connector.md), [ADR 0032](0032-mcp-sdk-v2-and-workspace-scope.md)

Decided by the owner on 2026-12-18 in the project conversation, recorded in #545 and written down
here. A statement marked **(the owner, 2026-12-18)** is his decision. A statement marked
**(reading)** is this ADR's own: the most reasonable way to carry a decision out where the owner did
not speak. An issue that builds a reading may refine it, with the reason in its pull request and
this ADR updated in the same change.

This ADR decides; it builds nothing. Until the issue named beside a part has merged
(§ *Who builds what*), the code and the user guide describe an installation that keeps its own
accounts, and that is all the app can do.

## Context

An installation keeps its own accounts: it registers people, stores their passwords and signs them
in (ADR 0006, ADR 0007). It is also its own OAuth authorization server for connected apps and issues
its own API tokens (ADR 0030, ADR 0031, ADR 0032). That is right for a single installation.

It does not fit an installation that is part of a larger setup with a sign-in system of its own,
where a person has one account for several applications, or for several OhmSweetOhm installations.
There the person's credentials, their profile and the apps they connected belong to that system, and
an installation that kept a second copy of any of them would be a second answer to the same
question.

What is *not* in question: memberships, roles and permissions decide access to a workspace
(ADR 0005); every call acts in exactly one workspace and a credential's reach is a hard boundary
(ADR 0032); the sign-in library stays Better Auth (ADR 0006).

## Decision

### 1. Two sources of identity, chosen by configuration

- **An installation has exactly one identity source: *local* or *external*** (the owner,
  2026-12-18). *Local* is the default and behaves as today, including connected apps, API tokens,
  sign-up invitations and the registration switch. *External* takes identity from one OpenID Connect
  provider. Never both at once.
- **The provider says who someone is, never what they may do** (the owner, 2026-12-18). Access to a
  workspace is decided by memberships and roles in the app, in both modes.
- **The app knows an issuer at an address, and nothing else about it** (the owner, 2026-12-18).
  Nothing in the app knows a particular provider: no provider-specific call, setting or branch.
- **The source is configuration, read when the process starts** (reading):

  | Setting | Meaning |
  | --- | --- |
  | `OSO_IDENTITY_SOURCE` | `local` or `external`. Absent or empty means `local`. |
  | `OSO_OIDC_ISSUER` | The provider's issuer address. `https`; plain `http` only on a loopback address, for tests and development. |
  | `OSO_OIDC_CLIENT_ID`, `OSO_OIDC_CLIENT_SECRET` | The app's credentials at the provider. |
  | `OSO_OIDC_ACCOUNT_URL` | The address of a person's account at the provider (§ 8). |
  | `OSO_OIDC_NEW_WORKSPACE_URL` | Optional. Where *New workspace* leads (§ 6). |
  | `OSO_OIDC_WORKSPACES_URL` | Optional. The person's full list of workspaces at the provider (*As built by #603*). |
  | `OSO_OIDC_FEEDBACK_MAIL` | Optional. `1`: the provider sends mail about a person's feedback reports, and *My feedback* says so with a link to the account (#655, ADR 0041). |
  | `OSO_OIDC_API_AUDIENCE` | Optional. One more audience accepted on access tokens (§ 7). |

  The `OSO_OIDC_…` settings are read only in external mode. `BETTER_AUTH_URL` stays the one public
  address setting and `BETTER_AUTH_SECRET` stays as it is.
- **A wrong configuration stops the process; it never falls back to local** (reading). An unknown
  value of `OSO_IDENTITY_SOURCE`, or external mode without its issuer, client credentials, account
  address or public address, is refused at start with a message that names the setting. Falling
  back would open local registration on an installation that was meant to have none.
- **It is not a runtime setting** (reading). It is not stored in the database and no screen changes
  it: in external mode nobody administers the installation from inside the app (§ 9), and a source
  that could be switched from a screen would be a way around the provider.
- **One function answers "which source"**, as `registration.ts` answers whether registration is
  open, and everything else asks it.

### 2. What the app requires of the provider

The external source speaks OpenID Connect (the owner, 2026-12-18). The app requires (reading):

- **Discovery** (OpenID Connect Discovery 1.0) at `<issuer>/.well-known/openid-configuration`,
  whose `issuer` equals the configured address and which names the authorization endpoint, the
  token endpoint and `jwks_uri`. An `end_session_endpoint` is optional (§ 5).
- **The authorization code flow with PKCE (S256)**, the client authenticating with its secret, the
  scopes `openid email profile`, and an ID token that echoes the request's `nonce`.
- **ID tokens signed with an asymmetric key** published at `jwks_uri`.
- **Three things about the person, in the ID token:**
  - `sub`: an identifier that is stable for the person and never given to anyone else;
  - `email` with `email_verified: true`: an address the provider has verified, reported for at most
    one person at a time;
  - `name`: optional. Without it the app shows the email, as it does today for an account without
    a name.
- **Two addresses registered for the app at the provider:** the redirect address
  `<public address>/api/auth/callback/oidc` and the return address after sign-out
  `<public address>/signed-out`.
- **For creating workspaces**, the grant of § 6; **for MCP and the REST API**, the access tokens of
  § 7. Both are plain signed tokens under the provider's published keys, so that the app needs no
  call to the provider to check one.

The app asks the provider for nothing else and offers it nothing: no user-information polling, no
provisioning interface, no notification endpoint.

### 3. The account row

- **The account row in external mode is a local record**, created on arrival, keyed by the
  provider's stable identifier for the person, with the email and name the provider reports and no
  password. Memberships, roles and history hang on it as on any account (the owner, 2026-12-18).
- **The models stay as they are** (reading). A person in external mode is a `User` row with one
  `Account` row of the sign-in library, whose `providerId` is `oidc` and which holds no password.
  The owner allowed accounts and identity to be remodelled (2026-12-18); nothing here gains from
  it, and local mode has to keep its rows, so the freedom is not used.
- **The key is the issuer and the subject together** (reading): `Account.accountId` holds the
  issuer, a space and the `sub`, built by one function that sign-in and token verification share.
  A `sub` is unique only within its issuer, so a row made for one issuer never answers to another.
  `(providerId, accountId)` becomes unique in the database, so that two first arrivals of one
  person at the same moment cannot make two rows.
- **A row is found by that key and by nothing else. Never by email** (reading). An email address
  can pass from one person to another; a row that answered to an email would pass with it. The
  library's linking of accounts by email is off in external mode.
- **The row follows the provider at every sign-in**: its email (lower-cased), its verified flag and
  its name are overwritten with what the ID token reports. An access token that carries `email`,
  `email_verified` and `name` (§ 7) updates the row the same way when they differ. Nothing in the
  app edits them in external mode. Between two arrivals the row can be out of date, for at most the
  life of a session (§ 5) for a person who uses the screens.
- **An address held by a stale row is taken from it** (reading). `User.email` stays unique. When a
  person arrives with a verified email that another person's row still holds, that row is out of
  date by definition, because the provider reports an address for one person at a time. Before the
  arriving person's row is looked up or created, the other row's email is replaced with a
  placeholder that cannot be an address (its own id at `stale.invalid`) and its verified flag is
  cleared; that row is corrected at its person's next arrival. The placeholder admits nobody: an
  invitation is matched against what the provider reports now (§ 4), never against a stored
  address.
- **Of what the provider hands over at sign-in, the app keeps only the ID token**, as the hint for
  signing out there (§ 5). It asks for no offline access and stores no access or refresh token of
  the provider.
- **The deletion mark of ADR 0040 is honoured in both modes**: a row with `deletedAt` gets no
  session and its person's access tokens are refused, and the worker purges it as today. In
  external mode nothing inside the app sets the mark (§ 9).

### 4. Admission

- **In external mode only a person with one of three grounds is let in** (the owner, 2026-12-18):
  1. **a membership** in this installation: the person's row exists and is a member of at least one
     workspace, archived ones included;
  2. **a pending workspace invitation** (#58) for the verified email the provider reports at this
     arrival, compared without regard to case; one that is cancelled, used or expired is not
     pending;
  3. **a valid workspace creation grant** for this person (§ 6), presented with this arrival.

  **Anyone else is refused and no account row is created** (the owner, 2026-12-18).
- **An email the provider does not report as verified is refused before the grounds are looked
  at** (reading), whatever the person's memberships: the row would otherwise carry an address
  nobody checked.
- **The rule is applied at every sign-in, the first and every later one, before a row is created
  and before a session is made** (reading). A person who has lost their last membership is refused
  at their next sign-in; their row stays as it is. A row with the deletion mark is refused whatever
  its grounds.
- **It applies to a first arrival by access token as to a first sign-in** (§ 7). A token cannot
  carry a grant, so for a person without a row the only ground there is an invitation, and it needs
  the token's `email` and `email_verified` claims.
- **A refusal writes nothing.**
- **What a refused person sees** (reading): a page of the app with no form, in plain words, never
  an error code alone:
  - *no access*: this account has no workspace and no invitation in this installation;
  - *email not verified*: the address has to be verified at the provider first;
  - *sign-in did not complete*: for a technical failure, with a way to try again.

  Each offers the link to the person's account at the provider (§ 8) and *Use another account*,
  which goes through the provider's sign-out when it has one (§ 5). These pages never send the
  browser to the provider by themselves, so a refusal cannot loop. A deleted account sees *no
  access*.

### 5. Signing in, sessions and signing out

- **In external mode the app has no registration, sign-in form or password pages of its own** (the
  owner, 2026-12-18). The sign-up page, sign-up invitation links and the library's email and
  password endpoints are off, and so are its endpoints that would change an account's email or
  password, delete the account, or link or unlink a provider. Off means refused server-side, not
  only hidden.
- **A visit without a session goes straight to the provider** and comes back to the page that was
  asked for, when that is a path of this installation; otherwise to the usual landing page
  (ADR 0007). Nothing is shown in between: `/sign-in` has no form and only passes the browser on.
  The pages that must not pass it on, the refusals of § 4 and the signed-out page, are addresses of
  their own.
- **On return the library checks** the `state`, the PKCE verifier, the `nonce`, the ID token's
  signature against the provider's keys, its issuer and its audience. An ID token that cannot be
  verified is never decoded and trusted instead. Then the admission rule runs (§ 4), the row is
  found or created (§ 3) and a session is made.
- **Sessions after sign-in are the app's own, as today**: the same cookie, the same table, the same
  checks on every request. Roles and permissions are unchanged.
- **In external mode a session lives 24 hours from sign-in and is not extended** (reading). Local
  mode keeps today's sessions. When it ends, the next page view goes to the provider and comes
  straight back if the person is still signed in there, so the cost is one redirect a day. The
  reason is that the app hears nothing from the provider between sign-ins: with today's sessions,
  which extend themselves while they are used, a person removed at the provider would keep access
  for as long as they kept using the app. 24 hours is a constant, not a setting.
- **Between sign-ins the app does not follow the provider's session** (reading): no back-channel
  sign-out, no refresh token, no polling. Whoever must be cut off sooner than a session's end is
  cut off in the installation's database, outside the app (§ 9): the session rows, or the deletion
  mark.
- **Sign-out ends the app's session and then signs the person out at the provider** (reading), by
  sending the browser to the provider's `end_session_endpoint` (OpenID Connect RP-Initiated Logout
  1.0) with the stored ID token as the hint, returning to the app's signed-out page
  (`/signed-out`), which offers *Sign in* and sends the browser nowhere by itself. A person who
  pressed *Sign out* on a shared computer must not be one click from being signed in again. When
  the provider names no such endpoint, the signed-out page says that the person may still be signed
  in at the provider.
- **When the provider cannot be reached**: running sessions are not affected; a new sign-in ends on
  the *sign-in did not complete* page; access tokens keep being verified with the keys already
  fetched (§ 7). **An installation is never left unable to sign people in once the provider is
  back**: either sign-in recovers by itself, or the process does not report ready and is restarted.
  The installed library reads the provider's discovery document once and leaves the provider out
  for the life of the process when that read fails (§ *External facts*), so #552 has to provide
  one of the two.

### 6. Creating a workspace: the grant

- **In external mode a workspace is created only with a signed, short-lived, single-use grant
  issued by the provider for that person. The grant fixes the workspace's slug. Without a grant the
  app refuses to create a workspace. The app still creates the workspace itself, with its roles and
  starting data, as today** (the owner, 2026-12-18).
- **The grant is a signed token (JWS, compact form) under a key from the provider's `jwks_uri`**
  (reading), with:

  | Where | Value |
  | --- | --- |
  | header `typ` | `oso-workspace-grant+jwt`, so that no other token of the provider passes for one |
  | `iss` | the configured issuer |
  | `aud` | the app's client id at the provider |
  | `sub` | the person it is for |
  | `iat`, `exp` | when it was issued and when it ends; it may live 10 minutes at most |
  | `jti` | its own identifier, unique at the provider |
  | `oso_workspace_slug` | the slug: lower-case letters and digits, single hyphens between them, 63 characters at most |
  | `oso_workspace_name` | optional: the workspace's name |

- **It arrives in the browser**, at `<public address>/workspaces/new?grant=<grant>`. A person who
  is not signed in is sent through sign-in first; the app holds the grant meanwhile in a cookie
  that scripts cannot read and that ends with the grant, and the grant is that arrival's ground
  for admission (§ 4).
- **The page shows the granted slug, fixed, the name (fixed when the grant carries one), and the
  rest of today's creation form**, the starting data. Submitting verifies the grant again and, in
  one transaction, records its `jti` as spent and creates the workspace with that slug, its roles,
  the person as its owner and the starting data, exactly as today.
- **Refused, with nothing created**: a signature, issuer, audience or type that does not match; a
  grant past its end, or one that lives longer than 10 minutes; a grant whose `sub` is not the
  signed-in person; a `jti` already spent; a slug of the wrong shape or already taken in this
  installation. Clocks may differ by 60 seconds.
- **Single use is a table of spent grant identifiers** with each one's end, unique on the
  identifier and written in the transaction that creates the workspace, so that several copies of
  the app cannot both accept one grant. Rows past their end are removed. The migration of #552 adds
  the table with its other changes, so that #553 needs no migration.
- **A grant is for one person**: one that leaks from an address bar or a log is of no use to
  anybody else, because the app compares its `sub` with who is signed in.
- **Without a grant**, the *New workspace* control leads to `OSO_OIDC_NEW_WORKSPACE_URL`, and is
  not shown when that setting is absent. Every way of creating a workspace refuses server-side with
  `workspace-grant-required`: the screen's action, the `create_workspace` tool and
  `POST /api/v1/workspaces`. **A grant is presented only in the browser** (reading), so creation
  over MCP and the REST API is always refused in external mode.
- **Local mode is unchanged**: whoever can create a workspace today still can, and the slug is
  generated from the name (ADR 0007).

### 7. Access tokens for MCP and the REST API

- **In external mode the app's own OAuth authorization server and its issuing of API tokens are
  off. MCP and the REST API accept access tokens issued by the provider. A token names the person,
  the workspaces it reaches (chosen ones or all) and the access level. Every call still acts in
  exactly one workspace and is limited by the person's roles there** (the owner, 2026-12-18; the
  owner, 2026-12-16, ADR 0032).

#### What is switched off

In external mode (reading):

- the authorization server of ADR 0031 answers *not found* at every address of its own: its
  metadata, client registration, the consent page and its answer, the token endpoint and
  revocation;
- no API token can be created, by any path;
- a bearer value is accepted only as a provider's access token. The app's own token values are
  unknown to it; their rows are left untouched;
- the **protected resource metadata** (RFC 9728) stays for MCP, is added for the REST API, and
  names the provider's issuer as the authorization server. A 401 still points at it, so a client
  finds the provider from the app's address alone.

#### What a token must be

A JWT access token after RFC 9068, checked without a call to the provider (reading):

| Where | Requirement |
| --- | --- |
| signature | by a key from the provider's `jwks_uri`; RS256, PS256, ES256 or EdDSA; never `none`, never a shared secret |
| header `typ` | `at+jwt`. An ID token or a grant is never an access token. |
| `iss` | the configured issuer, exactly |
| `aud` | holds the address of the surface called: `<public address>/api/mcp` or `<public address>/api/v1`. A token may name both. `OSO_OIDC_API_AUDIENCE`, when set, is accepted on both surfaces as well, for an installation whose MCP and API are reached through another address. |
| `sub` | the person, as at sign-in (§ 3) |
| `iat`, `exp` | both present; the token may live one hour at most |
| `oso_workspaces` | `"*"` for all of the person's workspaces, or a list of workspace slugs, at least one |
| `oso_access` | `read-only` or `read-write` |
| `email`, `email_verified`, `name` | optional; used as at sign-in (§ 3, § 4) |

A token that fails any of these is answered 401 with the challenge, as an unknown token is today,
without saying which check failed. The provider's keys are fetched from `jwks_uri` and kept for ten
minutes; a token that names a key the app does not have makes it fetch them again at once, though
never more than once in 30 seconds, so a provider can change its keys without anything being done
here.

#### How it maps onto ADR 0032

A provider's token is a connection of ADR 0032 § 3 whose scope and access level travel in the token
instead of in a grant row (reading):

| ADR 0032 | From the token |
| --- | --- |
| scope: chosen workspaces | the slugs in `oso_workspaces` |
| scope: all, including later ones | `"*"`: every workspace the person is a member of when the call is made |
| one access level for the whole grant | `oso_access`, resolved to the same permission keys as the presets of ADR 0031 |
| the user | the row found by issuer and `sub` |

Everything after that is ADR 0032 unchanged: the workspace of a call comes from the tool's
`workspace` argument or the `OSO-Workspace` header, optional when the token reaches exactly one;
the order of checks; permissions computed per call as the access level intersected with the
person's roles in that workspace; `admin` never granted; a workspace outside the scope, one that
does not exist and one the person is not a member of are the same *not found*; an archived
workspace is not reached until restored; a token whose scope reaches no active workspace is
answered 401 (*superseded 2026-12-22 by #586*: it is accepted and reaches none, and each call that
needs a workspace is refused with the reason, ADR 0032 § 3); operations that act for the user are checked against the token's own access level;
`whoami` and `list_workspaces` describe the connection. A slug in the token that names no workspace
of the person adds nothing and breaks nothing.

Why the scope is in the token here, when ADR 0032 kept it out: there the app holds the grant and
can read it on every call; here the provider holds it and the app has only the token. What ADR 0032
wanted from that, a changed grant taking effect soon, is kept by the token's short life.

- **Both surfaces take provider tokens** in external mode, each with its own audience. ADR 0031's
  rule that an OAuth access token opens only `/api/mcp` is local mode's.
- **The person behind a token** is found by issuer and `sub`. A deleted row is refused. Without a
  row, the admission rule applies (§ 4); a person it refuses gets 401 and no row.
- **The custom permission sets of API tokens** (ADR 0030) do not exist in external mode: a token is
  read-only or read-write.

#### The end of a token's validity

- **`exp` is honoured strictly**, with 60 seconds for differing clocks, and **a token that lives
  longer than one hour (`exp` − `iat`) is refused whatever its `exp`** (reading). The app checks no
  revocation list and asks the provider nothing, so the life of a token is the longest a revocation
  at the provider can take to reach the app. Refusing long-lived tokens makes that bound the app's
  own, whatever the provider is configured to issue. One hour is the life of the app's own access
  tokens (ADR 0031) and is a constant.
- **What ends a token's use at once** is what the app itself knows on every call: the deletion mark
  on the row, a membership or role lost in the workspace of the call.
- The app keeps nothing per token: no row, no last-used time.

#### Still true

ADR 0032 § 5 holds: both surfaces authenticate only an explicit bearer token, read no cookie and
send no CORS headers, and authentication stays in front of the MCP SDK. The browser never uses
these tokens; the screens use the session.

### 8. Settings pages and the link to the account

- **In external mode the person's account belongs to the provider**: profile, password, deleting
  the account, connected apps and API tokens. The app links to an address from its configuration.
  Display preferences stay in the app (the owner, 2026-12-18).
- **One address, `OSO_OIDC_ACCOUNT_URL`** (reading). The app does not know the provider's pages, so
  every such link goes there.
- **A link *Account*** sits beside *Sign out*, wherever *Sign out* is offered.
- **Settings → Connected apps and Settings → API tokens** keep their places in the menu and show,
  instead of their lists and forms, one sentence saying that these are managed in the person's
  account at the provider, and the link. The download of the Claude plugin, which lives on
  *Connected apps*, is not offered: connecting an app is the provider's in external mode.
- **The tools `list_api_tokens`, `revoke_api_token`, `list_connected_apps` and
  `disconnect_connected_app` are not offered** in external mode; the app holds nothing they could
  list.
- **Settings → Display is unchanged.**

### 9. Administration, registration and sign-up invitations

- **In external mode nobody is the instance administrator through sign-in** (the reading #545
  expected). "The first account is the administrator" (#324) does not apply and the
  `isInstanceAdmin` flag is not read: the one function that answers who administers the instance
  answers *nobody*. So the administration panel is *not found*, its actions refuse, and the
  `admin_…` tools are neither listed nor callable, the feedback ones included (ADR 0043).
- **Administering such an installation happens outside the app.** The app defines no interface for
  it. What it honours is what it reads from its database on every request: memberships and roles,
  session rows, the deletion mark.
- **The registration switch means nothing in external mode**: `OSO_AUTH_ALLOW_SIGN_UP` and the
  stored setting are not read. Whether a row may be created is the admission rule alone (§ 4).
- **Sign-up invitations (#439) do not exist in external mode**: none can be made, and an
  invitation link is *not found*. Existing rows are left alone until 90 days after they ended (#671). Workspace invitations (#58) are
  another thing: they are a ground for admission.
- **The worker runs the same jobs in both modes**, the purge of deleted accounts and the deletion
  of workspaces among them.

### 10. The sign-in library

Better Auth stays (ADR 0006). In external mode it is configured differently when the process
starts; local mode's configuration does not change. All of it ships inside the `better-auth`
package already installed (§ *External facts*).

**Used in external mode:**

- **The `genericOAuth` plugin**, with one provider (`oidc`) built from discovery: the
  authorization code flow, PKCE, `state`, the `nonce` bound to the ID token, and
  `requireIdTokenVerification`, which refuses to register a provider whose ID tokens it could not
  verify. `accountSubject` builds the key of § 3; `overrideUserInfo` makes the row follow the
  provider. The library's sign-out builds the provider's sign-out address from discovery and the
  stored ID token.
- **`user.validateUserInfo`**, the library's gate before a row is created and at each returning
  provider sign-in, which receives what the provider reports and fails closed. The admission rule
  (§ 4) lives there, and in the same function for an arrival by token.
- **`account.accountLinking.enabled: false`**, so that no row is ever joined by email.
- **`emailAndPassword.enabled: false`** and **`disabledPaths`** for what § 5 switches off.
- **`session.expiresIn` and `session.disableSessionRefresh`** for the session of § 5.
- **`databaseHooks`**, as today: the refusal of a deleted account at session creation (ADR 0040)
  runs in both modes.

**Added as a direct dependency: `jose`**, at its latest stable version, pinned exactly and kept
current by Renovate. It is in the tree already, through the library. The app uses it to verify the
provider's access tokens (§ 7) and grants (§ 6) against the provider's keys, and the test tooling
uses it to sign.

**The test issuer is the repository's own code**: a small issuer inside the test tooling that
serves discovery, keys, the code flow's two endpoints and signed tokens with `jose`, so that the
suites exercise external mode, refusals included, without a real provider.

**Not adopted:**

- **`@better-auth/sso`**: a separate package that keeps provider definitions in the database and
  adds SAML. One issuer from configuration needs neither.
- **The library's `jwt` and `bearer` plugins**: they issue and accept the library's own tokens,
  not a provider's.
- **`@better-auth/oauth-provider`**, and the `oidc-provider` and `mcp` plugins ADR 0031 looked at,
  which the installed version no longer ships: they make the app an issuer, which in external mode
  is exactly what it is not, and ADR 0031 already declined them for local mode.
- **The `admin` and `organization` plugins**: administration and membership stay the app's own
  model.
- **A relying-party library beside Better Auth, or the code flow written by hand**: the plugin does
  discovery, PKCE, the nonce and verification, and has the gate the admission rule needs. ADR 0031
  owns the *server* side of OAuth for reasons that do not apply to the client side.
- **A full OpenID Connect server package for the tests**: the suites need a handful of signed
  tokens and four endpoints.

### 11. Upgrading, and changing the source

- **An existing installation stays in local mode with nothing to do** (the owner, 2026-12-18):
  without `OSO_IDENTITY_SOURCE` the source is local, its accounts, sessions, tokens and connected
  apps are untouched, and no setting is added that it has to fill in.
- **The migrations only add** (the owner, 2026-12-18): the unique key of § 3 and the table of § 6.
  No row is rewritten. Local accounts already satisfy the key, their `accountId` being the
  account's own id. Both changes work with the previous release's code.
- **Changing the source of an installation that already has accounts is not supported** (reading).
  Nothing is deleted by trying: after local → external the local rows are simply not reachable,
  because no row is found by email (§ 3) and password sign-in is off, and setting the source back
  restores them. Moving people from one source to the other with their memberships would be its own
  issue, with its own decision.

## Rejected

By the owner, 2026-12-18:

- **Anything in the app that knows a particular provider.**

## Alternatives considered

- **Both sources in one installation** (local accounts and "sign in with …"). Two places would know
  credentials, and joining the two kinds of account means matching by email.
- **Finding a row by email.** Simpler on the first day, and a way to hand one person's memberships
  to another on the day an address changes hands.
- **The source as a setting in the app.** See § 1.
- **An instance administrator named by a claim from the provider.** It is the provider saying what
  someone may do.
- **Opaque tokens checked by asking the provider on every call** (introspection). Revocation would
  be immediate, at the price of a call to the provider per request, or a cache of answers with its
  own life to get wrong. Short-lived signed tokens bound the delay with neither.
- **The workspaces as OAuth `scope` strings.** A list of slugs and "all" would need a naming
  convention inside a space-separated string; a claim says both plainly.
- **Back-channel sign-out from the provider.** One more public endpoint and state the library does
  not offer, to shorten a delay § 5 already bounds. It can be added later without changing anything
  here.
- **Keeping the provider's refresh token to re-check the person.** The app would store a credential
  of the provider for every person.
- **The grant as a claim of the ID token.** It would tie creating a workspace to a sign-in and
  could not be spent once.

## Consequences

- **External mode needs more than a sign-in system.** With no administrator inside the app and no
  workspace without a grant, an installation in external mode gets its first workspace only from a
  provider that issues grants, and a provider that issues no access tokens of § 7 leaves MCP and
  the REST API closed. A plain off-the-shelf provider gives sign-in to people who are already
  members, and nothing more. External mode is for an installation whose surroundings take care of
  the rest.
- **Signing in depends on the provider being reachable**; working in a running session does not.
- **External installations hold one more secret**, the client secret. Local installations hold
  nothing new.
- **A person's email and name in the app can be out of date** until their next arrival, and a row
  whose address moved on shows a placeholder until then.
- **In-app feedback has no reader inside an installation in external mode**: the tools and pages
  that triage it go with the administration panel (§ 9). Whether feedback is offered at all is
  #546's setting.
- **A session in external mode ends after a day even in the middle of work**; the next page view
  returns the person silently, but a form submitted at that moment is refused and has to be sent
  again.
- **Every authentication suite gains a second state.** The existing suites keep running in local
  mode, unchanged; the external ones run against the test issuer. The recorded tool lists gain the
  external-mode state.
- **A new way in must refuse a deleted account** (ADR 0040): provider sign-in and provider tokens
  are two new ways in, and both do.
- ADR 0006's "email and password authentication", ADR 0007's registration and workspace creation,
  ADR 0030's personal API tokens, ADR 0031's "an authorization server inside the app" and
  ADR 0032's scope kept on the grant describe local mode. Each of those ADRs says so.

## Who builds what

| Part | Issue |
| --- | --- |
| § 1 configuration; § 2; § 3 the row and its key; § 4 the rule with the membership ground, and the hooks for the other two; § 5; § 8 the *Account* link; § 9; § 10; § 11; the migration (the key of § 3 and the table of § 6) | #552 |
| § 6 the grant, and the grant as a ground for admission | #553 |
| § 4 the invitation as a ground for admission; invitations themselves | #58 |
| § 7; § 8 the two settings pages and the four tools | #555 |

#554 (workspace isolation in the database) lists the instance-level tables in its own ADR; the
identity tables of this one (`User`, `Account`, `Session`, `Verification`, the spent grants) are
among them.

## As built by #552

#552 built its parts of this ADR. Where it had to choose, it chose as follows (readings, recorded in
its pull request):

- **A sign-in starts at `/sign-in/start`**, a route of the app that asks the library for the
  provider's address and passes the browser on with the library's state cookie. The library's own
  `/sign-in/social` is not served in external mode, so no caller chooses the provider, the return
  address, or a sign-in by a bare ID token. `/sign-in` only passes the browser on to it.
- **A page visit without a session cookie** is sent there by the proxy with the page as `next`, so
  the person comes back to it. A cookie whose session has ended is refused by the page, which sends
  the person through sign-in to the usual landing page.
- **The admission rule runs twice at a sign-in**: first when the library asks the app for the
  person's details (`getUserInfo`, after the ID token is verified), before the library looks the
  person up and before the stale address step writes anything, so that a refusal writes nothing at
  all; then in `user.validateUserInfo`, before a row is created or a session made. Its refusals reach
  the refusal page as `oso_no_access` and `oso_email_not_verified`; every other error code there is
  *sign-in did not complete*.
- **The stale address step (§ 3) touches only rows that sign in through the provider.** A local row
  holding the address is left as it is, so that setting the source back restores it (§ 11); the
  arriving person then gets *sign-in did not complete*, as the library cannot join a row by email.
- **Recovery when discovery failed at start (§ 5)**: before a sign-in, a callback or a sign-out,
  `ensureExternalProvider` registers the provider again by running the plugin's own start-up on the
  running library, at most once in 30 seconds, until discovery succeeds. Readiness is unchanged.
- **`BETTER_AUTH_URL` and the account address** must be absolute `http` or `https` addresses; only
  the issuer must be `https` (or `http` on a loopback address).
- **The workspace picker** shows no creation form in external mode, and a *New workspace* link to
  `OSO_OIDC_NEW_WORKSPACE_URL` when it is set. `OSO_OIDC_API_AUDIENCE` is read and checked with the
  rest of the configuration and used by #555.
- **`jose` is 6.3.1**, its latest release on 2026-12-18; the library keeps its own copy.

## As built by #553

#553 built § 6 and the grant as a ground for admission. Where it had to choose, it chose as follows
(readings, recorded in its pull request):

- **The proxy takes the grant out of the address.** A `GET /workspaces/new?grant=…` is answered by a
  redirect that stores the grant in the cookie `oso_workspace_grant` (HTTP-only, `SameSite=Lax` so
  that it comes back with the provider's redirect to the callback, path `/`, secure when the public
  address is `https`) and leaves it out of the address bar: to `/workspaces/new` for a browser with a
  session cookie, otherwise through sign-in with `/workspaces/new` as the page to return to. The
  cookie lives until the grant's end plus the clock tolerance, never longer than 11 minutes; the
  proxy decodes the grant only to size the cookie and trusts nothing in it.
- **The grant is checked whole wherever it is used**: as a ground for admission (both runs of the
  rule at a sign-in), on the page and again when the form is submitted. Each time it is verified
  against the provider's keys and must be for the arriving or signed-in person, not spent, and for
  a slug no workspace here has, archived ones included. A grant that is no longer usable is no ground
  for admission.
- **The provider's keys** are read from the `jwks_uri` its discovery document names, with `jose`'s
  remote key set: kept ten minutes, fetched again at once for an unknown key but at most once in
  30 seconds (`src/server/auth/providerKeys.ts`, written so that § 7 can share it). The algorithms
  are those of § 7. A grant that cannot be checked because the provider does not answer is refused
  as not valid.
- **One transaction records the spent `jti` and creates the workspace, its roles and the owner's
  membership.** The starting data is filled in after it, as in local mode, where it is not inside the
  creation's transaction either: a demo preset is too large for one. Two requests with one grant
  meet at the spent identifier's unique key and the second is refused as spent. Ended rows are
  removed before each creation from a grant.
- **The person's `sub`** for comparison with the grant comes from their account row: the key of § 3
  for the configured issuer.
- **A name the grant carries wins over the form**, and the page shows it fixed. A blank name in the
  grant counts as none.
- **Refusals have their own codes** (`workspace-grant-invalid`, `-expired`, `-other-person`, `-spent`,
  `workspace-slug-taken`, and `workspace-grant-required` without a grant), each with plain words on
  the page and a link to `OSO_OIDC_NEW_WORKSPACE_URL` to start again when it is set. A signature,
  issuer, audience, type, missing claim, slug shape or lifetime that is wrong are all *not valid*:
  saying which would help nobody but someone probing.
- **Over the REST API and MCP** `create_workspace` answers `workspace-grant-required` with a message
  that says a workspace is created only in the browser here. Until #555 every call there is refused
  before it runs, as #552 left it.
- **In local mode** `/workspaces/new` sends the browser to the picker, and grants mean nothing.

## As built by #58

#58 built workspace invitations, the second ground of § 4, for both modes. Where it had to choose,
it chose as follows (readings, recorded in its pull request):

- **An invitation names an email (lower-cased) and one or more of the workspace's roles**, lives 7
  days, and is used once. In external mode it has no link: the arrival's verified email is compared
  with pending invitations to workspaces that are not archived.
- **An invitation is accepted when its invitee has no membership yet**: right after the session is
  created (the sign-in library's session hook), every pending invitation for the person's verified
  email becomes a membership. A person who already belongs to a workspace is admitted on that
  membership and sees further invitations on the workspace picker, where they accept or decline
  them; joining is then a choice, not a side effect of signing in.
- **The picker shows an invitation in external mode only when the account's email is verified**;
  in local mode it shows invitations for the account's email as it stands (local accounts are not
  verified by OSO), and the link itself is the credential that matters there.
- **The app sends no email in either mode** (the owner, 2026-12-18, #58).

## As built by #555

#555 built § 7 and the two settings pages and four tools of § 8. Where it had to choose, it chose as
follows (readings, recorded in its pull request):

- **One function turns a token into a connection** (`src/server/auth/providerAccessTokens.ts`), for
  both surfaces, each passing its own audience. It verifies the token with `jose` against the keys of
  `providerKeys.ts` (the algorithms, the key cache and the 30-second refetch of § 7), then the rules
  in `providerTokenPolicy.ts`: `typ` `at+jwt`, `sub`, `iat` and `exp` present, `exp` − `iat` at most
  an hour, `iat` not more than the clock tolerance in the future, `oso_access` one of the two levels,
  `oso_workspaces` `"*"` or a non-empty list of at most 1,000 non-empty strings. Another claim of the
  provider's (`client_id`, `scope`, `jti`) is not read. A bearer value over 16 KiB is not parsed.
  A token is then a scoped connection exactly like an API token's or a connected app's
  (`openScopedConnection`): the slugs it names become the person's own workspaces with those slugs.
- **The row follows the token only on verified facts**: a token's `email` updates the row when the
  token also says `email_verified: true` (freeing the address from a stale provider row first, as at
  sign-in), and its `name` when it is not blank. An unverified address in a token changes nothing:
  sign-in never stores one either. A write that collides with an address a local row holds leaves the
  row as it was and the call goes on.
- **A first arrival by token** is admitted only on a pending invitation for the token's verified
  email (§ 4: a token brings no grant), and then gets its row (the user and its provider account in
  one write; a second first arrival at the same moment meets the account's unique key and uses the
  row the first one made) and its invitations accepted, as the session hook does at a sign-in. A
  person whose row exists but who has no membership left joins what they are invited to on their
  next call, as at their next sign-in; anyone else's token reaching no active workspace is a 401
  (*superseded 2026-12-22 by #586*: it is a valid token that reaches no workspace).
- **A deleted row's tokens are refused**, whatever the token names.
- **What is off answers not found**: the authorization server metadata, client registration, the
  consent page and its answer, the token endpoint and revocation (`localAuthorizationServer` in
  `oauthHttp.ts`), and the plugin download. `createApiToken` refuses with `api-tokens-unavailable`,
  so no path creates a token. The app's own token rows are left as they are and their values are
  never looked up.
- **The protected resource metadata** at `/.well-known/oauth-protected-resource/api/mcp` (and the
  bare `/.well-known/oauth-protected-resource`) and the new `…/api/v1` name the issuer as the one
  authorization server and no scopes, since the app does not know the provider's; `…/api/v1` is not
  found in local mode, where no authorization server issues the REST API's tokens. A 401 from the
  REST API in external mode carries `resource_metadata` as MCP's always did, and both say in words
  that a token from the identity provider is expected.
- **The four tools are left out of the list** offered in external mode; the rest of the list is the
  member's recorded list unchanged, which the external suite checks against the record. The OpenAPI
  document still describes a personal API token as the bearer token; it describes local mode.
- **The two settings pages** keep their places in the menu and show one sentence and an *Open my
  account* link to `OSO_OIDC_ACCOUNT_URL`.

## As built by #603

A provider can serve more than one installation, and then the app's own list, which holds this
installation's workspaces, is not all of a person's. A person wants to see every workspace tied to
their account, wherever it is kept, through an optional address, so that other installations stay as
they are (the owner, 2026-12-23). The rest are readings, recorded in its pull request:

- **`OSO_OIDC_WORKSPACES_URL` is the address of the person's full list at the provider.** The app only
  sends the browser there; it reads nothing from it. Like the other addresses it is read only in
  external mode and checked at start.
- **One function answers where "my workspaces" is** (`workspaceListAddress`): *Switch workspace*, the
  landing after sign-in when no available workspace is remembered, and the *Back to workspaces* links
  of the feedback and grant pages. Without the setting it answers `/workspaces`, as before.
- **`/workspaces` stays, and never sends the browser on to the provider's list**: invitations are
  accepted there and archived workspaces restored there, and the provider's list links to it for both,
  so a redirect would be a loop. It shows a link *All your workspaces* instead. A redirect that
  carries a notice for that page (an archived workspace, an invitation's outcome) still goes to it.

## External facts, checked on 2026-12-18

They move; an issue that builds on one re-checks it against the version it installs and records any
difference in its pull request.

- **`better-auth` 1.7.7, as installed** (a newer patch release is waiting in a Renovate pull
  request). Read in the published package: the `genericOAuth` plugin's options `discoveryUrl`,
  `requireIdTokenVerification`, `accountSubject`, `pkce` (on by default), `overrideUserInfo`,
  `disableIdTokenNonceBinding` (off by default), `endSessionEndpoint` and `postLogoutRedirectURI`;
  the core options `user.validateUserInfo` (actions `create-user`, `link-account`, `sign-in`; it
  fails closed), `account.accountLinking`, `emailAndPassword.enabled`, `disabledPaths`,
  `session.expiresIn` and `session.disableSessionRefresh`; the callback address
  `/callback/<provider id>` under the library's base path.
- **Three behaviours of that version that § 3 and § 5 rely on or work around:** on a provider
  sign-in the library looks for the account by provider and subject first, and only then for a user
  by email, where it stops with *account not linked* when linking is off, before the gate runs; so
  the stale-address step of § 3 has to happen before that lookup (the plugin's `getUserInfo` option
  runs there). The plugin reads the discovery document once, when the library starts, and leaves
  the provider out when the read fails or, with `requireIdTokenVerification`, yields no keys. The
  plugin's `requireEmailVerification` creates the row before it refuses, which is why § 4 refuses
  in the gate instead.
- **`jose` 6.2.3** is what the library brings into the tree today.
- **Standards the requirements are taken from:** OpenID Connect Core 1.0, Discovery 1.0 and
  RP-Initiated Logout 1.0; RFC 7636 (PKCE); RFC 9068 (JWT access tokens); RFC 9728 (protected
  resource metadata); RFC 8707 (the resource a token is for, which becomes its audience).
