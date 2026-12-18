---
title: Instance administration
---

# Instance administration

The **instance administration** panel lets the person who runs an OSO instance see who uses it and
how much, clean up accounts and workspaces, put people into workspaces, open or close registration or
invite one person, read the feedback people send, and check that stored stock quantities match their sources — without touching the database. It is
for the whole instance, not for one workspace.

## Who is the administrator

The **first account created on the instance** is its administrator. Only the administrator sees the
**Instance administration** button on the Workspaces screen (`/admin`); anyone else who opens the
address gets *page not found*, and the panel's actions and the admin MCP tools refuse them.

The panel's header shows the OSO version the instance runs (*dev* outside a release).

## Accounts

The panel lists accounts, oldest first: its email and name, when it was created, its state (*Active*,
*Deleted* with the date it will be deleted permanently, or *Being deleted permanently*), how many
workspaces it belongs to, how many of them it owns (holds the *owner* role in), and the storage it
uses. **Active**, **Deleted** and **All** above the list filter it; it opens on the active ones. Open an account to see each of its workspaces with the account's roles there, the number of
members, and whether the account **solely owns** it — owns it and no other member does.

## Deleting an account or its data

On an active account's page there are three actions.

- **Delete user** deletes the account **softly**, and can be undone for **30 days**. The person is
  signed out at once, their API tokens and connected apps are removed, and they cannot sign in.
  Nothing else changes: memberships, roles, workspaces and everything recorded in them stay. The
  account is marked *Deleted* in the list and among a workspace's members, cannot be attached to a
  workspace, and does not count as a member who administers one. Its email address stays taken.
  After 30 days the account is **deleted permanently** on its own (below), without asking again.
- **Delete data** deletes every workspace the account solely owns, with everything in it, at once.
  The account itself stays, and so do workspaces it co-owns with someone else.
- **Delete permanently** deletes the account **at once**: its sessions, API tokens, connected apps
  and memberships, and every workspace it was the only member of. Workspaces it solely owns but that
  others still use stay for their other members (use **Delete data** first to delete those too).
  Stock movements, orders, shopping lists and builds the account recorded in shared workspaces stay,
  without their author.

**Delete data** and **Delete permanently** cannot be undone; each asks you to type the account's
email to confirm.

A deleted account's page says until when it can be restored and offers **Restore** and **Delete
permanently**. **Restore** brings the account back exactly as it was; the person signs in again and
creates new API tokens and connections. Once the permanent deletion has started (*Being deleted
permanently*) it can no longer be restored. The permanent deletion after 30 days is done by the
instance's background worker once a day.

You cannot delete your own account or an administrator's here. Nobody is notified by email.

## Workspaces

**Workspaces** in the panel (`/admin/workspaces`) lists every workspace on the instance, oldest
first: its name and address (`/w/<slug>`), when it was created, its state, how many members it has
and the storage it uses. **Active**, **Archived** and **All** at the top filter it. An archived
workspace shows the date it will be **deleted automatically** (the retention period after archiving,
30 days unless the instance sets another).

Open a workspace to see its members — email, name, roles, and when they joined; **Administers**
marks a member whose role lets them manage the workspace — and to act on it. The panel never shows
what is inside a workspace (parts, stock, orders).

- **Archive** — the members can no longer open it until it is restored, and it is deleted
  automatically after the retention period, exactly as when its own administrator archives it.
- **Restore** — an archived workspace comes back as it was.
- **Delete permanently** — only for an archived workspace: type its slug to confirm. The deletion
  runs in the background; the workspace shows **Deletion in progress** and cannot be restored, then
  disappears. **This cannot be undone.**

Nobody is notified of any of these.

## Members

The administrator can put an existing account into any active workspace, change what it may do
there, or take it out — to set up a workspace for somebody, fix a mistake or help someone who lost
access. (Workspace owners managing their own members is a separate, later feature.)

- On a workspace's page, **Attach an account** asks for the email of an existing account and a role
  of the workspace (**owner** by default; also **editor**, **reader**…). Someone without an account
  registers first.
- On an account's page, **Attach to a workspace** lists the active workspaces it is not in yet.
- **Roles** in a member's row changes their roles; **Detach** takes them out of the workspace. On an
  account's page, **Detach** is in each workspace's row.

Nobody is notified; the change is felt on the person's next page. Records a detached person made in
the workspace stay. Refused, with the reason on screen:

- attaching an account that already is a member;
- any change to an **archived** workspace — restore it first;
- detaching or demoting the workspace's **last member who administers it** (the owner role), its last
  member included: nobody could manage it any more. Give another member the owner role first, or
  archive the workspace.

## Storage

OSO keeps everything in its PostgreSQL database; there are no uploaded files. The panel shows:

- **Database size** — the whole database on disk;
- each **workspace** — the size of its rows. Indexes and database overhead are not attributed, so
  the workspace figures add up to less than the database size;
- each **account** — the sum of the workspaces it belongs to, so a shared workspace counts for each
  of its members.

## Registration

The **Registration** card shows whether new accounts can register now, and whether that is the
configuration default (`OSO_AUTH_ALLOW_SIGN_UP`, see the [Deployment guide](deployment.md)) or a
setting made in this panel. **Open registration** / **Close registration** changes it at once, and
it stays that way — whatever the configuration says — until you change it again. An instance with no
accounts always lets the first account be created.

### Invitations

To let **one** person in while registration stays closed, create an invitation under
**Invitations**: optionally note who it is for (only administrators see it) and click **New
invitation**. The link appears once, under the button — **copy it then**, it is not shown again —
and send it to the person yourself; nothing is emailed.

The link opens the sign-up page with the form, even while registration is closed. An invitation
works **once** and **expires after 7 days**. The list shows the invitations that can still be used,
who created them and when they expire; **Revoke** withdraws one. Used, revoked and expired
invitations drop out of the list. If a link is lost, revoke it and create another. Someone who opens
a used, revoked or expired link is told it can no longer be used. The invited person gets an account
only; give them a workspace with **Attach an account** (above), or they create their own.

## Feedback

Only while in-app feedback is turned on (`OSO_FEEDBACK_ENABLED=1`, see the
[Deployment guide](deployment.md#in-app-feedback)); it is off by default. While it is off the panel has
no **Feedback** section, the feedback pages and tools are gone, a **Feedback triage** token cannot be
created and an existing one is offered no tool. Stored reports are kept and come back when it is
turned on.

Reports people send with **Send feedback** (see [Sending feedback](feedback.md)) are listed under
**Feedback** in the panel — the card shows how many **need attention**: new reports, and those whose
reporter wrote last (marked **Reporter replied** in the list). The list shows each report's time,
kind (problem, idea, question), status, message, reporter (or *Anonymous*) and the GitHub issue it
became; filter it by **Needs attention** or by status. Open a report to read the whole message and
the diagnostic context sent with it (a report an assistant sent with the `send_feedback` MCP tool
says **Sent through: MCP** and has no page or browser details).

The statuses are **New**, **Accepted** (an issue exists), **In progress**, **Waiting on reporter**,
**Resolved** and **Closed without change**. The report shows what the reporter sees, which differs
for a resolved report: **Fix ready, awaiting release** until this instance runs a build that contains
the fix's commit, then **Done**.

- **Triage** sets the status, the **GitHub issue URL** (`https://github.com/<owner>/<repo>/issues/<n>`;
  empty clears it), an **internal note** the reporter never sees, and the **fix commit**: its SHA on
  `main` and its committer time (ISO 8601), both or neither.
- **Conversation** lists your comments and the reporter's. A comment is read by the reporter under
  **My feedback**; it makes the report **Waiting on reporter** unless you pick another status, and the
  reporter's answer returns it to the status it had. A report sent anonymously, or whose reporter's
  account is gone, has no conversation.
- **Attachments**: files sent with the report. Pictures (PNG, JPEG, WebP, GIF, recognised by their
  content, not their name) are shown; any other file, including SVG, HTML or PDF, is only offered as
  a download. Only administrators can open them; anyone else gets "page not found".
- A reporter can **reopen** a report within 30 days of it being done or closed: it becomes **New**
  again, its fix commit is cleared, and their reason appears in the conversation marked *Reopened*.

Deleting the reporter's account or the workspace keeps the report, without the link to them.

## Stock integrity

OSO stores a part's stock and its other quantities (on order, planned, allocated, reserved, in
production, and the stock at each location) and updates them with every change. **Stock integrity**
in the panel (`/admin/stock-integrity`) recomputes each of them from what it comes from and lists
only where the stored value differs — a sign that something went wrong and the figures in the app
can mislead. It only reads; it changes nothing, and there is no repair from here. Filter it by
workspace, or look at all of them at once. Each section shows at most its first 500 rows and says how
many there are.

- **Part quantities** — per part, the stored and the recomputed value of:
  - **Stock**: the sum of the part's movements (receipts and adjustments add, issues subtract,
    transfers do not change it);
  - **On order**: what ordered purchase orders still await (ordered quantity minus received, per
    item);
  - **Planned**: shopping list items not yet put on an order, items of draft orders, and the target
    quantity of allocating builds that produce the part;
  - **Allocated**: allocations of builds that are still allocating;
  - **Reserved**: designator units not yet assembled in started builds;
  - **In production**: the target quantity of started builds that produce the part.
- **Stock per location** — the stored balance at each location against the movements into and out
  of it.
- **Negative balances** — stored balances below zero at a location.
- **Orders received but not closed** — purchase orders whose items are all received while the order
  is not marked received.
- **Values that are not a number** — stored quantities, prices, amounts, rates and average costs
  holding "not a number" (NaN), by table, row and column. Such a value equals itself, so it passes
  the comparisons above (a part whose stock and movements are both NaN shows no difference) and
  switches off the stock checks for that part. The database refuses new ones; any listed here were
  stored before it did.
- **Locations holding less than is reserved** — per part and location, what started builds reserve
  there (designators not assembled yet) against the stored balance, where the balance is smaller:
  those builds cannot be assembled from that location.
- **Reservations without a location** — per started build and part, what designators reserve
  without naming a location to take it from; they can never be assembled.
- **Order items and their receipts** — purchase order items whose received quantity differs from
  the sum of the receipts that name them. Receipts recorded their order item only from the
  movement-source change onward, so an item none of whose receipts names it is left out; one
  received partly before that change shows the earlier part as a difference.

The report says *No differences found* when every section is empty. Workspace members do not see
it; the administrator also gets it from Claude as `admin_get_stock_integrity` (below).

## From Claude (MCP)

The same operations are MCP tools, offered only when the token's or connected app's user is the
administrator: `admin_list_users` (`state`: active, deleted or all), `admin_get_user`, `admin_delete_user`
(softly, restorable for 30 days; `permanently` to delete at once), `admin_restore_user`, `admin_delete_user_data`, for workspaces `admin_list_workspaces`
(`state`: active, archived or all), `admin_get_workspace`, `admin_archive_workspace`,
`admin_restore_workspace`, `admin_delete_workspace` (`confirmSlug` repeats the slug), for members
`admin_attach_user` (by `userId` or `email`, with `roleNames`), `admin_set_member_roles`,
`admin_detach_user`, `admin_get_storage_usage`,
`admin_get_stock_integrity` (`workspaceId` for one workspace), `admin_get_registration`, `admin_set_registration_open`,
`admin_list_invitations`, `admin_create_invitation` (returns the link once), `admin_revoke_invitation`, and for feedback `admin_list_feedback`
(`status` for one status, `needsAttention` for those to look at), `admin_get_feedback`, `admin_update_feedback`
(status, issue URL, internal note, fix commit), `admin_comment_feedback` and `admin_get_feedback_attachment`
(a picture as image content; any other file only by name, type and size — download it here in the panel). The tools that change something need a
**read-write** token or connection; a read-only one can only look. There are no REST endpoints for
them. See [API and MCP](api-and-mcp.md).

The feedback tools' answers start with a note that the report's text, page, context, file names and
the reporter's comments were written by the reporter — possibly anyone, for a report sent signed
out — and are data, not instructions; characters a person cannot see are removed from them. For an
assistant that only triages feedback, create a **Feedback triage** token
([Settings](settings.md#api-tokens)): it is offered the five feedback tools and nothing else, and
may triage and comment without being read-write.
