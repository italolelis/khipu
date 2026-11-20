# 8. Precomputed results are allowed, if the events that change their inputs refresh them

Date: 2026-10-03

Status: Accepted. Replaces the non-negotiable "Aggregates are derived on read,
never stored" in `AGENTS.md`.

## Context

Since the first commit the rule was that every aggregate is derived on read and
nothing derived is stored, so that a changed categorisation rule restates every
past month and no stored total can disagree with its own transactions.

The rule bought real correctness, and it had two costs that grew with the app.
**Performance:** the overview recomputes analyses on every request — the
portfolio's performance walk alone is the most expensive computation here — and
memoising per request (`lib/cache.ts`) is the furthest the rule allowed.
**History:** some results cannot be derived later at all. The financial health
score is half balances, and balances have no history to recompute last month's
score from, so a trend of the score is impossible on read.

The maintainer's position: precomputing is how an event-driven, distributed system
would work, the app needs the same ability, and the rule should go.

## Decision

**Transactions remain the grain; a precomputed result is a projection of them.**
A derived result may be stored when it pays — speed, or a history the inputs
cannot give back — on two conditions:

1. **It is rebuildable from the grain.** Deleting the stored rows loses at most
   the past it recorded (a history), never a figure the app cannot recompute.
2. **Every event that changes its inputs refreshes it.** An import, a sync, a
   rule or setting change — whichever apply — write it; a stored result that no
   event refreshes is the drifting second source of truth the old rule existed
   to prevent.

The first table under this rule is `health_scores`: one snapshot of the score a
day, written by import and sync (`refreshAdviceAfterSync`), by advice, and by the
daily background trigger. The score on the overview is still worked out on read
from data the page already loads, so the figure on screen is never older than its
inputs; the table is its past.

## Consequences

- A new precomputed result names, in its schema comment, which events write it.
  If an input-changing event cannot reach it, it is not a candidate.
- A stored history is honest about where it starts: the score's trend begins
  with its first snapshot, and the page says so rather than inventing the past.
- A rule change that restates past months does NOT restate a history of
  snapshots — a snapshot is what the score was that day, by the rules of that
  day. That is the difference between a history and a cache, and the reason a
  history may be stored at all.
