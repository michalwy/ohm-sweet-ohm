---
title: Workspaces
---

## Sign In And Enter A Workspace

When you open OSO, start by signing in (or signing up if this is your first time).

If your installation signs you in through its own identity provider, opening OSO takes you to that
provider's sign-in page instead, and back to OSO afterwards. You get in only if you are a member of a
workspace there; otherwise OSO shows a *No access* page with a link to your account at the provider
and a way to use another account. An **Account** link beside *Sign out* opens your account at the
provider, where your name, email and password are managed. Signing out also signs you out at the
provider. See [Signing in through your own identity provider](deployment.md#signing-in-through-your-own-identity-provider).

While you are signed in, OSO keeps your network address and your browser's description with your
session. Signing out removes them at once; a session that ran out by itself is removed within a day.

After sign-in, you land on **Workspaces**. This is your entry point to everything else:

- create a new workspace by entering a name
- open an existing workspace
- sign out from the header

If your installation signs you in through its own identity provider and that provider keeps a list of
all your workspaces, you land on that list instead, and **Switch workspace** (in the menu under your email) opens it too: it also
shows workspaces kept in other installations. OSO's own **Workspaces** page then lists only the ones
kept here, with a link to **All your workspaces**.

A new installation has no workspace at all: the first person creates one here. Installations set up
before this changed may still list a *Default workspace* (address `default`) in the administration
panel, which the installation created by itself; when it is empty, an administrator can delete it.

If your installation signs you in through its own identity provider, a new workspace is not created
here. **New workspace** (when the installation offers it) takes you to your account at the provider,
which chooses the workspace's address and sends you back to OSO with a one-time link. OSO then shows
that address, and the name when the provider chose one too; you pick the primary currency and the
starting data below and press **Create workspace**. You become its owner, as always. If you were not
signed in, OSO signs you in first, even if you are not a member of any workspace yet. The link works
once, only for the account it was made for, and only for a few minutes; otherwise OSO says why it
cannot use it and you start again from your account. Creating a workspace through the API or MCP is
not possible in such an installation.

Think of a workspace as one workshop environment with its own parts, categories, attributes, locations, and settings.

### Members And Invitations

A workspace's administrators bring other people in from **Settings → Members** (see
[Members](settings.md#members)). OSO never sends an invitation email; how an invitation reaches the
person depends on how your installation signs people in:

- **With OSO's own accounts**, inviting gives you a link to copy and pass on yourself. Whoever opens
  it signs in, or creates an account there even when sign-up is otherwise closed, and joins the
  workspace with the roles the invitation names. The link works once and for 7 days; after that, or
  once it is cancelled, OSO says it can no longer be used and the administrator makes a new one.
- **Through your installation's own identity provider**, there is no link. The invitation names an
  email address, and a person who signs in at the provider with that address, verified there, is let
  in and joins the workspace (only someone who is not yet a member of any workspace joins this way
  at once; anyone else sees the invitation on **Workspaces**, below).

**Pending invitations on the Workspaces page.** When you are already signed in and an invitation is
addressed to your account's email, **Workspaces** lists it with the workspace's name, who invited
you and until when it is valid. **Accept** opens the workspace; **Decline** removes the invitation.
An invitation to a workspace you already belong to is not shown.

**How long invitations are kept.** An invitation holds the invited email address. It is removed 90
days after it was accepted, declined or cancelled, or after it ran out. A member who joined through
it stays a member.

Removing a member takes effect at their next request: the workspace disappears from their list and
its pages and API calls are refused. What they created stays in the workspace.

### Starting Data Presets

When creating a workspace you can choose one of four starting data options:

- **Empty workspace** (default) — the workspace starts with no data. Best when you want to build your part library from scratch.
- **Starter dictionaries only** — seeds only the dictionary layer: a broad category tree (modeled after a real electronics distributor's category hierarchy — passives, semiconductors, ICs, optoelectronics, electromechanical, connectors, crystals/timing, protection, and sensors, each broken into specific subcategories) with the correct attribute bindings, a curated attribute list, common manufacturers and suppliers, and a few extra stock-keeping units (Grams, Rolls, Boxes, Sets) alongside the always-on Pieces/Meters/Liters. No parts, locations, or stock are created — ideal when you want a head start on setup but plan to enter your own real parts.
- **Demo parts** — seeds the workspace with ~250 real electronic parts across common categories (resistors, capacitors, MOSFETs, microcontrollers, connectors, and more), complete with categories, attributes, manufacturers, and storage locations.
- **Demo parts + orders** — everything in "Demo parts" plus two shopping lists and three purchase orders (one received, one ordered, one draft) so you can explore the full ordering workflow immediately.

Seeded data behaves identically to data you create yourself — you can edit, delete, or extend any of it. The preset cannot be changed after the workspace is created.

Unlike the demo presets, starter dictionaries can also be loaded into an existing workspace at any time from **Settings → General** — see below.

### Archiving And Restoring A Workspace

If you no longer actively use a workspace, you can archive it. Archiving removes it from the active workspace list and makes it inaccessible to members until it is restored. All data is preserved.

**To archive a workspace** (admins only):

1. Open the workspace.
2. Navigate to **Settings → General**.
3. Click **Archive workspace** in the danger zone.
4. Confirm in the dialog. You are redirected to the Workspaces page.

**To restore an archived workspace** (admins only):

1. Open the Workspaces page.
2. Scroll to the **Archived workspaces** section (only visible when at least one workspace is archived).
3. Click **Restore** next to the workspace you want to reactivate.

The workspace immediately reappears in the active list and is accessible again to all members.

**What members see:** If a member navigates to an archived workspace URL, they are redirected to the Workspaces page with a notice that the workspace has been archived.

**Automatic deletion after the retention period:** Archived workspaces are automatically and permanently deleted after a retention period (default: 30 days). The Workspaces page shows the scheduled deletion date next to each archived workspace. If you restore the workspace before that date, the automatic deletion is cancelled. Once the retention period expires and deletion is scheduled, restoration is no longer possible.

### Loading Starter Dictionaries Into An Existing Workspace

If a workspace started empty and you want the same head start the "Starter dictionaries only" preset gives at creation, you can load it at any time from **Settings → General**.

This action is **additive and non-destructive**: it only adds categories, attributes, manufacturers/suppliers, and extra stock units that don't already exist — it never deletes or overwrites existing data, and it does not add any parts, locations, or stock. It is safe to run more than once.

**To load starter dictionaries** (admins only):

1. Open the workspace.
2. Navigate to **Settings → General**.
3. Click **Load starter dictionaries**.

### Counting Use

Some installations count which parts of OSO are used. Where yours does, **Settings → General** has **Counting
use** for the workspace's administrators: it lists what is counted, and **Count the use of this workspace** switches it
off or on for the whole workspace. Switched off, nothing new is counted from that moment.

It does not name anybody: the workspace stands there as a code. Reports of errors, and events that belong to no
workspace, are not covered by the switch. If you do not see it, your installation does not count use.

### Space Used By Files

Where your installation keeps files, **Settings → General** shows every member how much space this workspace's files take. It is
the size of what people added: the smaller versions that OSO makes of pictures are not counted. There is no limit for a
workspace, only one for a single file, which whoever runs the installation sets. If you do not see it, your installation keeps no files.

### Resetting A Workspace To Demo Data

If you use a workspace as a sandbox or playground, you can wipe all its domain data and replace it with a fresh demo preset in one step — without deleting and recreating the workspace.

**What is preserved:** the workspace name, URL slug, member list, roles, and integration settings.

**What is deleted:** all parts, inventory entries, categories, attributes, locations, organizations, purchase orders, shopping lists, and files currently in the workspace.

**Presets available:**
- **Parts only** — categories, attributes, manufacturers, storage locations, and 200+ real electronic parts with plausible stock levels.
- **Parts + POs & shopping lists** — everything in "Parts only", plus sample purchase orders in various states and a couple of shopping lists.

**To reset a workspace** (admins only):

1. Open the workspace.
2. Navigate to **Settings → General**.
3. Click **Reset to demo data** in the danger zone.
4. Select the desired preset.
5. Click **Reset workspace** to confirm. The operation runs synchronously; the page navigates to the parts list when complete.

**There is no undo.** All current workspace data is permanently deleted before the new preset is imported.

### Permanently Deleting A Workspace

Permanent deletion removes the workspace and all of its data — parts, inventory, purchase orders, organizations, attributes, and everything else — completely and irreversibly.

Deletion can happen in two ways:
- **Automatically** — after the retention period expires (default: 30 days after archiving), the system schedules deletion without any manual action. See the note above under archiving.
- **Manually** — an admin triggers deletion immediately from the Workspaces page.

**Requirements:**
- The workspace must be archived first. Permanent deletion is only available from the archived state.
- Only workspace admins can trigger manual deletion.

**To permanently delete an archived workspace** (admins only):

1. Open the Workspaces page.
2. Scroll to the **Archived workspaces** section.
3. Click **Permanently delete** next to the workspace.
4. In the confirmation dialog, type the exact workspace name and click **Delete**.

Once deletion is confirmed, the workspace enters a **"Deletion in progress"** state visible on the Workspaces page. The Restore button disappears; restoration is no longer possible. The actual deletion runs in the background and the workspace disappears from all views when complete.

**There is no undo.** If you are unsure, restore the workspace first and leave it archived until you are certain.

### Switching Between Light And Dark Theme

OSO supports both a **Light** and a **Dark** color theme. Inside any workspace, click your email at the bottom of the sidebar and choose **Auto** (as your system is set), **Light** or **Dark**. Your preference is saved in the browser and restored automatically on your next visit.
