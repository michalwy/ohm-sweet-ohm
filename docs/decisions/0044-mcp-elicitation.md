# ADR 0044 — Asking the User During an MCP Tool Call

## Status

Accepted (2026-12-18, #357). The owner decided on 2026-12-16 which situations ask (#357
*Decisions*): a missing exchange rate, a received part line without a location, and confirmation
before a destructive or irreversible operation, with today's behaviour for a client that cannot be
asked. The mechanism is recorded here.

## Context

MCP lets a server ask the user for input in the middle of a request (elicitation). Revision
2026-07-28, which `/api/mcp` serves beside the 2025-era revisions (ADR 0032), does it in-band: the
server answers a call with an `input_required` result that carries the questions, and the client
asks the user and calls the tool again with the answers (`inputResponses`), echoing an opaque
`requestState`. The 2025-era revisions instead send a separate request from the server to the client
and wait for its answer on the same connection.

`/api/mcp` is stateless: every HTTP request is served by a fresh server bound to its bearer token,
with no session and no stream that outlives it (ADR 0030, ADR 0032).

## Decision

1. **Only a client that can be asked is asked**: a 2026-07-28 request whose envelope declares the
   `elicitation` capability in form mode. A 2025-era client is never asked, even when it declares
   elicitation: the stateless server cannot send it a request and wait for the answer, which would
   arrive at another server. Any client that is not asked gets exactly today's result.
2. **The situations, and only those** (`src/server/mcp/elicitation.ts`):
   - a call that fails with `exchange-rate-unavailable` asks for that pair and day's rate and runs
     again with it. The rate is used for that call only (`withSuppliedExchangeRates`, which
     `resolveExchangeRate` consults first, as a MANUAL rate) and saved nowhere but where the call
     itself records the rate it used. A call that still fails for a rate the user gave fails;
   - `receive_purchase_order_items` with a part line whose `locationId` is null asks, before
     anything runs, for a location per such line among the workspace's locations that can take
     stock, preselecting the part's default location, else the workspace's;
   - a tool in `CONFIRMED_TOOLS` — one that deletes something or ends it for good — asks for a
     confirmation before it runs. Declined, cancelled or left unticked, it answers
     `declined-by-user` and runs nothing. `delete_parts` asks once for a whole call (point 6).
3. **A call that would be refused anyway asks nothing**: the caller must hold the operation's
   permission and the input must be valid before a question is asked.
4. **Declining never leaves a partial change**: a declined confirmation runs nothing; a declined
   location or rate leaves the call as it came, which fails as today, inside its transaction.
5. **Answers of earlier rounds travel in `requestState`**, signed with HMAC-SHA256 by the SDK's
   `createRequestStateCodec`, under a key the process makes when it starts, bound to the method and
   the caller's user, valid for ten minutes, and ignored when minted for another tool. The answers
   it carries are values the client could send as answers anyway; the signature keeps them to the
   user and the call they were given in. No secret or setting is added: after a restart, a call in
   the middle of its questions is refused (`Invalid or expired requestState`) and is made again.
   *Amended by [ADR 0046](0046-several-copies-and-updates-without-a-stop.md) (#550):* the key is
   now derived from `BETTER_AUTH_SECRET` (HKDF), still with no new setting, so that every copy of
   the app accepts what another signed and a restart no longer drops a call in progress.
6. **A confirmation that lists records is tied to them** (*added 2026-12-25, #687*). `delete_parts`
   deletes up to 50 parts after one question (`confirmPartDeletion`):
   - the question lists **every** part of the call, never "and 12 more", each on one line with its
     manufacturer, catalog number and stock; parts already known to be refused stand apart, with the
     reason, and a part that BOM lines are pinned to says how many lose the pin. When none can be
     deleted, nothing is asked and the call answers why;
   - `requestState` carries the workspace and the parts as the question showed them. The answer counts
     only for a call with the same workspace and the same parts, and never deletes a part the
     question showed as one that stays: otherwise the question is asked again. This matters because
     the client sends the arguments anew with each round, and the server keeps none of them;
   - the question informs, the deletion decides: every part is checked again when it is deleted, so
     one that gained stock or a reference meanwhile is refused and the others go.

   A later tool that asks once about several records follows the same three rules. The confirmation of
   a tool that names one record is not tied to its arguments.

Rejected: asking 2025-era clients through MCP sessions (it gives up the stateless server of ADR
0030 and ADR 0032); an exchange-rate argument on every tool that converts prices (it changes many
schemas and the tool list, for what the in-band question does without either); a signing key from
the environment (a new secret for state that lives for minutes in one process).

## Consequences

- Whether the user is asked depends on the client: it needs revision 2026-07-28 and elicitation.
  Claude Code supports elicitation; claude.ai did not as of 2026-12; its clients get today's
  behaviour until they do.
- A new situation that asks is a product decision, made with the owner and recorded in its issue,
  then added to `elicitation.ts` with its tests (`tests/integration/mcp-elicitation.test.ts`).
- A tool that deletes something or ends it for good is added to `CONFIRMED_TOOLS` when it is added;
  the integration test calls every tool on the list.
