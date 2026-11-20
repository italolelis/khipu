# 2. Wise is a Statement source, although Wise has an API

Date: 2026-08-30

Status: Accepted. Since ADR-0015 (2026-10-15), the reason given for not using the
balance endpoint, "two adapters cannot share an account", no longer holds: an account
belongs to its Source rather than to the adapter, so two Routes can feed one account.
The decision stands on its first reason, that the statement endpoint is unreachable.

## Context

Wise publishes a documented REST API, and this adapter does not use it for
transactions. A reader who finds `kind: "csv"` on the one institution in the
registry with a first-class public API will assume somebody took a shortcut. They
did not, and this is the record of why — because the API not only exists, it
*partly works*, which is the most misleading state an integration can be in.

**What works.** A personal Wise account can mint a Read-only API token
(*Your Account → Connect and manage apps → API tokens*), and with it these return
`200` against production, verified 2026-08-30:

- `GET /2026Q3/profiles` — one `PERSONAL` profile.
- `GET /2026Q3/profiles/{id}/balances?types=STANDARD,SAVINGS` — five balances:
  four `STANDARD` (EUR, GBP, CHF, USD) and one `SAVINGS` Jar named `EUR Interest`
  with `investmentState: INVESTING`. Each carries `amount`, `reservedAmount`,
  `cashAmount` and `totalWorth`.

**What does not, and cannot.**
`GET /2026Q3/profiles/{id}/balance-statements/{balanceId}/statement.json` — the
only endpoint that returns a ledger — answers:

```
HTTP/2 403
x-2fa-approval-result: REJECTED
x-2fa-approval: 3718717b-34c5-499d-8d67-2fefbe9ed30e
```

That is an SCA challenge under PSD2. The documented way to clear it, and the one
`transferwise/digital-signatures-examples` implements, is to sign the one-time
token with an RSA private key whose public half has been uploaded to the account.
Wise's own *Manage your public keys* screen now refuses to accept one, with
*Add new key* disabled:

> As part of our ongoing improvements in compliance with requirements specified in
> the Payment Services Directives (PSD2), we no longer support signing API requests
> to complete strong customer authentication on personal Wise accounts. **You can
> no longer retrieve account statements or fund payments using this method.** It is
> still possible to create draft transfers using our API and fund them from your
> multi-currency account using our website or mobile applications.

So the 403 is unsatisfiable. No key exists to sign with, and no other SCA factor is
available to a personal token. This is not a rate limit, a scope problem or a bug
to work around; it is a withdrawn capability.

**Wise's own documentation disagrees with Wise, in three places.** Worth recording,
because the next person will read the docs and reach the opposite conclusion:

- The API reference stamps the statement endpoint `Security: UserToken, PersonalToken`.
  It is not reachable with a PersonalToken in the EEA.
- The reference declares `PersonalToken` as `Bearer Format: JWT`. The token is an
  opaque UUID.
- The Personal API token guide is the one page that gets it right — *"retrieving
  balance statements via API are not supported except for accounts based in the US,
  Canada, Australia, New Zealand, Singapore, and Malaysia"* — and it reads as the
  stale one, because it also claims personal tokens require a *business* account,
  which is false.

**Two other endpoints return `200` and neither is a ledger.** Both were tested
against real data rather than assumed:

- `GET /profiles/{id}/activities` is a display feed. `primaryAmount` is
  `"400 EUR"` and `secondaryAmount` is `"To BRL"` — documented as *"currency
  formatted text… should not be treated as a numeric value"*, and confirmed so.
  Direction is `<positive>`/`<negative>` markup inside `title`. There is no signed
  number, no currency code and no balance reference, which is three of the four
  fields `RawTransaction` requires.
- `GET /transfers` is honest and complete — real numerics, history back to the
  account's creation, and both sides of a cross-currency move in one record
  (`sourceValue`/`targetValue`/`rate`). But it covers only money *sent to
  recipients*. Deposits are not transfers, and neither are card payments,
  conversions, interest or fees. Importing it alone would give Wise outflows and no
  inflows: the euros leaving the bank would find no matching Wise credit and read as
  spending, *and* the money leaving Wise for Brazil would read as spending. The
  same money counted twice — the defect `RawTransaction.isInternal` exists to
  prevent, one currency worse.

**The CSV carries more than the API's own statement would have.** Wise's
per-balance export (*Transactions → download statement → CSV*) names the balance in
the filename — `statement_10000001_EUR_2026-07-01_2026-07-31.csv`, where `10000001`
is byte-identical to the balance id the API returns — and its 23 columns include a
native `TransferWise ID`, a signed gross `Amount`, `Running Balance`, `Total fees`,
`Payee Account Number` and the same `Transaction Details Type` enum the API uses.

## Decision

**Wise is `kind: "csv"`.** One adapter, no credentials, no API client, nothing to
encrypt and nothing to leak. `detect()` reads the balance id, currency and date
range out of the filename; accounts are keyed on the balance id, so if an API path
is ever added it can key the same accounts rather than duplicating them.

**The API is not used at all, not even for balances.** It was tempting: it returns
five live balances unattended and the CSV's `Running Balance` is only as fresh as
the reader's last export. It was rejected because two adapters cannot share an
account. `importer.ts` keys accounts `${sourceId}-${externalId}`, so a `wise` API
adapter and a `wise-statement` file adapter produce `wise-10000001` and
`wise-statement-10000001` — two accounts holding one balance, double-counted in net
worth. Relaxing the port so a single adapter could carry both transports
(`isApiAdapter`/`isFileAdapter` gate on `kind`, and could gate on method presence
instead) is a real option and was left unbuilt, because the CSV states a balance
and therefore the second transport buys freshness only.

**`RawAccount` gains `balanceAsOf`.** The CSV's `Running Balance` is the balance at
the statement's end date, not today. The storage for that already existed — the
`balances` table is keyed `(accountId, date)`, `lib/accounts.ts` already selects
`balanceAsOf`, and `AccountsTable` already renders it under the figure — but
`importer.ts` stamped every imported balance `today` because the port had no field
for the observation date. Without it, importing July's statement in August would
present a month-old figure as current, which is a plausible wrong number rather
than a visible gap.

## Consequences

**Wise cannot sync unattended.** Every update is an export and an upload, and
`freshness.ts` will show it ageing. That is the same deal as Trade Republic, ING and
Amex — four of eight adapters now — so it is the house norm rather than a
concession, but it is a real downgrade from what the API's balance endpoint could
have given.

**Five files per export, four of them usually empty.** Wise emits one statement per
balance, so a reader with five balances and one active one gets four header-only
files. `app/import/actions.ts` refuses a file that yields no transactions and no
holdings — *"read the file but found no transactions. The layout may have
changed."* — so this adapter emits its Account even with zero rows. An empty
statement still states the balance's existence, id, currency and closing balance,
which is information, not an empty file.

**A `REFUNDED` transfer is skipped, and that is a guess about partial refunds.**
Wise reverses by mutating the row's status rather than appending a reversing entry:
`TRANSFER-1234567890` is `REFUNDED` with `Amount −400.00` and there is no
compensating credit anywhere in a year of history. Importing it would overstate
spending by €400. If Wise ever marks a *partially* refunded transfer the same way,
skipping it would drop a real net outflow. No example exists in the data to code
against, so the row is skipped and named in `warnings` rather than silently dropped.

**Fees are recorded but not yet visible.** `Amount` is the gross balance impact
(`−1000.00`) and `Total fees` is a separate column (`10.50`); the transaction is
stored at the gross, because `docs/roadmap.md` § 3.3b states the rule — *"The amount on a
transaction is what the bank says happened, and the account balance reconciles
against it"* — and `Running Balance` reconciles against exactly that figure.
Splitting it into a €989.50 transfer and a €10.50 fee is what `transaction_splits`
is for, and is left to it. At roughly 1% of every transfer, these fees are worth
surfacing eventually.

**If Wise restores request signing, this ADR is what tells you the decision is
stale.** The trigger to revisit is a single observable: *Add new key* becoming
enabled on the *Manage your public keys* screen.
