# 16. Banks reached through an Aggregator are data behind a port, and each user brings the application

Date: 2026-10-15

Status: Accepted, not yet built. Settled in a grilling session; the evidence is
`docs/research/open-banking-research.md`, including § 9 on what changes when Khipu is sold as a
service.

## Context

The goal is reach: more banks through one integration, for more people than the
maintainer. An adapter today reads one Source ("adding an institution is one file plus a
registry line"), and every new bank has been a new adapter. Enable Banking, a licensed
account-information provider, lists 2,758 banks in 29 countries.

Four facts shaped the decision:

- **Enable Banking's free "restricted production"** is for "the personal use of
  private individuals". It reads only accounts linked in the Control Panel of the
  application's own user, and grants no right to give third parties access. A paid
  agreement needs a contract and a company check on a legal entity.
- **Aggregators disappear.** GoCardless Bank Account Data closed to new signups, and
  which vendor fits a paid service is open (research § 9).
- **A listed bank is not a bank that sends much.** Trade Republic's feed carries
  amount, currency and booking date only, and 39% of Enable Banking's list is marked
  beta.
- **The private key is a master credential.** Enable Banking's token "only identifies
  the application", and one token reaches every session that application holds.

## Decision

**The Aggregator is a port beside `SourceAdapter`**: list the banks for a country,
start a Consent, complete it, fetch, end it. Enable Banking is its first
implementation. The banks it reaches are data from its list, not modules in
`registry.ts`.

**Each user brings their own application**, set in Settings the way the OpenRouter key
is. Khipu generates the key pair, the user uploads the public half to the Aggregator
and links their accounts there, and the private key is stored like any Connection
credential. This is the arrangement the free terms allow for any number of Members,
because each is the Control Panel user of their own accounts. A leaked key exposes one
person's read access, not everyone's.

**What a bank sends is measured, not declared.** Every bank the Aggregator lists for
the reader's country is offered. After the first fetch, Khipu states plainly what is
missing, such as descriptions or the counterparty's IBAN. A thin feed is a gap in the
data, said in those words.

**Trade Republic is the one named exception** and is not offered through the
Aggregator. Its CSV carries what the feed cannot, and the two collide. A savings-plan
buy would arrive with no description, fall into Uncategorised and count as
discretionary spending (`monthly-spend.sql:93-101`). The CSV's cash account states no
IBAN, so under ADR-0015 it could never meet the Aggregator's, and the cash would be in
net worth twice. **Revisit when** Enable Banking's Germany page stops saying Trade
Republic sends amounts and dates only.

**Transfers between your own accounts** are recognised by the counterparty IBAN where
the feed carries one. Where it does not, that is stated on the bank and left to Rules.
Legs are never paired automatically: a €100 payment to a friend and an unrelated €100
refund into another account on the same day would pair, and a real expense would
vanish as an internal transfer.

**The vendor is named in exactly one place in the product**: the bank-connection card
in Settings, where a reader goes to fetch the key, as `OpenRouterCard` names
OpenRouter. Everywhere else the product says "connect your bank". The privacy policy
and the DPA name it.

**A Connection resting on a Consent can be `expired`**, a fourth state beside
`configured`, `connected` and `error`. The Consent ended on its date, or the reader
withdrew it at the bank, and only the reader can renew it. That is not a fault.
"Renew by" is derived from the stored end date. A month after an expired Consent stays
open on its own, because the closed-month rule already waits for every Source's last
sync.

**Full history is pulled inside the consent callback**, because most banks give it for
about an hour after consent and 90 days after that. These Connections have no backfill
button; more history means renewing the Consent.

**bunq moves to the Aggregator, and its API key goes, only after all four of these
hold:**

1. Connecting works end to end on the maintainer's installation: Consent, callback,
   history pull.
2. A read-only comparison writes nothing and checks the Aggregator against the bunq
   rows already stored. It runs daily for at least two weeks across a month-end, and
   per account and per day the row count and sum match, as do the balances bunq
   reports. `crypto:check` is the precedent. It is read-only because two Routes
   writing into the live database is the double count ADR-0015 exists to prevent.
3. Every transfer the bunq adapter flags as internal is still flagged, from the
   counterparty IBAN or by a Rule.
4. No rate-limit refusals for the length of the trial.

Then the switch day becomes the span boundary (ADR-0015), and the key is **revoked in
the bunq app**, not only deleted from Khipu. Deleted here alone, it is still a key that
can make payments.

## Considered options

- **One `SourceAdapter` with the id `enablebanking`.** It makes the vendor the
  institution of every bank it reads, which is what ADR-0015 refuses.
- **One generated adapter per bank.** That is 2,758 registry lines carrying nothing a
  list does not.
- **One application for the whole installation.** Members would "just connect their
  bank", but under the free terms only the installation owner's accounts are readable,
  so it needs the paid agreement. It is kept for later as the fallback described below.
- **finAPI's "own use" tier**, at EUR 200 a month for your own accounts only. It buys
  nothing the free tier lacks.
- **Never naming the vendor.** A per-user key makes it impossible: a reader cannot
  fetch a key without being told where.

## Consequences

**Linking an account happens outside Khipu.** A Member links each account in the
Aggregator's console, and a new bunq sub-account needs that step before a Consent will
return it.

**Selling Khipu as a service changes the arrangement.** It needs an application for
the whole installation under a paid agreement, used for any Member who has not set
their own. Any vendor for that has to meet what research § 9 found matters:

- bunq, ING and the Sparkassen covered outside beta
- an unlicensed customer allowed to work under the vendor's licence
- raw fields that include the counterparty IBAN
- a per-account or per-user price
- refresh on demand included

The words "connect your bank" get a lawyer's reading first. BaFin's guidance on the
German payment-services act (ZAG) leaves an app outside the account-information
licence only if, among other things, it does not itself promise the service.

**Changing vendor is changing Route.** ADR-0015's IBAN keys and spans mean the switch
creates no duplicate accounts.

**The README's privacy table gains a row** when this is built: account data flows
through the Aggregator, which is a third party in the data path.
