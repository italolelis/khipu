# 29. Transfer flags are rebuilt on every run, and an own-name guess yields to a Rule

Date: 2026-11-12

Status: Accepted. Settled in a grilling session over the data-quality branch.
Records `e20e810` and `ffa9fa1`, and replaces their "additive, never unflagged"
rule. Implemented: the rebuild, the precedence and the notice text.

## Context

A payment between the reader and an account Khipu does not hold has no second
leg to pair with. Before `e20e810`, a transfer to the reader's own account at
another bank counted as spending, and a transfer back counted as income.

`e20e810` flags such a leg internal with `internal_reason = 'own_name'` when the
counterparty, and nothing else, is two or more words and every word belongs to
the owner's name. `ffa9fa1` withholds the savings rate when the month's own-name
legs, in and out, exceed `OWN_TRANSFER_GAP_SHARE` (0.5) of its income. A notice
names the accounts Khipu does not hold. This is a gap in the data, not a gap in
the finances, and it is said in those words.

Both passes were additive: they flagged and never removed a flag. Grilling found
two failures:

- **A flag outlives its reason.** With invented names: an owner saved as "Ana
  Costa Lima" has a payment to "Costa Lima" flagged. They correct their name to
  "Ana Lima". `changeName` re-runs netting, which never unflags, so that
  spending stays out of every figure for good. ADR-0026 had to clean up the old
  pairing rules' wrong pairs on upgrade for the same reason.
- **A sole trader's business account carries the owner's name.** A freelancer
  paying themselves from it loses that income every month. The gap check then
  withholds their savings rate every month.

## Decision

**Netting and own-name flagging are a projection rebuilt in full on every run.
Each run clears every `netting` and `own_name` flag and re-derives them from the
current Transactions, the current pairing rules and the current owner's name.
An internal flag's author decides who may override it: `manual` beats `rule`,
and `rule` beats `own_name` and `netting`.**

- **Rebuild, not add.** `netTransfers` is deterministic, so the same inputs give
  the same flags and nothing flaps. A name change, a pairing-rule change, an
  upgrade and an import all take the one path, which is what ADR-0008 asks of a
  stored projection. ADR-0026's one-off rebuild is then the ordinary run, applied
  once to rows that had no author.
- **`manual`, `adapter` and `rule` flags are never cleared by the rebuild.**
  Only the flags the rebuild writes are its own to remove.
- **A Rule outranks an own-name guess.** A leg that a Rule files into a Category
  is not flagged `own_name`. A freelancer's one action, a Rule scoped to their
  business's counterparty with an `income` Category, restores that income on
  every later run.
- **The gap notice names that action**: "if this is your business paying you,
  file it as income".

Rejected alternatives:

- **Keep the passes additive**, and rebuild only on a name change and on upgrade.
  Two paths, and the next input nobody listed would leave stale flags again.
- **Never flag an incoming own-name leg.** A transfer back from the reader's own
  savings account at another bank would read as income, and that is the case
  `e20e810` exists for.
- **Rely on the withheld notice alone.** It is honest, but a sole trader would
  never see a savings rate.

## Consequences

- A reader who renamed themselves, or who had a leg flagged under rules that have
  since changed, sees it return to income or spending on the next run.
- Every import does a full pass over transfer candidates. `netTransfers` already
  reads them all to find pairs, so the extra cost is the writes that clear and
  re-flag. The run is one unit of work, as it already is.
- **Matching remains exact on words**, so a reader whose bank prints a shortened
  or transliterated name is not matched. The rule misses rather than guesses,
  and the result is visible as income or spending.
- Release: a PATCH (corrected figures), part of the branch's MINOR.
- **Implemented as a derivation, not a delete-and-rewrite.** `netTransfers` works
  out every row's flags with the `netting` and `own_name` flags and the peers set
  aside, and writes only the rows that differ. The end state is the same as clearing
  and re-flagging, and `changed` reports what moved. A pair over an `adapter` or
  `rule` leg keeps that reason, including a bank outflow into a broker that the pair
  makes countable: the reason is the evidence the pair stands on, and without it the
  next run would see an uncorroborated pair and turn the broker's receipt into
  income. A `manual` leg is untouched.
- The notice text is `OWN_TRANSFER_REMEDY` in `src/lib/own-transfers.ts`. It is on
  the Cashflow notice and on the reason a withheld rate gives, and not in the
  one-sentence note the health score and the AI advice quote.
