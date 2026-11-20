# 26. An internal flag names its author, and the upgrade rebuilds every flag it cannot attribute

Date: 2026-11-12

Status: Accepted. Settled in a grilling session over the data-quality branch.
Records `c5ba015` (migration 000017) and adds the one-off rebuild it lacked.
Implemented: the rebuild is the Operation `rebuildInternalFlags`, run by
`scripts/rebuild-internal-flags.ts`.

## Context

A Transaction marked internal counts in neither income nor spending. Before this
change, three writers set that flag and none of them recorded who they were:

- the importer, when an adapter or a Rule says a row is a transfer;
- transfer netting, when two legs pair up;
- a person, by hand.

Because nothing named the author, the importer could not leave a hand-set flag
alone on re-import. Netting also could not tell a gap it had declared apart from
a pair it had found.

Migration 000017 adds `transactions.internal_reason`, which is one of `adapter`,
`netting`, `rule`, `own_name` or `manual`, and is NULL when the row is not
internal. The conflict clause of both storage adapters keeps the flag and the
reason of a `manual` row, using a CASE on the existing row's reason. `setWhere`
was rejected because it skips the whole update, and a manual row must still get
its refreshed amount and description.

Two upgrade problems were found while grilling the branch:

1. **Existing rows were left NULL.** A row someone had flagged by hand before the
   upgrade carries no `manual` tag, so the next re-import of its account clears
   the flag. Nothing says that happened.
2. **Netting only adds.** The new pairing guards refuse pairs that the old code
   accepted wrongly: a dividend against a cash sweep, a fee in one currency
   against interest in another. Those old pairs stay netted until the account is
   re-imported. The re-import clears them and the new guards do not re-pair them.

Taken together, two people with identical data see different income, spending and
savings rates depending on whether they have re-imported yet. A netting flag is a
stored projection of the Transactions, so ADR-0008 applies: an event that changes
its inputs must refresh it. An upgrade that changes the pairing rules is such an
event.

## Decision

**Every internal flag names its author. A `manual` flag outranks every writer,
including a re-import. After migration 000017, a one-off rebuild runs as SYSTEM
and attributes or clears every internal flag that has no author.**

The rebuild is an Operation (ADR-0009), so its writes are audited. It runs once
per user, in this order:

1. **Attribute hand-set flags from the audit log.** An internal row with a NULL
   reason that `api_audit` shows as the target of an `updateTransaction` gets the
   reason `manual`. That audit row is the only evidence Khipu holds that a person
   touched the row.
2. **Attribute the adapter's flags.** An internal row with a NULL reason that its
   own adapter or a Rule would flag today gets `adapter` or `rule`. The decision
   uses the stored row, with no re-import.
3. **Clear the rest.** An internal row whose reason is still NULL, or is
   `netting`, is unflagged.
4. **Re-run `netTransfers`.** Every pair and every own-name leg is rebuilt under
   the current rules.

The rebuild reports how many rows it attributed, how many it cleared and how many
it re-netted. These are counts only, never amounts.

Rejected alternatives:

- **Leave it to the next re-import, and say so in the notes.** Figures depend on
  each user's import history, and hand-set flags are lost without a trace.
- **Tag every legacy internal row `manual`.** Every hand-set flag survives, but so
  does every wrong pair from the old rules. They are then frozen under a tag that
  no later fix may touch, which makes them permanent.

## Consequences

- **Flags set by hand before the audit log existed (migration 000004) cannot be
  told apart from netting.** The rebuild clears them like any other unattributed
  flag. If a cleared row was really a hand-set transfer, it reappears as income or
  spending. It is then visible and can be flagged again, which this time records
  `manual`. This is the cost of the decision, and the release notes name it.
- `updateTransaction` also covers category edits, so step 1 can tag as `manual` a
  row whose category a person edited and which was flagged by something else.
  This errs toward keeping a flag.
- Figures move on upgrade, once, for every user, rather than account by account on
  re-import: income, spending, savings rate and anything built on them.
- `own_name` legs are rebuilt by step 4, as on every import (`flagOwnNameLegs`).
- **How it runs once.** The repository has no marker for one-off data upgrades (the
  `migrate-*` scripts are schema-only), and a marker would be a second source of truth
  a restore from backup could leave saying "done". The rebuild is one-off safe by
  construction instead: afterwards no internal row lacks a reason, because every
  writer names one, so a second run attributes and clears nothing, the netting rebuild
  is idempotent (ADR-0029) and the rule sweep moves nothing. The script is a dry run
  until `--apply`, and `docs/agents/releases.md` says to rehearse it on a `VACUUM INTO`
  copy and to put the counts in the release notes.
- **What step 2 can prove from a stored row.** A row that carries a share movement is
  the broker's own bookkeeping, and an adapter that can recognise its own internal lines
  by their stored wording says so through the optional `SourceAdapter.flagsInternal`
  (Amex's settlements, Degiro's sweeps, conversions, reinvestments and trades). A fact the
  row does not keep, such as a counterparty IBAN, a Wise detail type or an N26 own
  transfer, cannot be asked, so those rows are cleared like step 3's and the next import
  flags them again from the statement. A Rule is asked as the importer asks it.
- The tests seed a store with every kind of legacy row the ticket lists and assert the
  flags, the counts and that a second run moves nothing
  (`src/services/__tests__/rebuild-internal-flags.test.ts`).
- Release: a PATCH. It adds a nullable column that an older app version ignores,
  and it corrects figures. The notes lead with the figures that move and with the
  pre-audit caveat above.
