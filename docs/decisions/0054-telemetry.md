# ADR 0054 — Telemetry Sent Only Where the Installation Says

**Status:** Accepted
**Date:** 2026-12-30

Built by #657 (errors of the server) and #658 (errors of the browser); #659 (counted use) builds on it. The
owner decided on 2026-12-25 that the app may report errors, and that **an installation that somebody runs
themselves never sends anything to the project's author**; on 2026-12-30, to build it with sending off. The
rest is this ADR's own reading, and the owner can change it.

## Context

Whoever runs OhmSweetOhm learned of an unexpected error only by reading the log. An error tracker shows it at
once and counts it, but it is a new way out of the app: until now only DigiKey, TME, the exchange rate
provider and a configured sign-in provider were asked anything. Errors are also where typed text hides. A
validation error quotes its input, a parser the text it could not read, a database error the row (#646).

## Decision

1. **Off unless the installation says otherwise.** `OSO_TELEMETRY` is `off` (the default) or `errors`;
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

## Consequences

- An error of a library alone is reported without a place, with its type and code.
- A new sentence that is worth reading in reports is added to the list by hand.
- What the process keeps about it (what the log has said, how many went this minute) is its own: a guard of one
  process, not something copies must agree on (ADR 0046).

## Rejected

- **The provider's own library**: it collects by default what must never leave (messages, lines of source,
  addresses, the machine), so each version would have to be checked for what is new.
- **A default address, switched off**: one wrong setting away from sending to the author.
- **Hashes of what is left out**: a short name is found again by trying.
- **Stopping the app at a wrong setting**: an error tracker is no reason for a workshop to be closed.
