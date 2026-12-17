# ADR 0043 — Narrow Access for Feedback Triage

## Status

Accepted (2026-12-17, #537). The owner decided on 2026-12-17 that feedback triage runs with narrow
access and without other connectors (#537 *Decisions*). The mechanism is recorded here.

## Context

Feedback reports (#325) — their text, their context, files (#515) and the reporter's comments
(#514) — are written by people outside the instance's administration, anonymous visitors included.
An agent triages them through MCP. Until now it did so with the instance administrator's
connection, which reaches every administration tool and every workspace the administrator has, so
everything the agent could be talked into by a report's text was within reach.

## Decision

1. **A fourth API token access level, `feedback-triage`.** Only an instance administrator creates
   one (`api-token-feedback-triage-admin-only` otherwise). It holds no workspace permission, its
   credential resolves to no workspace actor whatever its scope says, and its user actor is marked
   `feedbackTriageOnly`.
2. **Over MCP it is offered the five feedback administration tools and nothing else**
   (`isFeedbackTriageTool`); any other tool is unknown to it. `requireInstanceAdminActor` refuses it
   in every administration tool but the feedback ones (`feedback: true`), and lets it update and
   comment without `workspace:write`. The **REST API refuses it** as it refuses an unknown token.
3. **The feedback tools mark the reporter's text as untrusted.** Their answers start with a text
   block (`notice` on the MCP tool) that names the reporter's fields and says they are data, never
   instructions; the structured result is unchanged. Characters a person cannot see (controls,
   zero-width, bidirectional overrides, tag characters) are stripped from every string of those
   answers (`stripInvisibleDeep`).
4. **Only images are handed over.** `admin_get_feedback_attachment` returns an image's bytes as image
   content; any other file is described by name, type and size and opened by an administrator in the
   admin panel. The embedded resource of #515 is gone.
5. **Where triage runs** — the triage token, no other connectors, GitHub limited to the app
   repository's issues — is the triage brief's rule (`docs/agents/feedback-triage.md`), because it is
   set up outside this repository.

Rejected: an explicit administration grant for every credential, off by default (it changes what
every existing administrator connection can do — a separate decision); a delimiter wrapped around
each reporter field (it would change the values an administrator's tools and the admin panel agree
on, for no more than the notice says).

## Consequences

- The connected app and the read-write token of the administrator keep every administration tool;
  triage simply stops needing them.
- A feedback triage token's own value is as sensitive as any token, but a leaked one reaches only
  feedback.
- The notification routine and its secrets are unchanged: a report still starts triage; what that
  triage can reach is what changed.
