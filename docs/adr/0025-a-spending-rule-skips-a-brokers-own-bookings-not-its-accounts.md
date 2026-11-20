# 25. A spending Rule skips a broker's own bookings, not its accounts

Date: 2026-11-12

Status: Accepted. Settled in a grilling session over the data-quality branch.
Narrows the guard `applyRules` gained in `56a9023`.

## Context

A global Rule for a spending Category ("Rent", "Groceries") is a pattern over
words, and a broker's rows are full of words. A depot line is "Buy <fund name>",
a dividend is "Dividend <fund name>", and a fund called "Real Estate Income"
matches a rent Rule. A pattern approved for a bank Statement then filed a share
trade as spending, and every month's cashflow carried money that had only changed
shape.

The first fix made `applyRules` skip any global Rule whose Category is in the
`fixed` or `variable` Bucket for two kinds of row:

- a row with a Security or a share movement, and
- **every** row in an account of an investment institution (any Source whose
  adapter is registered as a broker or a pension).

The second clause is too wide. Some brokers issue a debit card: Trade Republic
does, and so does Trading 212. Their card purchases are ordinary spending booked
in a broker's account. Under the account-wide clause, a supermarket purchase on
such a card never gets "Groceries" from the Rule that files every other
supermarket purchase. It stays Uncategorised, which the reader takes to mean
unexplained spending. Nothing on screen says a guard caused it.

The account-wide clause did protect something, though: the broker's cash lines,
meaning cash sweeps, currency conversions, interest and fees. Those carry no
Security, so the first clause alone does not cover them.

## Decision

**A global `fixed` or `variable` Rule skips a row when the row has a Security,
OR has a share movement, OR has a description that `BROKER_EVENT` recognises as
the broker's own booking.** The account a row sits in no longer matters.

`BROKER_EVENT` (`src/lib/transfers.ts`) is the existing definition of "a broker
booking something on its own account", matched at the START of the normalised
description: dividend, interest, coupon, cash sweep, currency conversion and the
fee lines. Transfer pairing already uses it to refuse such a row as a transfer leg
(`c5ba015`). With this decision, one definition answers "is this the broker's own
booking" for both pairing and Rules.

Unchanged from the first fix:

- The guard skips a Rule and the search continues, so a lower-priority Rule still
  gets its turn.
- `invest` and `income` Rules are never guarded (`/Dividend/i`, `/BUY/i`).
- A Rule scoped to one account is exempt, because the reader pointed it there on
  purpose.
- The guard lives in `applyRules`, so the importer, `reapplyRules` and
  `ruleDrift` cannot disagree.

Rejected alternatives:

- **Keep the account-wide clause.** Card spending at a broker stays Uncategorised
  for good, and no Rule the reader writes fixes it unless they scope one Rule per
  account.
- **Guard only rows with a Security or a movement.** This is the smallest change,
  but it leaves cash sweeps, conversions and interest open to word-matching. Those
  were the rows the account-wide clause existed for.

## Consequences

- A broker's fee lines ("Transaction fee", "AutoFX fee") still never take a global
  spending Rule. That is the current behaviour too, so nothing moves. A reader who
  wants broker fees filed as spending writes an account-scoped Rule.
- A card purchase whose merchant text happens to start with "interest" or "fee" is
  skipped. This is the same bias pairing accepts: a missed spending match leaves a
  row Uncategorised and visible, while a wrong one silently files a broker's
  booking as spending.
- On upgrade, `reapplyRules` must run once so card purchases left Uncategorised
  under the first guard get their Category. A Rule-change event already triggers
  it (ADR-0008); the upgrade has to trigger it too.
- **Implemented:** the row-level guard and its tests. The upgrade trigger remains outstanding.
- Release: a PATCH, because it is a corrected classification. The notes say that
  card spending at a broker may move from Uncategorised into its Category for
  every past month.
