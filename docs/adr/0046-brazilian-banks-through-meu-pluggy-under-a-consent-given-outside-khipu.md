# 46. Brazilian banks come through Meu Pluggy, under a Consent given outside Khipu

Date: 2026-12-29

Status: Proposed. Settled in a grilling session; nothing is built. It becomes Accepted
when a sign-up at Meu Pluggy succeeds and the questions under § What the sign-up has to
answer are measured. A refusal ends it. Evidence:
`docs/research/brazil-open-finance-b3-research.md`,
`docs/research/brazil-aggregator-alternatives-research.md`, and Pluggy's docs re-read on
2026-12-29. Extends ADR-0016 and ADR-0015.

## Context

Enable Banking does not reach Brazil. Pluggy's personal-use service, Meu Pluggy, is the
one free, regulated route found that a private individual can use and that carries
investments. It fits ADR-0016's "each user brings the application", but not the rest of
the port's assumptions:

- the reader connects each bank on Pluggy's site, not through a redirect Khipu starts;
- Pluggy reads the bank every 24 hours on its own schedule;
- a Brazilian account has no IBAN;
- "reconnecting an account creates a new item, whose transactions receive new `id`s".

Pluggy's terms also require residence in "a country where the Service is available" and
name none, so whether someone living outside Brazil is accepted is unknown.

## Decision

**Meu Pluggy is the second implementation of the Aggregator port**, for every Member,
each with their own Application. A paid hosted version is out of scope: the free tier is
for personal, non-commercial use.

**A Consent may be given outside Khipu and attached.** The reader pastes the Client ID
and Client Secret once, then one item id per bank, and sees the accounts found before
anything is imported. The port gains this as a second way for a Consent to begin. It does
not pretend to be a redirect.

**A reader may hold one Application per Aggregator**, not one in all. Otherwise a reader
with banks in Germany and Brazil has to choose.

**No list of banks, and no refusal by connection method.** Whatever Meu Pluggy connects
is offered. Khipu asks the reader to choose Open Finance there rather than a bank
password, and states the method only where Pluggy reveals it. Refusing on
`isOpenFinance: false` was rejected: Pluggy's sample item for its Meu Pluggy connector
carries `false`, apparently describing the connector and not the bank, so the refusal
could block every bank.

**An account is its bank code, branch and account number with check digit.** That is the
key a Statement must also reach, so Nubank's OFX history and the Aggregator meet on one
account and ADR-0015's spans divide the days. Where the match is not certain, the reader
is asked before the import; a wrong guess counts the account twice in net worth.

**A row's id is the bank's own (`providerId`), else ADR-0015's hash. Never Pluggy's
`id`**, which changes on reconnecting and would import the overlap again. Only `POSTED`
rows are imported.

**A card's sign is the reverse of Khipu's.** Pluggy sends a card purchase as positive.
Cards are included from the start, because without them a bill payment reads as one large
unexplained expense; that payment is an internal transfer. Pluggy omits an open bill
until it closes or falls overdue, and the card says so.

**A transfer is internal only when the counterparty's account is one Khipu holds.** The
counterparty's CPF being the reader's own is not enough: money sent to an account Khipu
cannot see would leave the record with nothing to say where it went.

**A broker is two accounts, cash and investments.** Spans are per account and whole days,
so on one account a file of trades would claim a day and keep that day's deposits out
(ADR-0047).

**Positions are what the institution reports.**

- Pluggy's `value` is a current unit price, and maps to a price. It is never Khipu's
  `value`, which is cost. Cost is `amountOriginal`, else unknown (ADR-0019).
- Listed shares, FIIs, ETFs and BDRs are priced by the market feed. CDBs, LCIs, LCAs,
  Tesouro and funds use the institution's figure, dated and marked as reported. Khipu
  does not compute CDI or IPCA accrual.
- A position with no currency is refused, not assumed to be BRL.
- Where the known trades do not add up to the reported shares, the value is shown and the
  return withheld, naming the missing history and the B3 file that fills it. Pluggy
  carries about twelve months of trades.

**Ending and renewing.** "Renew by" appears only where Pluggy gives a date; otherwise the
screen says none was given. The reader renews at Meu Pluggy and pastes the new item id if
it changed. Disconnecting removes Khipu's credential and Consent and keeps every row. It
deletes nothing at Pluggy, because the same connection may feed other apps, and tells the
reader to revoke it there or at the bank.

**The vendor is named in one place**, a second bank application card in Settings, as
ADR-0016 requires. Where Pluggy names only its own connector, the reader names the bank.

## Considered options

- **Cumbuca's Open Finance Data MCP.** Free, regulated and not through Pluggy, but one
  account at a time, no investments, and built for AI assistants. It is the fallback if
  Meu Pluggy refuses.
- **Belvo, Polp, Pluggy's paid plans.** Companies only.
- **Lunch Flow and other resellers.** They run on Pluggy and inherit its terms.
- **Waiting for a consent flow inside Khipu.** Not documented for personal use, and
  pasting is.

## What the sign-up has to answer

1. Is the reader accepted?
2. Do investments arrive?
3. Across a reconnection, do `providerId` and the account's bank code, branch and number
   stay the same?
4. Does the item name the underlying bank and how it is read?
5. Does personal access expire, and may a personal key trigger a refresh?
6. How many connections does personal access allow? The pricing FAQ says five; the
   current guide does not say.

Separately, ask Pluggy in writing whether "no commercial use" admits a self-hosted
open-source app whose Members each bring their own access.

## Consequences

**The order of work** is the sign-up, then bank accounts and cards, then positions with
Brazilian listings, then the B3 file (ADR-0047). If Pluggy refuses, the B3 file and
Brazilian listings go first.

**Brazilian listings rest on one search.** The ISIN lookup maps no Brazilian exchange, so
a B3 share resolves only because Yahoo's own search returns it. That held for the six
ISINs tried on 2026-12-29. If the search fails, the share stays unpriced or takes a
foreign listing, so the exchange is mapped before positions depend on it.

**Storage changes.** The Application is one row under a constant key, a Consent's end date
is required, and the registry builds only Enable Banking. All three assume one vendor.

**Pluggy keeps a copy of the data.** The README's privacy table gains a row when this is
built.
