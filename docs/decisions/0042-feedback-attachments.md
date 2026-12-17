# ADR 0042 — Files Attached to Feedback

## Status

Accepted (2026-12-17, #515). The owner asked on 2026-12-17 for the feedback attachments of his other
app (Darkroom), with its limits (5 files, 10 MB each, 20 MB together) and its rule that a file is an
image only when its content is one, and left where the bytes are kept to this change (#515
*Decisions*). The mechanism is recorded here.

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
   `Cache-Control: private`, so nothing a reporter sent can run as a page of OSO.
6. **Only instance administrators read files**: in the admin panel, at
   `/admin/feedback/<report>/attachments/<file>`, which answers anyone else "not found", and with
   `admin_get_feedback_attachment`, which answers an image as image content and any other file as an
   embedded resource (`blob`). A reporter does not get their files back: they sent them.
7. **Over MCP**, `send_feedback` takes `attachments` as base64 with a name each; the same limits
   apply to the decoded bytes.

## Consequences

- The database grows by what reporters attach (at most 20 MB a report, 5 reports per reporter per
  10 minutes). Deleting a report deletes its files.
- The triage persona looks at files but never copies them, or personal data in them, to GitHub
  (`docs/agents/feedback-triage.md`).
