# 20. Transfer pairing never pairs a leg the broker booked on its own account

Date: 2026-11-12

Status: Accepted. Settled in a grilling session over the data-quality fixes on
the Degiro, Trading 212 and ING imports.

## Context

`findTransfers` (`src/lib/transfers.ts`) looks for money leaving one of the
owner's accounts and arriving in another: equal amounts, opposite signs, within
a few days. A leg that is already flagged internal on the other side counts as
corroboration, which is how a bank's round-up between two of its own accounts
is recognised.

On a real portfolio, three kinds of pair passed every one of those tests and
were still not transfers:

- **A dividend equal to a cash sweep.** The sweep was already internal, so it
  lent its flag as corroboration, and the pairing erased a real dividend from
  income.
- **A cash sweep equal to a depot sale**, on the same footing.
- **A EUR fee and a USD interest credit of the same number.** Equal digits are
  not equal money.

Each looked like a corroborated transfer, and each one hid real income or real
spending.

## Decision

**A pair must also hold three conditions. Each is a guard against one of the
misfires above.**

1. **The same currency on every path**, the reverse check included. Amended by
   italolelis/khipu#39: a pair may cross currencies when a name corroborates it
   (an internal flag does not) and the amounts agree at the ECB rate. The same
   number in two currencies is still never a pair.
2. **A leg the broker booked on its own account is never a candidate.** A row
   with a Security or a share movement is a trade. A Dividend, Interest,
   Coupon, fee, Cash sweep or Currency conversion line is the broker's own
   bookkeeping. These rows are removed once, before indexing, so no path can
   reach them. That includes the ambiguity check, where a sweep would make a
   real pair look ambiguous.
3. **Inside one broker, both legs must name the owner.** Two accounts at one
   broker are a cash account and a depot. Money moving between them says
   nothing about where it came from, and every internal flag at that broker is
   the broker's bookkeeping, so it cannot corroborate. Such pairs are not listed
   as unconfirmed either: they happen daily and would bury the ones a person
   should look at. Round-ups between two accounts at a bank are unchanged.

The broker's own events are recognised in two ways. Trades are recognised from
data (`securityId`, `movement`). Bookkeeping lines are recognised from the
**start of the normalised description**, by `BROKER_EVENT`, a pattern over the
English wording the adapters write. It never matches the counterparty or text
inside the description: a transfer whose reference mentions a fee must stay a
candidate.

**The description pattern is accepted debt, not the design.** It breaks
"adding an institution is one file plus a registry line": a new broker whose
adapter writes `Zinsen` or `Gebühr` is paired again, silently. The target is
for the adapter to declare the event on `RawTransaction`, as it already
declares `isInternal` and `movement`, so the transfers pass reads a fact rather
than a word. "Which broker" is already data: `INVESTMENT_INSTITUTIONS` is built
from the adapter registry.

Rejected alternatives:

- **Keep borrowing corroboration from an internal flag at a broker.** That flag
  is the broker's bookkeeping, not evidence the owner moved money. This is the
  defect itself.
- **Report the same-broker pairs as unconfirmed** instead of skipping them.
  They are daily noise and would drown out the reports that matter.
- **Make the description pattern the extension point**, so each new broker adds
  its wording to `BROKER_EVENT`. That is a second registry line in a file the
  adapter does not own, and nothing fails when it is forgotten.

## Consequences

- A transfer is missed rather than invented whenever a leg is in doubt. A
  missed transfer double-counts, and that is visible. A swallowed one hides
  income or spending with nothing on screen to say so.
- With no owner name on file, no same-broker pair can hold. The owner's name is
  an input to this pass, so changing it re-runs netting (ADR-0008).
- Until the adapter declares its own events, a broker adapter that does not
  write the English prefixes in `BROKER_EVENT` gets no protection from guard 2
  for its bookkeeping lines. Its trades are still covered, because they carry a
  Security. Moving the recognition to adapter data is a follow-up, and it also
  serves anything else that reuses `BROKER_EVENT`.
