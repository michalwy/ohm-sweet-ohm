# ADR 0041 — Following a Feedback Report

## Status

Accepted (2026-12-17, #514). The owner asked on 2026-12-17 for the feedback tracking of his other app
(Darkroom) and delegated the choices to "Darkroom's choices or the recommendation" (#514
*Decisions*). The mechanism is recorded here.

## Context

Since #325 a report sent with **Send feedback** could not be read back by its sender, and the triager
could not ask anything. "Fixed" meant nothing to the reporter either: OSO runs on its owner's
instance, which updates only when a release is deployed, so a fix merged on `main` is not yet a fix
the reporter can see.

## Decision

1. **Statuses are added, not renamed.** `new` and `triaged` keep their stored values; `in_progress`,
   `waiting`, `resolved` and `dismissed` are added to the enum (`ALTER TYPE … ADD VALUE`). The
   reporter sees its own words (`REPORTER_STATUSES` in `feedbackPolicy.ts`): *Accepted* for
   `triaged`, *Closed without change* for `dismissed`, and for `resolved` either *Fix ready,
   awaiting release* or *Done*.
2. **"Done" is per instance, by commit time.** A resolved report may name its fix: the merge
   commit's SHA and committer time. The image build passes `OSO_COMMIT_DATE` (the committer time of
   the commit it is built from) as a build argument; the app reads it (`getBuildCommitDate`). The fix
   is in the build when its time is at or before the build's, which holds because `main` takes rebase
   merges only, so its history is linear. A build without the date (a local checkout) and a report
   resolved without a fix count as done. Release tags and asking GitHub at run time were rejected:
   the first needs a mapping from commits to tags, the second a network call and a token.
3. **Delivery is recorded once.** `deliveredAt` is set when a report is resolved on a build that
   contains its fix, and otherwise by `deliverFeedbackFixes`, which the worker runs when it starts
   (every deploy restarts it) and daily. Once delivered, a report stays done even on an older build.
   `closedAt` is set when a report is resolved or dismissed. The reopen window counts from
   `deliveredAt` (done) or `closedAt` (closed without change).
4. **A conversation is a table of comments** (`FeedbackComment`: report, author `reporter` /
   `admin`, author account with `SET NULL`, kind `comment` / `reopened`, body). The report keeps
   `lastCommentBy` and `lastCommentAt`, so the admin list can show what needs attention (new, or the
   reporter wrote last) without reading comments.
5. **A question remembers where it interrupted.** An administrator's comment sets `waiting` unless it
   names another status, and stores the status it had in `resumeStatus`; the reporter's answer
   returns to it (or to `triaged`). Setting a status by hand clears it.
6. **Only a signed-in report is followable.** An anonymous report, or one whose reporter's account is
   gone, has no conversation (`feedback-not-followable`). A reporter reads only their own reports;
   anybody else's answers as `feedback-not-found`, so its existence is not revealed.
7. **Reopening** within 30 days of done or closed returns the report to `new`, clears the fix and
   both dates, and keeps the reason as a comment of kind `reopened`. A comment or a reopening fires
   the existing notification (#326), as a new report does.
8. **The internal note** (`adminNote`) is read only by administrators; the reporter's views select
   their fields explicitly and never include it.
9. **MCP**: the reporter's tools (`list_my_feedback`, `get_my_feedback`, `comment_on_my_feedback`,
   `reopen_my_feedback`) are offered to every user and allowed on read-only connections, like
   `send_feedback`: they touch only the caller's own reports.

## Consequences

- The release image depends on its build argument for *Fix ready* to turn into *Done* on time; a
  missing date errs on the side of *Done*.
- No email is sent: the reporter learns of news on **My feedback** (OSO sends no email at all).
- The triage persona (`docs/agents/feedback-triage.md`) now asks questions and records fixes.
