# 50. A Precomputed result may be shown while its inputs are unchanged

Date: 2026-12-15

Status: Accepted. Extends ADR-0008. Leaves ADR-0003's revocation guarantee intact.

## Context

ADR-0008 allowed derived results to be stored, but only as a *history*: the
figure on screen is still worked out on read. A performance study on a large
synthetic dataset found that re-deriving on read is where the time goes. The
overview issued 156 SQL statements and read ~588,000 rows per request. Portfolio
performance took ~495 ms to work out and ~1.5 ms to read back. No index or
batching closes a gap of that size, so the figure on screen has to be one that
was worked out earlier.

## Decision

A **Precomputed result** (GLOSSARY.md) may be the figure a page shows, under
three conditions:

1. **It records the version of the inputs it was built from, and every read
   checks that version.** When the inputs have changed since, the figure is
   worked out fresh on read. A stale figure is never shown, not even briefly.
2. **It covers only the reader's own data.** A household or Grant reading is
   always worked out on read, so revoking a Grant still needs no cleanup and
   ADR-0003 holds unchanged.
3. **The on-read calculation stays the reference.** Tests require each
   Precomputed result to equal a fresh calculation exactly, after every kind of
   input change. Any difference is a defect, never a rounding tolerance.

**The version is a set of counters, one per kind of input**: Transactions,
Holdings, Accounts, settings, the reader's own Security
labels and overrides, and one shared market counter for prices and FX,
which belong to no single reader. Each Precomputed result names the counters it
depends on, so a renamed Category does not discard portfolio performance. A
hash of the inputs was rejected because computing it means reading the inputs,
which is the cost being avoided.

**Each counter is advanced by the storage adapter, in the same database
transaction as the write**, so a new write path cannot forget it. The market
counter moves when prices, FX rates, splits or Security inputs change.
Replaying unchanged market history leaves it alone. Live intraday
quotes are never stored and never move it, because performance is valued on
closes.

**The calculation's own version is an input too.** Each kind of Precomputed
result carries a version constant. A test pins its output on fixed data, so a
change to the output without a new version fails CI.

**All kinds share one table**: reader, kind, parameters, counters, calculation
version and the result, which is only ever read back whole. The table's schema
comment names, per kind, which writes change its inputs, as ADR-0008 requires.

**The valuation day is an input.** A result valued as of yesterday is stale
today even when no data changed. Pre-building it overnight is opt-in, never
enforced: an `/internal/*` route that the self-hoster's own scheduler may call.
Khipu runs no scheduler of its own. Without it, the first read of the day works
the figure out fresh.

**A mismatch is worked out fresh, shown, and saved only if the counters still
match at save time**, so a write that lands mid-calculation cannot leave a
superseded result stored.

**A Precomputed save is a cache write, and a read Operation may make it.**
Saving a result changes no figure the reader sees, is rebuildable from the
grain, and is refused when any input moved. So a `kind: "read"` Operation
(`getPerformance`) may save one without the transaction, permission or audit
row an Operation's write takes, and a failed save never fails the read: the
figure is shown fresh and the save is logged and dropped. Restructuring every
reader of a Precomputed result into a write Operation would audit a page view.

The first Precomputed result is portfolio performance, which feeds the overview,
Returns and the monthly reading.

The target this serves is 50× at the calculation and database layers, plus an
absolute latency budget per page. It is not 50× per page: an already-fast page
has no 50× left in it.

## Where this stands

The store and the shadow save come first (#130): performance is saved on every
fresh calculation and **nothing reads it back for display**. Market writes
advance the shared counter (#132). No write to a reader's own data advances a
counter yet, so **a stored row can be stale**. That is why nothing shows one.

- #131 makes writes to a reader's own data advance theirs. It **must also bump
  `PERFORMANCE_VERSION`**: a row saved before it names counters that no earlier
  write moved, so it would otherwise pass the check on read.
- #133, the first to show a stored result, comes after both.

## Considered options

- **In-process memory cache across requests.** Rejected: the repository has
  already hit memory exhaustion with a module-level cache (ADR-0005, #14), and
  it would break ADR-0003's revocation guarantee.
- **Event-driven refresh alone, trusted on read without a check.** Rejected for
  the shown figure: an input-changing event that misses the refresh would show a
  wrong number with nothing to reveal it. Refresh events still keep results warm;
  the check on read is what makes them safe.
