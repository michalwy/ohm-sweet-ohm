---
title: Sending feedback
---

# Sending feedback

**Send feedback** tells the people who run your OhmSweetOhm installation about a problem, an idea or
a question, from wherever you are in the app.

## Only where it is turned on

In-app feedback is a setting of the installation, and it is **off by default**
(`OSO_FEEDBACK_ENABLED`, see the [Deployment guide](deployment.md#in-app-feedback)). A report sent in
the app is stored in that installation's own database, so it helps only where the person who runs it
reads and answers the reports.

While it is off, there is no **Send feedback** and no **My feedback** anywhere in the app, and no
feedback tool over MCP. In their place a plain **Report an issue on GitHub** link opens the project's
[new-issue page](https://github.com/michalwy/ohm-sweet-ohm/issues/new); nothing is filled in and
nothing is sent from the app. Reports sent while it was on are kept, and are there again when it is
turned back on.

The rest of this page describes an installation where it is on.

## Where to find it

- In a workspace: **Send feedback** in the sidebar, under your email and the theme switch.
- On the **Workspaces** screen: the small **Send feedback** link at the bottom right.
- Not signed in: the small **Send feedback** link at the bottom of the **Sign in** and **Create
  account** pages, so you can report a problem with signing in too.

## Sending a report

Choose what it is — **A problem**, **An idea** or **A question** — write your message (up to 4000
characters) and press **Send**. For a problem, say what you did, what you expected and what
happened instead.

## What is attached

So a report can be acted on without asking you again, OSO attaches **diagnostic context**
automatically: the page you were on (of the values in its address only filters and the selected
record are kept, any other is replaced by `[redacted]`), the app version, your browser, the window
size, your browser's language and time zone, the theme, your computer's clock, the page's last few script errors, and — when you
are signed in — your account and the workspace you are in. **Show what is attached** in the dialog
shows the context exactly as it will be sent, apart from your account and the app version, which
the server adds.

## From an assistant (MCP)

An assistant connected to OSO through MCP — such as Claude — can send feedback for you with the
`send_feedback` tool: the kind and your message, as your account, from the workspace it works in.
It has no page or browser, so none of the diagnostic context above is attached; the report is
marked as sent through MCP instead. The same limit of 5 reports in 10 minutes applies to your
account. See [API and MCP](api-and-mcp.md#what-is-available).

## Attaching files

A screenshot often says more than a description: add up to **5 files** under **Files** in the
dialog, at most **10 MB each** and **20 MB together**. Files can be attached only when you are
**signed in**; a report sent from the sign-in or sign-up page is text only. Only the instance's
administrator can open them. A picture (PNG, JPEG, WebP or GIF) is shown to them as a picture; any
other file is only downloaded.

Through MCP, `send_feedback` takes files as base64 (`attachments`): up to 5, at most **6,000,000
bytes** together, counted before base64. When they are over that, the report is not sent and the
answer says so; larger files go through the dialog.

So files cannot fill the instance's storage, each account can attach at most **60 MB in a day**, and
the instance takes no more files while **200 MB** of them wait on reports the administrator has not
looked at yet. Past either limit, OSO asks you to send your message without files or to try again
later.

## What happens next

Reports go to the instance's administrator, who reads them in
[Instance administration](admin.md#feedback). To keep the form from being misused, each account (or,
when not signed in, each network address) can send at most 5 reports in 10 minutes, and the whole
instance takes at most 20 reports an hour from people who are not signed in.

## Following your feedback

What you send **signed in** is listed under **My feedback** — in the workspace sidebar under
**Send feedback**, on the **Workspaces** screen, and in the confirmation after sending. A report sent
without signing in cannot be followed.

Each report shows its status:

| Status | Means |
|---|---|
| New | not looked at yet |
| Accepted | it was read and is on the list of things to do |
| In progress | someone works on it |
| Waiting on you | you were asked something: answer in the report |
| Fix ready, awaiting release | it is fixed, and the fix reaches this instance with its next update |
| Done | the fix runs on this instance now |
| Closed without change | nothing will change, for example because it is not a problem |

Open a report to read the conversation and write a comment; **New reply** in the list marks a report
with an answer you have not seen. A comment you write is read by the administrator like a new
report, and answering a question returns the report to where it was.

A report that is **Done** or **Closed without change** takes no more comments, but you can
**Reopen** it within 30 days, saying what is still wrong: it starts again as **New**. After that,
send new feedback that mentions the old one.

An assistant can do the same through MCP: `list_my_feedback`, `get_my_feedback`,
`comment_on_my_feedback` and `reopen_my_feedback`, on a read-only connection too.
