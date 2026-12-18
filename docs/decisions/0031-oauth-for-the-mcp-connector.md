# ADR 0031 — OAuth 2.1 for the remote MCP connector

**Status:** Accepted
**Date:** 2026-11-27
**Amended by:** [ADR 0032](0032-mcp-sdk-v2-and-workspace-scope.md) (2026-12-16: a grant reaches a
chosen set of workspaces or all of them, and tools take a workspace), and #358 (2026-12-16: clients
may identify themselves by a Client ID Metadata Document; a loopback redirect URI matches on any
port). Each amended statement below says so. Also amended by
[ADR 0045](0045-identity-sources.md) (2026-12-18): everything here is the *local* identity source's.
In *external* mode this authorization server is off and MCP accepts the provider's access tokens
(ADR 0045 § 7), once #555 has built it.

The owner asked for this on 2026-11-27 (#322): the MCP server works as a claude.ai custom connector
over Streamable HTTP at `<public URL>/api/mcp`, with OAuth 2.1 — dynamic client registration, PKCE,
protected-resource and authorization-server metadata — tied to existing user accounts; users see and
disconnect connected apps in Settings; existing API tokens keep working. It is modelled on the
owner's other apps (Darkroom, Stamporama). This ADR amends ADR 0030, whose milestone left OAuth out
of scope. Everything else below is #322's reading, not the owner's.

## Decision

### An authorization server inside the app

The app is its own OAuth 2.1 authorization server and the MCP server its only protected resource,
both on the public URL (`BETTER_AUTH_URL`, the one public URL setting); there is no new secret and
no new setting.
*Amended 2026-12-18 by [ADR 0045](0045-identity-sources.md) § 7: in local mode. In external mode
the provider is the authorization server, every address in the table below but the protected
resource metadata answers not found, and the REST API is a protected resource as well (#555).*

| What | Where |
| --- | --- |
| Protected resource metadata (RFC 9728) | `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/api/mcp` |
| Authorization server metadata (RFC 8414) | `/.well-known/oauth-authorization-server` (issuer = the public URL) |
| Dynamic client registration (RFC 7591) | `POST /api/oauth/register` — anonymous |
| Client ID Metadata Documents (#358) | no endpoint: a `client_id` that is an `https` URL is fetched at the authorization endpoint |
| Authorization endpoint and consent | `GET /oauth/authorize` (a page); the answer is `POST /api/oauth/authorize` |
| Token endpoint | `POST /api/oauth/token` — `authorization_code`, `refresh_token` |
| Revocation (RFC 7009) | `POST /api/oauth/revoke` |

A 401 from `/api/mcp` carries `WWW-Authenticate: Bearer resource_metadata="…"`, so a client finds
everything from the MCP URL alone.

### Rules

- **PKCE with S256 is always required**, for public and confidential clients; `plain` is refused.
  Redirect URIs match exactly and must be `https`, or `http` on a loopback address.
  *Amended 2026-12-16 by #358: an `http` loopback redirect URI matches on any port (RFC 8252 § 7.3,
  RFC 9700 § 4.1.3), for registered and metadata-document clients alike, because a native client
  such as Claude Code listens on a port it picks at run time. Its scheme, loopback host
  (`localhost`, `127.0.0.1` and `[::1]` are not interchangeable), path and query must still be the
  same, and every other redirect URI still matches exactly. The token request must repeat the
  authorization request's redirect URI exactly, port included.*
- **A user always consents.** No code is issued without the signed-in user approving on the consent
  screen; the answer is a POST that must come from the app's own origin. A request whose client or
  redirect URI is unknown is shown as an error and never redirected.
- **A grant is bound to one workspace and an access preset** — read-only or read-write, the API
  token presets (#273) — chosen at consent. MCP tools act in one workspace (ADR 0030), so the grant
  needs one; the preset ∩ the user's roles is re-checked on every call through `resolveMemberActor`,
  exactly as for an API token. `admin` is never granted.
  *Amended 2026-12-16 by [ADR 0032](0032-mcp-sdk-v2-and-workspace-scope.md) § 3: at consent the user
  chooses the workspaces the app reaches, or all of them, including workspaces created later; one
  access preset still covers the whole grant, and every call still acts in exactly one workspace
  (the owner, 2026-12-16; #348). Built by #348 on 2026-12-16; a grant made before it reaches its
  one workspace, unchanged.*
- **One grant per user and client**; approving again replaces it and ends the tokens issued under the
  earlier approval. **Disconnecting deletes the grant** with its codes and tokens.
- **Codes are single use and live 5 minutes; access tokens live 1 hour; refresh tokens 30 days and
  rotate** — a refresh token works once. Every credential (code, access and refresh token, client
  secret) is 256 random bits behind a prefix (`osoac_`, `osoat_`, `osort_`, `osocs_`; client ids
  `osoci_`), stored only as its SHA-256 hash.
- **OAuth access tokens open only `/api/mcp`**, the resource they were issued for; the REST API keeps
  accepting only personal API tokens. Personal API tokens keep working on both, unchanged.
- **Registration is open**, as claude.ai needs; a registered client can do nothing until a user
  approves it, and a client nobody approved within a day is removed at the next registration.
  *Amended 2026-12-16 by #358: registration stays, unchanged, beside Client ID Metadata Documents
  (below), which write nothing before a user approves.*

### Client ID Metadata Documents (#358, 2026-12-16)

The MCP authorization specification of 2026-07-28 deprecates dynamic registration in favour of
Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document, -03 and the editor's
copy as read on 2026-12-16): the client's `client_id` is an `https` URL where it publishes its
metadata. The authorization server metadata says `client_id_metadata_document_supported: true`;
Claude uses a document only when that is set and `none` is among the token endpoint methods, which
it already was. The owner approved this change to authentication in #358.

- **Nothing is stored before a user approves.** The consent screen fetches the document (only once
  the user is signed in, so a visitor cannot make the app fetch addresses); approving stores it as
  an `OAuthClient` whose `clientId` is the URL — a public client (`none`), its name and redirect
  URIs refreshed from the document at every approval. From then on the token and revocation
  endpoints treat it as any public client, from that row, without fetching again. No migration.
- **The document must be the client's own and public**: its `client_id` equals the URL by simple
  string comparison; no `client_secret`; token endpoint methods must include `none` and no
  shared-secret method (`token_endpoint_auth_methods_supported` wins over the singular property;
  neither means `none`); `grant_types` must include `authorization_code` and `response_types`
  `code` (RFC 7591's defaults when absent); redirect URIs this server would refuse from a
  registering client (a custom scheme, plain `http` off loopback) are ignored, and at least one must
  remain. `private_key_jwt` is not supported.
- **The URL**: `https`, a path other than `/`, no userinfo, fragment or dot segments, already in
  normalized form (so the string compared is the URL fetched), and never this app's own origin.
- **Server-side request forgery**: the host is resolved first and **every** address must be public
  unicast — loopback, private, link-local, shared, documentation, multicast, unique-local and
  mapped addresses (RFC 6890 and its updates) are refused; the connection goes to the address that
  was checked, so a second DNS answer cannot redirect it. No redirect is followed; only a 200 is a
  document; at most 5 KB is read; the whole fetch has 5 seconds. There is no development exception
  for loopback: tests stand in for the network instead (`clientMetadataNetwork`).
- **Caching**: a valid document is kept in memory as its `Cache-Control` allows (`no-store` or
  `no-cache` → not at all; no directive → 5 minutes; never more than a day); a failure or an
  invalid document never is.
- **Errors are shown, never redirected**, since the return address of an unusable document is not
  trusted: the address is refused, the document could not be fetched, or it cannot be used.
- **The consent screen** names the host of the client's URL beside the self-asserted name, and
  warns whenever the redirect URI is a loopback address, since any program on the user's computer
  can claim to be the app there (the MCP specification's *Localhost Redirect URI Risks*).

### Not adopted

- **Better Auth's `mcp` plugin** (built on its deprecated `oidc-provider`). It issues a code without
  asking the user unless the client sends `prompt=consent` — any site could then send a signed-in
  user through a client it registered and obtain a token — stores tokens in clear text, does not
  rotate refresh tokens, and has no notion of a workspace. Its replacement, `@better-auth/oauth-provider`,
  would be a new dependency built around OpenID Connect and JWTs this server does not need.
  The flow here is small enough to own and test in full.
- **Tools that take a workspace** (Darkroom's tools take a studio slug). That would change every
  tool of ADR 0030; binding the grant to one workspace keeps the tools as they are.
  *Superseded 2026-12-16 by [ADR 0032](0032-mcp-sdk-v2-and-workspace-scope.md) § 3: this was #322's
  reading, and the owner has since decided that one connection reaches several workspaces. Every
  workspace tool gains an optional `workspace` argument, which keeps the tools as they are for a
  connection that reaches one workspace (#348).*
- **OpenID Connect** (ID tokens, userinfo). claude.ai's connector needs OAuth only.

## Consequences

- Four tables (`OAuthClient`, `OAuthGrant`, `OAuthAuthorizationCode`, `OAuthToken`); deleting a
  user, a workspace or a client deletes its grants and tokens.
- The connector needs the instance reachable from the internet over HTTPS with `BETTER_AUTH_URL`
  set to that address (`docs/user-guide/deployment.md`).
- Anonymous registration is a new unauthenticated write; there is no rate limiting yet (ADR 0030).
  A client that uses a metadata document (#358) writes nothing until a user approves it; a signed-in
  user can make the app fetch a public `https` address, within the limits above.
- Settings gains **Connected apps** (session-only, like API tokens).
