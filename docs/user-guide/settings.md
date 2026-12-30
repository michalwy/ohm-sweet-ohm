---
title: Settings & Permissions
---

## Finding A Setting

**Settings**, below the groups in the sidebar, holds every setting in two parts, listed beside each
settings page:

- **Workspace** — General, Members, Integrations, Ordering, Inventory, Stock integrity. They apply to
  everyone in the workspace.
- **Personal** — Display, API tokens, Connected apps. They are yours alone.

Where the installation counts how OSO is used, **General** also has the switch for that; see
[Counting use](workspaces.md#counting-use).

## Permissions And Read-Only Behavior

What you can edit depends on your workspace permissions.

In some cases, a feature remains visible but actions are disabled.  
This is expected behavior when your role has read-only access for that area.

## Members

**Settings → Members** lists the workspace's members (name, email, roles and since when) and, below
them, the pending invitations (address, roles, who invited and until when). Anyone whose role can
read members sees the page; changing anything needs a role that can manage members, and some changes
need more, as described below.

- **Invite**: enter an email address and tick one or more of the workspace's roles. With OSO's own
  accounts you get a link to copy and pass on; it is shown only once, works once and for 7 days (see
  [Members and invitations](workspaces.md#members-and-invitations)). With your installation's own
  identity provider there is no link: the person is let in when they sign in there with that address.
  An address that already has a pending invitation, or belongs to a member, is refused.
- **Cancel** an invitation: its link stops working at once. You can invite the same address again.
- **Roles**: tick the roles a member should have and press **Save roles**. A member keeps at least
  one role.
- **Remove**: the member loses access at their next request; what they created stays.

**Administrators.** Giving someone a role that includes administration, inviting with such a role,
or changing or removing a member who holds one is reserved to the workspace's administrators. A
workspace always keeps at least one administrator: the last one can be neither removed nor left
without an administrative role.

## API Tokens

**Settings → API tokens** is where you create personal tokens for scripts, the REST API and MCP
clients such as Claude. A token is yours: it acts as you, so everything it does is done in your
name. The page lists all your tokens, from every workspace.

In an installation that signs you in through its own identity provider
([Deployment](deployment.md#signing-in-through-your-own-identity-provider)), the provider issues
your tokens instead: this page and **Settings → Connected apps** only say so, with a link to your
account there, and OSO creates no tokens.

### Creating a token

Select **Create token** and fill in:

- **Name** — what the token is for, for example "Claude on my laptop".
- **Workspaces** — the workspaces the token may reach:
  - **Chosen workspaces** — tick one or more of your active workspaces (the one you are in is ticked
    to begin with). A token never reaches a workspace you did not tick.
  - **All workspaces** — every workspace you are a member of when the token is used, including ones
    you create or join later; one you leave is no longer reached.
- **Permissions**, the same in every workspace the token reaches:
  - **Read-only** — read everything you can read in those workspaces;
  - **Read-write** — read and change everything you can in those workspaces;
  - **Custom** — only the permissions you tick;
  - **Feedback triage** — offered to the instance's administrator only, and only while in-app
    feedback is on ([Sending feedback](feedback.md#only-where-it-is-turned-on)): for an assistant that
    triages in-app feedback. Over MCP it gets the feedback tools of
    [Instance administration](admin.md#from-claude-mcp) and nothing else — no workspace data, no
    other administration tool — and the REST API refuses it. The workspaces you choose make no
    difference to it.
- **Expires** — never, or in 7, 30, 90 or 365 days (90 by default).

The token's value is shown **once**, right after you create it. Copy it then and store it somewhere
safe: OSO keeps only a fingerprint of it and cannot show it again. If you lose it, revoke the token
and create a new one.

### What a token can do

A token can never do more than you can. What it may do in a workspace is the permissions you gave
it **and** what your roles in that workspace allow, both at once — so a read-write token of a reader
can only read there, and if your roles change, your tokens follow on their next use.

Every request acts in **one** workspace. A token that reaches several names it each time — the
`OSO-Workspace` header in the REST API, the `workspace` argument in MCP; a token that reaches one
needs neither. A token's workspaces cannot be changed later: create a new token instead.

A few things in the app are for a workspace's **administrators** only: its ordering, inventory and supplier
settings, loading the starter dictionaries, and archiving or restoring it. A token reaches them only
when it has the `workspace:write` permission ("Update workspace settings") **and** you are an
administrator of the workspace it acts on. A token with `workspace:write` can also create a new
workspace (you become its owner), and archive or restore a workspace you administer — only one it
reaches: its workspaces are a boundary, and the others do not exist for it. Archiving a workspace
stops the token reaching it. Resetting a workspace to demo data and deleting a workspace stay in the
app. A token for **All workspaces** reaches a workspace it created at once; a token with chosen
workspaces does not — create a token for it.

A token stops working when you revoke it, when it expires, or when every workspace it reaches is
archived or left. The **Workspaces** column shows what it reaches and the **Status** column which
of these applies; **Last used** shows when the token was last accepted (updated at most once a
minute).

### Using a token

Send the token in every request's `Authorization` header as `Bearer <token>`; the API and the MCP
server accept nothing else — being signed in to OSO in your browser does not open them.

- **REST API** — `<your OSO address>/api/v1`. `GET /api/v1/me` tells you who the token acts as,
  which workspaces it reaches and its permissions in each. The full description of the API, in OpenAPI 3.1, is
  at `/api/v1/openapi.json` (no token needed to read it).
- **MCP** — `<your OSO address>/api/mcp`, over Streamable HTTP: add it to an MCP client such as
  Claude Code or Claude Desktop as a remote server, with the token as its bearer header. The
  `whoami` tool tells the agent who it acts as.

[API and MCP](api-and-mcp.md) explains how to call the API, how to connect Claude Code, Claude
Desktop or claude.ai, and what each one offers today.

### Revoking a token

Select **Revoke** on the token's row and confirm. Anything using the token stops working at once;
this cannot be undone.

An assistant connected through MCP can also list your tokens (never their values) and revoke one
(`list_api_tokens`, `revoke_api_token`), if its own connection may write. It can never create a
token: that is only done here.

## Connected Apps

**Settings → Connected apps** lists the apps you connected to OSO by signing in and approving them —
for example OSO added as a **custom connector in claude.ai** ([API and MCP](api-and-mcp.md#claudeai-custom-connector)).
It shows, for each app, the workspaces it reaches — the ones you ticked, or **All workspaces** —
its access (read-only or read-write), when you connected it and when it was last used. The page
lists all your apps, from every workspace.

A connected app works like an API token you never have to copy: it acts as **you**, in the
workspaces you chose when you approved it, one workspace per call, never with more than your roles
in that workspace allow, and only through the MCP server (`/api/mcp`) — not the REST API. **All
workspaces** includes workspaces you create or join later. Its access lasts until you disconnect it;
the app renews it by itself.

Select **Disconnect** on its row and confirm to take its access away at once, in every workspace:
its next call is refused, and to use it again you connect it again. Approving the same app again
(for example to choose other workspaces) replaces the earlier approval. An assistant connected through MCP can list
your connected apps and disconnect one too (`list_connected_apps`, `disconnect_connected_app`), if
its own connection may write.

With your installation's own identity provider, apps are connected at the provider: this page only
links to your account there, and the plugin download is not offered.

Below the list, **Download plugin** gives you a **Claude plugin** for this OSO instance: the same
connection plus skills that teach Claude OSO's everyday workflows. See
[API and MCP](api-and-mcp.md#claude-plugin) for what it adds and how to install it.
