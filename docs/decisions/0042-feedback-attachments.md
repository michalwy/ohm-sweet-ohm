# ADR 0042 — Files Attached to Feedback

## Status

Accepted (2026-12-17, #515). The owner asked on 2026-12-17 for the feedback attachments of his other
app (Darkroom), with its limits (5 files, 10 MB each, 20 MB together) and its rule that a file is an
image only when its content is one, and left where the bytes are kept to this change (#515
*Decisions*). The mechanism is recorded here.

Files of workspaces follow § *Decision*'s rules on kinds and headers, and are kept outside the database: [ADR 0057](0057-file-store.md) (#910).

## Context

OSO has no file storage: no object store, no upload directory, no volume for user files. A report is
rare (a handful a week on one instance) and holds at most 20 MB. Server actions accept at most 1 MB
of body by default, and raising that limit would raise it for every action.

## Decision

1. **The bytes live in PostgreSQL**, in `FeedbackAttachment.data` (`bytea`), one row per file,
   deleted with its report. Rejected: a directory or volume (a new piece of infrastructure to provide,
   back up and restore separately from the database, for a few megabytes a week); an object store (a
   new provider and secret). The database backup already covers the files; a report and its files can
   never drift apart.
2. **A report with files is posted to `POST /api/feedback`** as multipart form data (the same
   `submission` JSON the server action takes, and up to 5 `files`); a report without files still goes
   through the server action. The route refuses a body announced over 21 MB before reading it, checks
   the limits again after, and takes the reporter from the session cookie, or nobody.
3. **Cross-site requests are refused**: the dialog sends the header `x-oso-feedback: 1`, which a form
   on another site cannot send without a CORS preflight that OSO never answers, and a request whose
   `Sec-Fetch-Site` is anything but `same-origin` is refused. Server actions get this from Next.js;
   a route handler needs it said.
4. **A file is an image only when its bytes are one**: PNG, JPEG, WebP and GIF by their signatures
   (`detectImageType`). What the browser declared is stored (`declaredType`) for the record and never
   used. SVG, HTML, PDF, and a file whose declared type lies are served as
   `application/octet-stream` with `Content-Disposition: attachment`. The type is read from the bytes
   again when a file is served.
5. **Every file answer** carries `X-Content-Type-Options: nosniff`, a content security policy with
   `sandbox` and `default-src 'none'`, `Cross-Origin-Resource-Policy: same-origin`, no referrer, and
   `Cache-Control: private`, so nothing a reporter sent can run as a page of OSO. The headers of every
   other answer (`next.config.mjs`, #843) would replace these, so that list leaves this address out.
6. **Only instance administrators read files**: in the admin panel, at
   `/admin/feedback/<report>/attachments/<file>`, which answers anyone else "not found", and with
   `admin_get_feedback_attachment`, which answers an image as image content and any other file as an
   embedded resource (`blob`) — since #537 (ADR 0043) only by name, type and size. A reporter does not get their files back: they sent them.
7. **Over MCP**, `send_feedback` takes `attachments` as base64 with a name each; the same limits
   apply to the decoded bytes.

## Consequences

- The database grows by what reporters attach (at most 20 MB a report, 5 reports per reporter per
  10 minutes). Deleting a report deletes its files.
- The triage persona looks at files but never copies them, or personal data in them, to GitHub
  (`docs/agents/feedback-triage.md`).

## Amendment (2026-12-17, #536)

The owner decided on 2026-12-17 to bound what feedback can cost the instance with limits and
quotas. The per-report limits above stay; around them:

1. **Files only from signed-in reporters.** An anonymous report is text only: the dialog offers no
   files on the sign-in and sign-up pages, `POST /api/feedback` refuses a request without a session
   (`feedback-attachments-sign-in`), and `submitFeedback` refuses files without a reporter.
   Registration is closed by default, so a reporter with files is someone the instance let in.
2. **Nothing is read before the request may be served.** In order: the dialog's header and
   `Sec-Fetch-Site`; a `Content-Length`, when announced, within 21 MB; the session; the account's
   upload limit (5 per 10 minutes); one of 2 reading slots (`503` when both are taken).
3. **The body is counted while it is read** (`readBoundedBody`) and reading stops past 21 MB,
   whatever was announced; a body without a length is accepted, because a proxy may forward one that
   way, and is bounded the same. At most two bodies are held at once, so the memory an upload can
   take is bounded by the slots, not by the number of requests.
4. **Quotas over time**, summed from the stored sizes: an account's files of the last 24 hours at
   most 60 MB, and files on reports still `new` at most 200 MB for the whole instance
   (`feedback-attachments-quota`). Triage frees the second.
5. **Anonymous text reports** count against an instance-wide limit of 20 an hour, asked before the
   per-address one, so an address a client makes up buys no more than the instance's share. The
   address is the last value of `X-Forwarded-For` (the one the nearest proxy appended), no longer
   the first (the client's own). A full in-memory limiter refuses new keys instead of resetting
   every count.

Rejected: refusing every body without a `Content-Length` (a proxy in front may stream it; the count
while reading is what bounds it), and a separate store for files (the quotas keep the database's
share small).

## Amendment (2026-12-25, #644)

Decision 7 gave files sent over MCP the dialog's limits, which a call could never carry: the MCP
server reads at most 4 MiB of one call, and base64 adds a third, so files over about 3.1 MB were
refused by the transport while the tool promised 20 MB. Agreed on 2026-12-25: the files of one report
over MCP are at most 5 and **3,000,000 bytes together, counted before base64** (one file alone may be
that large). More is refused with `feedback-attachments-over-mcp-limit`, whose message names the
limit. The dialog keeps its limits.

**The same day the owner raised it to 6,000,000 bytes together, and one MCP call to 8 MiB** (#644):

- The size holds for `/api/mcp` only, and the body is read only once the token is found valid.
- A call is held whole in memory, so one copy of the app holds at most 2 calls over 4 MiB at once
  (`src/server/mcp/requestBody.ts`). One more is answered `429` with `Retry-After`, unread where its
  length was announced. Calls up to 4 MiB, the size until now, are not limited in number.
- A call over 8 MiB is answered `413` with a message that names both limits.
