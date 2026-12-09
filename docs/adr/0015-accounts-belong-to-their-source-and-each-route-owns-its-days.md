# 15. Accounts belong to their Source, and each Route owns its days

Date: 2026-10-15

Status: Accepted. Built in #84: accounts keyed on IBAN in `src/lib/sources/importer.ts`, spans
derived from `transactions.route` in `src/lib/sources/spans.ts`; the switch boundary is #86's. Removes the second of the two reasons ADR-0002 gave
for not using Wise's API; the first still holds. Settled in a grilling session; the
evidence is `docs/research/open-banking-research.md`.

## Context

An Aggregator (ADR-0016) means one bank can be read by more than one Route: bunq by
its own API and through the Aggregator, ING by its CSV and through the Aggregator.
The importer was written for one Route per bank, and two of its assumptions break.

**The adapter id stands in for the Source.** An account's identity is
`${adapterId}-${externalId}` (`importer.ts:407`) and its `institution` is the adapter
id (`importer.ts:445`). The glossary already calls this a blur; an Aggregator turns
it into wrong numbers. Read through an adapter called `enablebanking`, every bank
would have that as its institution, so a reconstructed month whose `coversSources`
names `bunq` would stop shadowing bunq's rows and they would count on top. And
bunq's accounts are keyed on bunq's own monetary-account id (`bunq.ts:94`), which no
Aggregator can supply, so moving bunq would make every bunq account a second row:
the duplicate ADR-0002 avoided by not using Wise's API at all.

**Transaction ids are a property of the Route, not of the payment.** ING's CSV
carries no id, so Khipu builds one from date, amount and running balance
(`ing.ts:185`). Amex's is a hash Khipu makes (`amex.ts:153`). Enable Banking's
`entry_reference` is "not globally unique", missing at some banks and sometimes
synthesised on the fly; its `transaction_id` "may change if the list of transactions
is retrieved again". The same payment arrives under a different id on each Route.

## Decision

**An account belongs to its Source, never to a Route.** Its institution is the bank
whichever Route delivered the row. It is keyed on its IBAN wherever the bank states
one; an account with none (a depot, a card known by its masked number) keeps its
Route's id and cannot change Route. bunq's existing accounts are re-keyed once, from
bunq's id to the IBAN, rehearsed on a copy of the database first.

**Each Route owns the days it delivered.** The Route that arrived first keeps its
days; a newcomer fills only the days outside them, and the import preview lists the
rest as already covered by the bank connection. When bunq moves, its API rows keep
everything up to the switch day and the Aggregator's begin the day after. An old ING
CSV imported after connecting ING through the Aggregator fills only the days before
the Aggregator's first row. The boundary is a whole day.

**No row from one Route is ever compared with a row from another**, and no key is
shared between them.

**Within one Route**, a row's id is the bank's own where the bank gives one
(`entry_reference` on a booked row). Otherwise it is a name-based hash, never a random
one, of date, amount, currency and description, plus the running balance where the
bank sends one, plus an occurrence number among rows that are otherwise identical on
the same day, as `amex.ts` already does. A random id would be new on every fetch and
duplicate everything on every sync. Pending rows are not imported: `RawTransaction`
has no way to say a row is pending, and a pending row's id is the least stable of all.

## Considered options

- **One key shared by every Route, hashed from date, amount and description.** No
  field beyond the amount is common to all Routes. Enable Banking guarantees only
  amount, currency, direction and status; Trade Republic's feed has no description at
  all; adapters build their own descriptions (`traderepublic.ts:240` labels a trade
  `"<type> <name>"`); one Route sends the booking date and another the value date. So
  the same payment hashes differently on each Route and is kept twice, leaving totals a
  little high with nothing on screen to say why. Where it does hash the same, two
  genuine identical payments (two coffees, same café, same day) collapse into one.
- **Matching on date, amount and counterparty.** The same two failures, by a rule
  that reads as more careful than it is.
- **Route-specific keys plus a "same account as" link.** Keeps the duplicate and adds
  a second place every total has to remember to look.
- **A switch-over date, with the old rows frozen.** This is what spans do for one
  account, without freezing anything.

## Consequences

**Two Routes may one day overlap where a test proves they share an exact key**: the
same bank id, or date plus amount plus running balance, which tells two identical
payments apart because they leave different balances. That is a deliberate extension
per pair of Routes. A fuzzy match is not.

**Joint Account gets its identity for free**: the same IBAN in two people's scopes is
the same real account.

**ADR-0002's second reason no longer holds.** It rejected Wise's balance endpoint
because "two adapters cannot share an account". Under this ADR they can. The decision
still stands, on its first reason: the statement endpoint is unreachable.

**`coversSources` keeps working** because the institution stays the bank.
