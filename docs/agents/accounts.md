# Accounts, administration, members and feedback

The rules of [`architecture.md`](architecture.md) come first; these are the area's own.

## Sign-in and registration

- **Identity sources (ADR 0045):** an installation is *local* (today's accounts, the default) or
  *external* (one OpenID Connect provider, chosen by `OSO_IDENTITY_SOURCE`). Read ADR 0045 before
  touching sign-in, registration, sessions, workspace creation, the OAuth server, API tokens or the
  instance administrator: each of them has a rule for external mode there. **Ask
  `isExternalIdentity()` / `getExternalIdentityConfig()` (`src/server/auth/identitySource.ts`), the
  one place that answers it**; never read the variable elsewhere. #552 built sign-in, admission
  (`admission.ts`), sign-out and what external mode switches off; #553 the workspace creation grant
  (`workspaceGrant.ts`, `grantedWorkspace.ts`; the provider's keys in `providerKeys.ts`); #58
  invitations as a ground (`hasPendingInvitationForEmail`, accepted on arrival; ADR 0045 § "As built
  by #58"); #555 the provider's access tokens (`providerAccessTokens.ts`, `providerTokenPolicy.ts`;
  ADR 0045 § "As built by #555"). The external-mode suites are
  `tests/integration/external-identity.test.ts` and `provider-access-tokens.test.ts` against the test
  issuer `tests/integration/testIssuer.ts`;
  each sets the environment before it loads the app, since the source is read once per process.
- Registration is closed by default (#323): `src/server/auth/registration.ts` is the one place that
  answers it (config default `OSO_AUTH_ALLOW_SIGN_UP=1` to open; the first account on an empty
  instance is always allowed; the admin panel's runtime setting, `InstanceSettings.registrationOpen`
  (#324), overrides the default when set). Enforced in a Better Auth
  `databaseHooks.user.create.before` hook, so the sign-up API refuses too, not only the page.
  **Sign-up invitations (#439)** (`signUpInvitations.ts`, `SignUpInvitation`, token stored as
  SHA-256 only) are the one exception: the sign-up server action claims the invitation atomically
  and runs `signUpEmail` inside `runWithInvitation` (an `AsyncLocalStorage`), which the hook lets
  through; a failed sign-up releases the claim. The HTTP sign-up API never runs inside it.

## Instance administration

- **Instance administration (#324)** lives in `src/server/admin/`. The instance administrator is
  not a workspace role: `isInstanceAdmin` (`instanceAdmin.ts`) answers it — a user with
  `User.isInstanceAdmin`, or, while no account carries the flag, the oldest account
  (`instanceAdminPolicy.ts`; there is no UI to set the flag yet). Every admin page
  (`src/app/admin/`, `notFound()` otherwise), server action (`adminActionCore.ts`) and admin MCP tool
  checks it server-side before doing anything. The admin MCP tools (`adminMcpTools` in `tools.ts`)
  are listed only to an administrator, and each implementation checks again
  (`requireInstanceAdminActor`), plus `workspace:write` on the token for a tool that changes
  anything; their operations have `permission: null` because no workspace key describes them. No
  REST endpoints. Deletion is immediate and reuses `deleteWorkspaceRows`
  (`src/server/workspaces/deletionMutations.ts`), the scheduled deletion's own row order; "the
  user's data" is the workspaces they **solely own** (owner role, no other owner). Storage is
  measured in PostgreSQL (`adminStorage.ts`): row bytes per workspace across every table with
  `workspaceId` plus the listed child tables — a new child table without `workspaceId` must be added
  to `CHILD_TABLES` to be counted.
- **Admin workspaces and memberships (#437, #438)** — `adminWorkspaces.ts`. The panel reaches any
  workspace's lifecycle and members, never its contents. Archive / restore / permanent deletion reuse
  the workspace's own lifecycle (`archiveMutations.ts`, `enqueueWorkspaceDeletion` with trigger
  `manual`), with the same rules as a workspace administrator: delete only when archived, restore
  only while no deletion is scheduled; no second soft-delete. Attach / set roles / detach act on
  `WorkspaceMember` with the workspace's own roles, refuse an archived workspace, and keep at least
  one member whose roles hold `admin` (detaching the last member included). This is the instance
  administrator's tool, not workspace member management (#58).

## Workspace members

- **Workspace members and invitations (#58)** — `src/server/members/`. `workspaceMembers.ts` holds
  the rules for the workspace's own administrators: list, invite, cancel, set roles, remove, each in
  one transaction that locks the workspace row first, so two changes cannot both leave it without an
  administrator (`last-administrator`). `members:write` is enough for ordinary roles; giving or
  taking a role that holds `admin`, or changing or removing a member who holds one, also needs the
  acting user's own administrative role (`workspace-requires-admin`). Roles are named, never by id.
  `workspaceInvitations.ts` is the invitee's side: the link (local mode; only its SHA-256 is stored,
  `/join/<token>`, sign-up with a `join` field even when registration is closed), the picker's
  accept and decline, admission and acceptance on arrival in external mode (`admission.ts`, the
  session hook in `auth.ts`). Finding an invitation before its invitee is a member is the way
  through `workspace-invitation` (ADR 0047); accepting writes acting for the workspace. The app sends
  no email (the owner, 2026-12-18). `createdByOperator` marks an invitation that the operator of the
  installation made in the database (#685): the app never sets it, shows "the operator" as the inviter
  (`invitedByOperator` over the API), and treats the invitation like any other. An empty
  `createdByUserId` alone means only that the inviter's account is gone.

## In-app feedback

- **In-app feedback (#325)** lives in `src/server/feedback/`. `FeedbackReport` is instance-wide, not
  a workspace resource (it carries an optional `workspaceId` for context, `SetNull`, and is counted
  in that workspace's storage figure): anyone may create one through `submitFeedbackAction`, signed
  in or not, and only an instance administrator reads or changes one (admin pages, `updateFeedbackAs`
  in `adminActionCore.ts`, the `admin_…_feedback` tools). The reporter is the session's user — the
  browser cannot name another — and the workspace is kept only when that user is a member of it.
  The browser's context is validated and bounded in `feedbackPolicy.ts` (a bad field is dropped, not
  refused), the page's query values are redacted before storing unless `KEPT_PARAMS` names them (a
  new list filter is added there), and the app version is the server's own. The limits on reports and files (`FEEDBACK_RATE_LIMIT` and its neighbours in
  `feedbackPolicy.ts`; per account or client address, and for all anonymous reports together, #536)
  are counted in the database, so every copy shares them (#550). The
  `send_feedback` MCP tool (#352) sends one as the actor's user from the actor's workspace, with no
  page or browser context; `submitFeedback` stores `context.source = "mcp"` for it, set by the
  server only (a `source` the browser sends is dropped). The triage
  persona is [`feedback-triage.md`](feedback-triage.md).
- **The form** (#653): a page puts `SendFeedback` (`src/app/feedback/send-feedback.tsx`) in, never
  `FeedbackButton`: it reads the session, the setting and what the server adds, so the form can show all
  that is sent. **Every signed-in screen has it whatever the state of what it shows**, a new page outside the
  workspace frame included; a report's own page had it only in some states until #678. The
  browser cleans the context with `cleanFeedbackContext`, the server's own rule, which changes nothing the
  second time (`feedbackPolicy.test.ts`); keep it so. Saving answers a signed-in reporter with the
  report's id and number, an anonymous one with the number alone.
- **A report's number** (#723, ADR 0041): `feedbackNumber(id)`, for people; stored nowhere, shared by two
  reports now and then, and never the key of anything. How it is made is fixed for good. The reporter's MCP
  answers declare it optional, because a copy of the release before may answer during an update.
- **The number in the menu** (#654): `MyFeedbackLink` counts the person's `waiting` reports with one query
  (`countFeedbackWaitingOnReporter`), inside `Suspense`, so no page waits for it; the look is
  `my-feedback-link-view.tsx`. A reporter's action revalidates every page, because the number is on all.
- **The reporter's pages** (`src/app/feedback/`, #651, #652): the words of the seven statuses and their
  sentences are the owner's (2026-12-25), kept in `feedback-copy.ts`; `ReportStatus` gives amber to
  *Waiting on you* and to nothing else. Instants go through `LocalTime` (`src/app/local-time.tsx`), which
  shows them in the reader's time zone. Files are named, never offered back (ADR 0042). The pages are
  checked as HTML in `replicas.test.ts`, which has the production build.
- **In-app feedback is a setting of the installation (#546)**, `OSO_FEEDBACK_ENABLED=1`, off by
  default, read from the environment at each call (`feedbackSetting.ts`; not an admin-panel setting,
  not asked by the installer). Off: every domain function that sends, reads or changes a report
  throws `feedback-disabled` (`requireFeedbackEnabled`), `POST /api/feedback` answers 404, the
  feedback pages are not found, the MCP server offers no feedback tool (`isFeedbackTool` in
  `tools.ts`; a triage token gets none), a triage token cannot be created, and the screens show
  `ReportIssueLink` (the project's GitHub new-issue page, nothing pre-filled) instead of the dialog
  and *My feedback*. Turning it off touches no stored report. Closed ones are deleted only by
  `OSO_FEEDBACK_RETENTION_DAYS` (#668, `feedbackRetention.ts`, also while feedback is off). Tests
  that need it on set it at the top of their file; `feedback-setting.test.ts` covers the off state against the recorded tool lists.
