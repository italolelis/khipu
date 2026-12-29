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

**bunq moves to the Aggregator, and its API key goes, only after all five of these
hold:**

1. Connecting works end to end on the maintainer's installation: Consent, callback,
   history pull.
2. A comparison imports nothing and checks the Aggregator against the bunq rows the
   API Route stores. It runs when the reader syncs bunq, not on a timer (amended
   2026-12-09: ADR-0017 removed every automatic sync, and a daily fetch would bring back
   the background limit and the question of unattended use it settled). While bunq has
   both Connections, the Aggregator's is COMPARING: a sync imports through the API
   Route, fetches and maps through the Aggregator with the reader present, and stores a
   comparison record per account and per day (row count, sum, both reported balances).
   That record is the only write. It passes after at least ten comparisons on distinct
   days over at least fourteen, spanning a month-end, every one matching. `crypto:check`
   is the precedent. Nothing is imported because two Routes writing into the live
   database is the double count ADR-0015 exists to prevent.
3. Every transfer the bunq adapter flags as internal is still flagged, from the
   counterparty IBAN or by a Rule.
4. No rate-limit refusals for the length of the trial.
5. The running cost per connected bank on this installation is stated and the
   maintainer has accepted it. Under the free restricted tier it is nothing, so today
   this holds trivially; it exists for a vendor change or a paid tier, either of which
   must name its price before a working Route is retired for it.

The switch is the reader's explicit act on the bunq Connection, offered only when the
comparison records meet condition 2, with conditions 1, 3 and 4 shown beside it and
condition 5 confirmed by the reader. It needs ADR-0015 built first, since bunq's
accounts are re-keyed to their IBANs. The switch day becomes the span boundary
(ADR-0015), and the API Route becomes RETIRED: its rows stay, it never fetches again.
Retired is a state of the Route, not a fifth Connection state. The key is then **revoked
in the bunq app**, not only deleted from Khipu, and that step stays on screen until the
reader marks it done. Deleted here alone, it is still a key that can make payments.

**A Consent is its own record beside the Connection** (added 2026-12-09). Only the
private key is secret, and it stays in the Connection's encrypted credential. The
session, its end date and the accounts it covers are produced by the system, "renew
by" must be readable without decrypting anything, and a session id is useless without
the key. Renewing a Consent replaces the record rather than editing it, because the
Aggregator issues a new session each time.

**Only booked rows are imported** (added 2026-12-09). A pending row changes or
disappears, and `RawTransaction` has no way to say pending. A row's id follows ADR-0015:
the bank's `entry_reference`, which the Aggregator keeps immutable within an account,
and where it is absent the name-based hash of date, amount, currency and description,
plus `balance_after_transaction` where sent, plus the occurrence number among otherwise
identical rows that day. Fetch windows are whole days, so that number does not shift
with the window. (A first draft of this amendment refused such rows instead, on the
mistaken ground that the counter moves with the window; it does not.)

**How Enable Banking's rows become Khipu's** (added 2026-12-09, from its OpenAPI spec;
only the amount, the credit/debit indicator and the status are required there).

- The SIGN COMES FROM `credit_debit_indicator`. The amount is read as a magnitude;
  a minus already on it is accepted when it agrees, and a minus on a credit is refused
  as a sign conflict. The schema permits signed amounts and the vendor's samples are
  unsigned, and applying our own sign to an already-signed figure is the trap that
  shipped twice in the broker adapters.
- The DATE IS `transaction_date`, else `booking_date`, never `value_date`, which is the
  interest date and runs weeks off on a card. A row with neither is refused.
  `transaction_date` first because bunq's own adapter dates rows by `created`, so months
  stay where they were when bunq changes Route.
- The REPORTED BALANCE IS CLBD, else ITBD. Available balances carry credit lines and
  the expected one carries pending rows Khipu does not import; neither is net worth.
  Anything else, or currency `XXX`, is a balance withheld, naming the types the bank
  did send.
- AN ACCOUNT IS ITS IBAN, else the Aggregator's `identification_hash`, which survives
  re-consent. The session's account `uid` changes with every Consent and is never a key.
- A sync is the reader's act (ADR-0017), so it is a fetch with the reader present and
  forwards the reader's PSU headers, all a bank requires or none, since a partial set is
  refused. Calling a scheduled fetch user-present would be the dishonest version.

**The port, and what a bank is called** (added 2026-12-09). The port is
`src/lib/aggregators/types.ts`, beside `sources/`, `prices/` and `tax/`: list the banks
for a country, start a Consent (a URL to send the reader to), complete it from the
callback's code, fetch, end it. Fetch returns the same `FetchResult`, `RawAccount` and
`RawTransaction` a `SourceAdapter` does, so `importer.ts` stays the one place that
persists, categorises and keeps import idempotent. A bank read this way is its Source: a
short explicit map names the Aggregator entries that are a Source Khipu already has
(bunq first), and any other bank is keyed on the Aggregator's own entry, its country and
name. Matching on a BIC prefix was rejected, since bunq has a different BIC in every
country and a guess is how two Sources become one.

**Two kinds of Connection** (added 2026-12-09). The application is one Connection per
user, holding the application id and the private key, and is not a Source, as the
OpenRouter key is not. Each connected bank is a Connection for that bank's Source,
carrying its Consent. Because bunq holds an API Connection and an Aggregator one at
once, a Connection is unique per user, Source and Route.

**The key pair is made on the server** (added 2026-12-09). The private half is
encrypted straight into the application Connection and never reaches the browser; the
reader downloads only the public half. Generating it in the page, as the vendor's
console can, would carry the master credential through the browser and back.

**The consent callback** (added 2026-12-09) is a GET route handler at a fixed path under
`APP_BASE_URL`, because the bank's redirect is a plain GET from outside the app. Its
`state` is a single-use random value stored with the user and the bank for thirty
minutes; anything else is refused. On success it starts the full-history pull at once,
inside the bank's hour, then returns the reader to Settings. A Consent the native app started is forwarded to the
app instead (ADR-0045 § Bank Consent). Without HTTPS on
`APP_BASE_URL` connecting a bank is unavailable and the page says so (an assumption the
spike tests).

**What the reader is told when access narrows** (added 2026-12-09). A Consent that
returns no accounts is an outcome, not an error: in restricted mode the vendor removes
every account not linked in its console, so the reader is told to link them there. A
later fetch missing an account names it and keeps its rows. "Renew by" is the Consent's
end date, announced fourteen days ahead. An expired, revoked or closed session moves the
Connection to `expired`, decided by the error code and never the HTTP status, which the
vendor reuses. Renewal reattaches accounts by IBAN or `identification_hash`, so it
creates no account. Disconnecting a bank ends its session and drops the Consent and
keeps every row; removing the application ends every session first, then says the
application still exists in the vendor's console and should be deleted there.

**Post-quantum posture** (added 2026-12-09). What Khipu controls, and what it does not:

- The token is RS256 because the vendor accepts nothing else. The key is RSA-3072: NSA's
  CNSA 2.0 FAQ (v2.2, October 2026) names RSA of at least 3072 bits as the interim floor
  and rules out larger RSA as an answer, and NIST IR 8547 (final, October 2026)
  deprecates every RSA size after 2030 and disallows it after 2035, so 4096 buys
  nothing. Signing sits behind one interface and the Connection records its algorithm
  and key type, so ML-DSA (in Node since 24.6) is a new implementation and a stored
  value the day the vendor accepts it. The key's age is shown and rotation suggested
  after a year.
- The connection is where harvest-now-decrypt-later bites, and Cloudflare's guidance
  calls key agreement the urgent half. The vendor's endpoint already negotiates hybrid
  X25519MLKEM768 (measured 2026-12-09), which Node ships from 24.5 with OpenSSL 3.5. The
  runtime is upgraded off Node 22 before this is built, the TLS groups are never pinned,
  and the spike prints the group it got.
- Credentials at rest stay AES-256-GCM: AES-256 is CNSA 2.0's own cipher.
- REVISIT IN 2030, when NIST deprecates RSA. A vendor still signing with RSA alone then
  is a reason to look at another, by condition 5's path.

**Tests run against a fake of the port, never the network** (added 2026-12-09). The
fake is built from the Aggregator's published schemas and scripts the cases that go
wrong: a Consent past its date, one withdrawn at the bank, a thin feed, a missing
entry reference, a rate-limit refusal. The vendor's sandbox is a manual check before
a real bank is linked. `test:unit` stays offline.

## Considered options

- **Plaid, for Europe** (weighed 2026-12-08). A business in the EU or UK, or serving
  users there, can only take Plaid's Custom plan through sales; the free Trial is US
  and Canada only. So each self-hoster bringing their own application would mean each
  negotiating a contract. Its EU coverage list (2026-11-24) has bunq, N26 and the
  Sparkassen but neither Trade Republic nor American Express Germany, and every EU bank
  needs a public HTTPS redirect registered per Plaid team. It is the candidate second
  implementation of the port for the United States, where the Trial fits a
  self-hoster, and is not built until US support is.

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
