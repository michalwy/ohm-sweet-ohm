# ADR 0051 — An Open Page Outlives a Release

## Status

Accepted (2026-12-25, #676; point 7: #688, #700; point 8: #702). The owner decided that a page which stops working after an update is not fit
for production. The mechanism is recorded here. Amends ADR 0046 (point 5).

## Context

A page opened before an update, and used after it, failed at every read and save, and said "Database is
not available". Three things came together:

- Next.js salts the ids of server actions with a key it makes anew for each build, so after an update the
  server knew none of the ids an open page holds;
- the screens had one text for every failure they did not know, and it blamed the database;
- moving to another page was fine: Next.js sees that the build changed and loads the page in full. A
  person who stays on a list, or has a form open, does not move.

Releases are frequent, so this met everybody who keeps a tab open.

## Decision

1. **An action keeps its id from release to release.** `next.config.mjs` gives Next.js a fixed key. It is
   **not a secret**, on purpose. Its other use is to encrypt what an inline server action closes over, and
   the app has none: `tests/unit/mcpCoverage.test.ts` refuses them. Next.js writes the key into the build
   output, so a key given to the build of a public image could be read there anyway. Knowing an id allows
   nothing: every action checks the session and the permission.
2. **An action's input changes only in a way an open page can follow**, as the database schema does (expand
   first). A new field is optional, and what it stands for stays as it is when it is missing. Any other
   change gives the action a new name; the old call is then unknown, and is refused before anything runs.
   `tests/unit/serverActionInputs.test.ts` compares every action's input, read from its types, with a
   record in the repository and fails on a change of the other kind.
3. **A page renews itself when that costs nothing.** `GET /api/version` says which build answers. A person who
   was away for five minutes or more and comes back to a page of another build gets a fresh one, unless
   they typed something, have a dialog open, have a save on its way, or have started to work. It happens on
   return and not in the background, where it would make a workspace nobody looks at the last one visited.
4. **A page that cannot go on says so** and never reloads over typed text. A read of an unknown action
   renews the page under the rules of point 3 without the absence; a save always shows a notice, because
   the person has to see that it was not done.
5. **A read waits out a gap** of about half a minute without an answer. **A save is never repeated by
   itself**: it may have been run, and one button can stand for several calls.
6. **A failure names no cause the app does not know.** The shared text is `requestFailedText`; a save that
   fails on a screen without a text of its own shows a notice instead of nothing.

7. **What is shown only once is never made for a page of another build** (#688). After an action that marks pages
   as changed or writes a cookie, Next.js brings the page up to date, and a page of another
   build then loads in full: a new API token or an invitation's link would exist and nobody would have seen it.
   These actions take the page's build and refuse another one before they do anything; the page shows the notice
   of point 4. A page that shows such a value does not renew itself (point 3). **Another save on the same page**
   that marks pages as changed or refreshes would take the value away too, or text typed in another form: it
   first looks whether there is any, asks which build answers only then, and is not done on another one (#700).
8. **An action writes no cookie** (#702). Next.js takes a cookie in an action's answer for a change of the page, wherever it
   was set: it draws the page anew, and one of another build it loads in full, over an open dialog. Two things did that:
   - `src/proxy.ts` remembered the last workspace with every request, so **every read and save in a workspace** counted as
     a change. It does so on page visits only now;
   - with a password sign-in, whatever came first in a day renewed the session. Reads and saves use `readSession`, which
     leaves it as it is, and the page has it renewed by a plain call to the sign-in library's address, when it is opened
     and when the person comes back, at most once an hour. A session's length is as before. In external mode a session is
     never renewed.

   The redraw after a *save* was useful, if by accident: it brought up to date what the server had drawn. It is asked for
   now, after every `useMutation`; an old page that holds something typed stays as it is instead and says that it is old.

The rules are in `src/app/page-renewal.ts`, the browser's side in `page-renewal-provider.tsx`.

## Consequences

- The first release with this still refuses the pages opened before it: they hold random ids and the old
  code. It works from the release after.
- A change to an action's input costs an optional field or a new name. Between v0.25 and v0.30, inputs
  changed in twelve actions.
- What an action *returns* is not checked. A field an open page reads should stay for a release; a page that
  breaks on a missing one renews itself (`src/app/error.tsx`).
- A Next.js release that makes ids in another way refuses the open pages once. `replicas.test.ts` pins one
  id and shows it.
- While two versions run side by side, a page of the new one can ask the old one for a script it does not
  have. Next.js does not route by version; whoever rolls out decides that (ADR 0046, point 8).

## Rejected

- **Next.js's `deploymentId`**: it makes a page of another version load in full when the person moves to
  another page, which the build's id already does here. It does not make an old page's action known.
- **A secret key for the build**: it would protect nothing (point 1).
- **Not refreshing after an action whose answer is shown once** (point 7): the list beside the value would go stale.
- **Reloading at once when an update is seen**: it loses what is typed.
- **Keeping drafts of forms over a reload**: every dialog would need it; an old page that can still save
  does not.
- **Refusing every call of an old page and asking for a reload**: safe, and the irritation this set out to
  end.
