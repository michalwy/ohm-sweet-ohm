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

- In a workspace: **Send feedback**, the speech bubble at the bottom of the sidebar; on a
  build's printed lists, at the top of the page (it is not printed).
- On the **Workspaces** screen: the small **Send feedback** link at the bottom right.
- On **My feedback** and on each report's page, and at the top of every page of **Instance
  administration**.
- On the pages where you join or create a workspace or connect an app: the small link under the text.
- Not signed in: the small **Send feedback** link at the bottom of the **Sign in** and **Create
  account** pages, so you can report a problem with signing in too.

## Sending a report

Choose what it is — **Problem**, **Idea** or **Question** — write your message (up to 4000
characters) and press **Send**. For a problem, say what you did, what you expected, and what
happened. The confirmation says your report's **number**, and when you are signed in it has a link to the
report.

Every report has a number of five characters, such as `4W8PM`, also one sent before there were numbers.
Use it to say which report you mean. Not signed in, you see it only in that confirmation, which stays until
you close it. The number opens nothing: whoever knows it cannot read your report with it. Two reports can,
rarely, have the same number.

When a report is refused — a file is too large, there are too many, or you have sent too much
in a short time — the form says why, and your text and files stay in it.

## What is attached

So a report can be acted on without asking you again, OSO attaches **diagnostic context**
automatically: the page you were on (of the values in its address only filters and the selected
record are kept, any other is replaced by `[redacted]`), the app version, your browser, the window
size, your browser's language and time zone, the theme, your computer's clock, the page's last few script errors, and — when you
are signed in — your account and the workspace you are in. **Show what is attached** in the dialog
shows all of it as it is kept, with what the server adds: your account, the workspace and the app
version. The page's address is cleaned in your browser, before anything is sent.

## From an assistant (MCP)

An assistant connected to OSO through MCP — such as Claude — can send feedback for you with the
`send_feedback` tool: the kind and your message, as your account, from the workspace it works in.
It has no page or browser, so none of the diagnostic context above is attached; the report is
marked as sent through MCP instead. The assistant is told that a report is about the app, not about
your data, to leave out other people's names and addresses unless you want them in, and to tell you
what it sent. The answer it gets names the report, with its number, so it can open it again for you. The same limit of
5 reports in 10 minutes applies to your account. See [API and MCP](api-and-mcp.md#what-is-available).

## Attaching files

A screenshot often says more than a description: add up to **5 files** under **Files** in the
dialog, or **paste** a screenshot or a file anywhere in the form; at most **10 MB each** and **20 MB together**. Files can be attached only when you are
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

What you send **signed in** is listed under **My feedback** — the tray icon beside
**Send feedback** at the bottom of the workspace sidebar, and on the **Workspaces** screen. A report sent without signing in cannot be followed.

When a report is **Waiting on you**, **My feedback** in both places shows in amber how many of your
reports wait for your answer, whichever workspace you sent them from. In the sidebar the
number is on the icon. It goes when you have answered; a new question shows with the next page you load.

The list has the report (the start of your message, its number, and when you sent it), its kind, its status and
its last change, with the newest activity first; a click anywhere in a row opens the report. A report
an assistant sent for you says so, and **Reply** marks one where the last word is not yours. **Send
feedback** is on this page too. Times are in your own time zone. Where you sign in through an
external sign-in provider, you may use OhmSweetOhm at another address as well: the page lists the
reports you sent from this one. If that provider also sends email about your reports, the page says so:
one when somebody writes to you, and one when a report is done, for your reports from everywhere. The
link there leads to your account, where you can turn it off. OhmSweetOhm itself sends no email about
reports, so without that sentence none comes.

Each report shows its status, and its page says what the status means:

| Status | Means |
|---|---|
| New | Nobody has looked at it yet. |
| Accepted | It was read and is on our list. |
| In progress | Somebody is working on it. |
| Waiting on you | There is a question for you below. |
| Fix ready, awaiting release | It reaches you with the next update. |
| Done | It is settled. If something was changed, it is in the version you use. |
| Closed without change | The conversation says why. (Said only when somebody wrote to you there.) |

**Waiting on you** is the only one in amber: it is your move.

A report's page shows its number, what you sent, the names and sizes of your files (they cannot be downloaded
again), and the conversation between **You** and **Support**. Answers from Support may be written by
an AI assistant. A comment you write is read by the administrator like a new report, and answering a
question returns the report to where it was.

A report that is **Done** or **Closed without change** takes no more comments, but you can
**Reopen** it within 30 days, saying what is still wrong: it starts again as **New**. The page says
until when. After that, **Send new feedback about it** opens the form with a line that names the old
report by its number.

An assistant can do the same through MCP: `list_my_feedback`, `get_my_feedback`,
`comment_on_my_feedback` and `reopen_my_feedback`, on a read-only connection too. Their answers have the
report's `number`; the tools themselves take its `id`.

**How long a report is kept.** An open report stays until it is closed. Closed reports are kept too,
unless the people who run your installation have set a time after which they are deleted, with their
files and conversation; **My feedback** then says how many days after the closing. A report you reopen
starts that time again when it is next closed, and so does a closed one when you answer a question about it.
