# 42. A Wrapped year is frozen when the reader wraps it

Date: 2026-12-23

Status: Accepted. Implemented in migration 000037 (`wrapped_snapshots`), the
`getWrapped` and `wrapYear` Operations (`src/services/wrapped.ts`) and the facts in
`src/lib/wrapped/facts.ts` (#152). Settled in a grilling session with the owner;
the design is in `docs/research/wrapped-proposal.md`. Builds on ADR-0008 (precomputed results)
and follows the precedent of `tax_filed_snapshots`.

## Context

Khipu Wrapped is a yearly story of the reader's money, told in cards, in the
manner of Spotify Wrapped. Everything else in the app is a projection of the
grain: change a Rule and every past month restates (`AGENTS.md`
§ Non-negotiables). A Wrapped story cannot work that way, for three reasons the
owner gave:

- **It is a moment, not a report.** A story a reader shared in December must
  still say the same thing when they open it in March. If it restated, the
  share image they posted would disagree with the story it came from.
- **Its inputs move after the fact.** Late imports, a recategorisation, a
  re-resolved price or a corrected split all restate the year. None of them is
  wrong, and the story still should not change.
- **Its design is part of what was released.** A 2026 story looks like 2026
  even after 2027 ships a new design.

ADR-0008 already allows a stored result that is "a history the inputs cannot give
back", and says "a snapshot is what the score was that day, by the rules of that
day". `tax_filed_snapshots` is the closest precedent: a yearly figure, frozen
when the reader acts.

## Decision

**A Wrapped year is computed once, when the reader presses Wrap, and stored as a
snapshot that is never recomputed.**

1. **The grain is still the source.** The facts are computed from transactions,
   holdings and prices at wrap time by the same selectors the app uses for those
   figures (the savings rate is ADR-0028's, the return is the time-weighted one).
   Wrapped has no arithmetic of its own that another page could contradict on
   the day it was wrapped.
2. **The snapshot is a history, not a cache.** No event refreshes it: not an
   import, not a sync, not a Rule change. That is ADR-0008's distinction, and
   this table sits on the history side of it. Deleting a row loses that year's
   story and nothing the app cannot recompute.
3. **One row per reader per year, written once.** A second Wrap for a year
   already wrapped is refused (`409`). There is no re-wrap and no note that the
   data changed, because the story is meant to be what it was.
4. **The row carries what it was made with**: the cutoff date, when it was
   generated, the facts version, the design version, the population benchmarks
   in force, and a hash of the inputs. The facts version lets a later Khipu
   still read an old row. The design version decides which design draws it.
5. **Designs are immutable once released.** Each year's design lives in its own
   folder and owns its colours, type, motion and illustrations. A test pins a
   content hash of every released design, so an edit to the 2026 design fails
   the build instead of silently changing old stories.
6. **The share image is drawn from the snapshot**, never from live data.

## Consequences

- A reader can see two different figures for the same year: Wrapped's, frozen
  on the day they wrapped, and Cashflow's, which has since restated. That is
  intended. Wrapped never claims to be current, and Cashflow never shows a
  Wrapped figure.
- A bug in a figure ships into every story wrapped before the fix. The remedy is
  a new facts version for future years, not a rewrite of old rows. A PATCH
  release that corrects a figure says so in its notes, and old stories keep the
  figure they were wrapped with.
- The facts payload becomes a contract. Removing or renaming a fact needs a new
  facts version, and the reader for each version stays as long as any row uses
  it.
- Year-on-year comparison recomputes last year from the grain at wrap time,
  over the same window. It does not read last year's snapshot, because the
  first Wrapped year (2026) has no predecessor and a reader may not have wrapped
  every year.

Rejected alternatives:

- **Compute on read, like every other page.** The story and its share image
  would drift apart. This is the failure the snapshot exists to prevent.
- **A cache refreshed by events.** A cache is correct and current, and Wrapped
  is meant to be neither once it is released.
- **Allow re-wrapping.** It turns the story into a report with an extra button,
  and a reader cannot tell which version a friend saw.
