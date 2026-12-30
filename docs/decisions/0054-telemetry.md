# ADR 0054 — Telemetry Sent Only Where the Installation Says

**Status:** Accepted
**Date:** 2026-12-30

Built by #657 (errors of the server), #658 (errors of the browser) and #659 (counted use). The owner decided
on 2026-12-25 that the app may report errors and count use under a pseudonym, with a switch for each
workspace that is on at the start, and that **an installation that somebody runs
themselves never sends anything to the project's author**; on 2026-12-30, to build it with sending off. The
rest is this ADR's own reading, and the owner can change it.

## Context

Whoever runs OhmSweetOhm learned of an unexpected error only by reading the log. An error tracker shows it at
once and counts it, but it is a new way out of the app: until now only DigiKey, TME, the exchange rate
provider and a configured sign-in provider were asked anything. Errors are also where typed text hides. A
validation error quotes its input, a parser the text it could not read, a database error the row (#646).

## Decision

1. **Off unless the installation says otherwise.** `OSO_TELEMETRY` is `off` (the default), `errors`, or `all`,
   which adds counted use and needs `OSO_TELEMETRY_KEY`;
   `OSO_TELEMETRY_URL` and `OSO_TELEMETRY_TOKEN` say where to, `OSO_TELEMETRY_UNIT` names the installation.
   - **There is no default address.** With a mode and no address nothing is sent. The installer does not ask.
   - No address or token of a provider stands in this repository, in the published image, in an example or in
     the documentation. A test reads every file for them.
   - While it is off, the app shows nothing about it.
2. **A report holds a closed list of things**: the error's type and code, the places in OhmSweetOhm's own
   code, the route as a pattern, the installation's name, the version, and which part it was (`app`,
   `worker`, or `browser`). It has no profile, no place and no sender's address, and its sender is the installation.
3. **Type and code are held to a form**: letters, digits, `_` and `-`, at most 60 characters, otherwise
   `other`. Anybody can set an error's name.
4. **The message goes only when the whole of it is on a list** (`knownMessages.ts`) of fixed sentences. It is
   not cleaned: a list that is too short loses a sentence, a cleaning that is too weak loses somebody's data.
5. **The places are read from the stack after the message has been taken off it.** A message can have lines
   that look like calls. Where the stack does not begin with the message as it is now, no place is reported.
   Only files of our own code count, and a function's name only when it has the form of one.
   - A production build puts our code and the libraries' into the same files, so a built place says neither
     where nor whose. The reporter reads the source map that the build leaves beside the file, on the
     server and only when it reports, and sends the place in the source. Browsers get no source maps.
6. **What is reported is what the log calls unexpected**: whatever a page, a route or an action threw and
   nothing caught (Next.js's `onRequestError`), and `reportError` beside each `console.error` of an error
   object. A domain code is an answer, not an error. A background job reports what its handler threw, which
   so far only the queue kept.
7. **It never delays or breaks the work.** `reportError` returns at once and never throws. A report has five
   seconds; at most ten are on their way and sixty go in a minute from one process; what is above that or
   cannot be sent is lost, and the log says so once. Redirects are not followed.
8. **A wrong setting leaves reporting off and the app running**, and the log says so once, naming the setting.
   Unlike a wrong identity source, it puts nobody's data at risk.
9. **The format is the one PostHog takes** (`POST <address>/batch/`, an error as `$exception`), written out
   here in a few lines. Anything that takes that format can stand at the address.
10. **A browser sends its errors to the installation's own address only** (#658), and only the pages that
    signed-in people see do so: sign-in, sign-up, invitations and the consent screen report nothing (the
    owner, 2026-12-25). While reporting is off those pages do not even get the listener, and the address
    answers 404 without looking at what came.
    - No cookie, nothing kept in the browser, no script of anybody else.
    - The page already sends only the form of § 2 to 5. **The server believes none of it**: it asks for a
      session, takes 16 KB and ten errors in ten minutes from one person, reads known fields only, and holds
      each to the form again. A route that is not a page of the app is `other`.
    - Who sent it decides only whether it is taken. The report does not say, and names the part `browser`.
    - An error with no place in the app's own scripts is not reported (a browser extension's), nor one of a
      page from before an update: its scripts are not this version's, and the update is the likely reason.
    - The places are those of the built scripts, because browsers get no source maps. React's numbered
      errors keep their number as the code (`react-418`).

11. **Use is counted by the server, after the work is kept** (#659). `countUse` stands behind the `await` of the
    transaction, so what is refused or rolled back counts nothing, and a repeated request counts nothing
    again. The browser counts nothing. It has limits of its own (fifty on their way, a thousand in a minute),
    so that neither use nor errors can crowd out the other.
12. **An event belongs to a workspace, never to a person.** The workspace stands there as a pseudonym: a hash
    made with the installation's secret key, so that nobody without the key can tell whose it is or try ids.
    The event's own number is made the same way from the work it counts, so that it is taken once. An event of
    no workspace (feedback from the sign-in page) stands under the installation's name.
    - It is never called anonymous. A workspace is often one person.
13. **An event says that something was done and how, never what it was about.** Its properties are words of
    closed lists; today that is one, whose data a part was made from, and `surface`: `app`, `mcp` or `api`, by
    the address that was called. When an event needs a count or a duration, up to ten goes as it is and more
    in ranges, unless a view needs the sum; that event's entry then says why. What § 2 to 4 keep out stays out.
14. **The list of events (`usageEvents.ts`) is a proposal** until the owner has said yes to it, and nothing is
    sent before that. It holds one event for each thing a workshop does from beginning to end, and none for
    dictionaries, drafts, corrections or settings.
15. **What was left out is caught.** Every operation that changes something, and every server action that has no
    tool, says in `usageCoverage.ts` which events it counts or why none; a test fails without it.
16. **The switch is the workspace's** (`Workspace.isUsageCounted`), for its administrators, on *Settings →
    General*, and only where the installation counts. It is read before every event, so new ones stop at once;
    what was sent before stays where it is. It covers neither errors nor the events of no workspace, and the
    page says so.
    - No MCP tool changes it: a tool's description is the same on every installation, and where nothing is
      counted nobody is shown a switch (the owner, 2026-12-30).

## Consequences

- Another key makes other pseudonyms: a workspace counts as a new one from then on.
- An error of a library alone is reported without a place, with its type and code.
- A new sentence that is worth reading in reports is added to the list by hand.
- What the process keeps about it (what the log has said, how many went this minute) is its own: a guard of one
  process, not something copies must agree on (ADR 0046).

## Rejected

- **Counting in the browser**: it would count what was clicked and not what was done, and needs what the
  browser must not get.
- **A pseudonym for a person**: which of several people did it is what nobody needs to know.
- **A plain hash of the workspace's id**: whoever holds a list of ids finds each again.
- **The provider's own library**: it collects by default what must never leave (messages, lines of source,
  addresses, the machine), so each version would have to be checked for what is new.
- **A default address, switched off**: one wrong setting away from sending to the author.
- **Hashes of what is left out**: a short name is found again by trying.
- **Stopping the app at a wrong setting**: an error tracker is no reason for a workshop to be closed.
