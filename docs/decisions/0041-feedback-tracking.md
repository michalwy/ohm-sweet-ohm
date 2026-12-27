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
   (every deploy restarts it) and hourly. A report whose fix was already in the build when it was
   recorded is done at once and can be reopened at once, for 30 days from then, without waiting for
   the worker (#678). Once delivered, a report stays done even on an older build.
   `closedAt` is set when a report is resolved or dismissed. The reopen window counts from
   `deliveredAt` (done) or `closedAt` (closed without change).
4. **A conversation is a table of comments** (`FeedbackComment`: report, author `reporter` /
   `admin`, author account with `SET NULL`, kind `comment` / `reopened`, body). The report keeps
   `lastCommentBy` and `lastCommentAt`, so the admin list can show what needs attention (new, or the
   reporter wrote last) without reading comments.
5. **A question remembers where it interrupted.** An administrator's comment sets `waiting` unless it
   names another status, and stores the status it had in `resumeStatus`; the reporter's answer
   returns to it (or to `triaged`). Setting a status by hand clears it. A question on a closed report
   opens it, which clears both dates; the answer closes it again, and they count from the answer (#729).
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
   `send_feedback`: they touch only the caller's own reports. `send_feedback` answers with the
   report's `id`, `number` and `status`; the list has the start of each message and `get_my_feedback` the whole
   (#650).

## Consequences

- The release image depends on its build argument for *Fix ready* to turn into *Done* on time; a
  missing date errs on the side of *Done*.
- No email is sent: the reporter learns of news on **My feedback** (OSO sends no email at all).
- The triage persona (`docs/agents/feedback-triage.md`) now asks questions and records fixes.

## Amendment (2026-12-25, #655)

The owner decided on 2026-12-25 that a person gets a mail when they are written to and when their
report is done, with one switch that turns both off, on at the start, and that an installation that
sends no mail has no switch. OSO still sends none. Where the accounts are kept by an external provider
(ADR 0045), the provider may send it; the operator says so with `OSO_OIDC_FEEDBACK_MAIL=1`, and *My
feedback* then says when mail comes and links to the account page, where the switch is. The setting
belongs to external mode, because only a provider has the switch: with the installation's own accounts
it is not read, like the other `OSO_OIDC_…` settings, and the page says nothing about mail.

## Amendment (2026-12-25, #668)

The owner decided on 2026-12-25 that closed reports do not have to stay for good. An installation may
set `OSO_FEEDBACK_RETENTION_DAYS`: the worker's daily `feedback-retention` job then deletes a report,
with its files and comments, that many days after `closedAt`. Off by default, so that no update deletes
anybody's reports; a value that is not a whole number above zero counts as not set. The time counts
from `closedAt` also for a report whose fix has not reached the installation, and reopening clears it.
A time shorter than the reopen window ends that window early; the Deployment guide says so.

## Amendment (2026-12-26, #723)

The owner decided on 2026-12-26 that every report has a number that people can use, five characters such
as `4W8PM`, and that a mail about a report, where the provider sends one, names it.

- **It is worked out from the report's `id` and not stored** (`feedbackNumber.ts`): SHA-256 of the id as
  stored, the first 8 bytes as an unsigned big-endian number, the remainder by 28⁵, in base 28 with the
  characters `23456789BCDFGHJKMNPQRSTVWXYZ`, filled with `2` on the left. So there is no migration, reports
  from before have one, whoever knows the id arrives at the same number, and it does not tell how many
  reports there are. The way it is made never changes: people have written numbers down, and
  `feedbackNumber.test.ts` holds it to fixed values. Counting reports was rejected for all four reasons.
- **Two reports can share one** (with 1,000 reports, about 3 % that any two do). Code, tools and links
  therefore use the id, and a search by number shows every match. The search hashes every id, which is
  milliseconds for tens of thousands.
- **It opens nothing**, so an anonymous reporter gets it when sending, though never the id.
