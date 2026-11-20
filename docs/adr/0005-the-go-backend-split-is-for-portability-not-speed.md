# 5. The Go backend split is for portability, not speed

Date: 2026-09-16

Status: Accepted

## Context

ADR-0004 is written partly in anticipation of a Go backend. `src/domain/` holds
nothing but interfaces and row types so that "a Go rewrite reads this directory
and reimplements `storage/` underneath it"; the reporting queries are kept as
raw `.sql` **files** rather than template literals specifically because "raw SQL
pastes straight into `sqlc`"; and `replicas: 1` is documented as a constraint
that "expires when job claiming is database-enforced, which is part of the Go
backend split."

None of that is a performance argument, but it reads like one once the app is
deployed and pages take a couple of seconds. The obvious inference — the
backend is slow, Go is fast, therefore move the backend to Go — is the reason
this ADR exists. It was measured instead of assumed, and the inference does not
survive the measurement.

**First, where the time actually goes.** Measured against a copy of the real
database, production build, steady state, server-side time to first byte:

| Route | TTFB |
|---|---|
| `/account` | 6 ms |
| `/import` | 8 ms |
| `/transactions` | 32 ms |
| `/networth` | 164 ms |
| `/cashflow` | 165 ms |
| `/settings` | 350 ms |
| `/portfolio` | 361 ms |
| `/` (overview) | 524 ms |

`/account` and `/import` establish the floor: React Server Component rendering,
routing and serialisation together cost **6–8 ms**. So of the overview's 524 ms,
**about 98% is data and analysis** and the framework is nearly free.

> **Correction: those figures are SQLite, and production is Postgres.** Measured
> afterwards on one machine, same build, full page rather than time to first
> byte — TTFB flatters App Router badly, because the shell streams in ~22 ms
> while the page takes seconds: **Postgres 3.7 s against SQLite 1.2 s.** The
> difference was one statement. `monthly-spend.sql` filters on
> `transaction_allocations.claimed_by_kind`, and the view derived it with eight
> correlated subqueries per row, which Postgres executed for all 10,000
> transactions — over 100k buffer hits, 1.9 s for 1,000 rows, roughly 70% of the
> page. Indexes plus a Postgres-specific view body took that query from 1,333 ms
> to 388 ms and the page from 3.7 s to 1.23 s.
>
> **This strengthens the ADR rather than weakening it.** The dominant cost was
> never JavaScript arithmetic at all; it was a query plan. A Go rewrite would
> have inherited the same view and the same plan, and the 5.7× hardware story
> below, while true, was the smaller half of the problem. The lesson to carry
> is the one this whole document is about: measure the layer, on the adapter
> production actually runs. Broken down
further, with the per-request memo shared exactly as the page shares it:
`computeOverview` ~460 ms, `analysePerformance` ~190 ms, everything else single
digits.

That is the good news for the Go hypothesis: the expensive layer is precisely
the layer a Go backend would own. The bad news is the second measurement.

**Second, the language.** The same workload — a drawdown scan plus an
XIRR-style bisection over two thousand points, shaped after `performance.ts` —
written twice, run on the same machines:

| | Developer laptop | Production host (Intel N150) |
|---|---|---|
| Node | **31 ms** | **177 ms** |
| Go | 87 ms | 190 ms |

Go was slower, on both machines, by a factor of about 2.8 on the laptop. That is
not a result anybody expects, so it was chased down rather than reported:

| 2.4M calls | Time |
|---|---|
| Go `math.Pow` | 72 ms |
| Node `Math.pow` | 27 ms |
| Go `math.Exp(math.Log1p(x) * y)` | **20 ms** |

The entire deficit is one function. Go's `math.Pow` is implemented in Go;
V8's is a hard-optimised intrinsic. Replacing `math.Max`/`math.Min` with plain
comparisons moved the total by 7 ms, so that was not it. Written idiomatically —
discounting through `exp`/`log1p` rather than `pow` — **Go lands at rough parity
with Node** for this arithmetic. V8 is genuinely good at monomorphic `float64`
loops over dense arrays, which is exactly what these analyses are.

**Third, the hardware.** A small self-hosted production host was 5.7× slower per thread than the
laptop these figures were developed on. 524 ms becomes roughly 3 s, which is
what the browser feels. No language choice recovers that; the machine is a
small self-hosted one, possibly ARM, and that is the usual deployment.

## Decision

**The Go split is justified on portability and ownership, and those reasons are
unchanged. It is not justified as a performance fix, and must not be sold as
one.**

Concretely:

1. **The recompute is the performance problem, not the runtime.** Every route is
   `force-dynamic` and analyses are memoised per request only, so two thousand
   days are recomputed on every navigation for data that changes when a sync
   runs. That is language-independent: a Go backend that recomputed per request
   would be about as slow. khipu-private#187 tracks the fix — a module-level cache keyed on a
   data fingerprint, which `AGENTS.md` records as having made production twelve
   times faster, and which would more than cancel the 5.7× hardware gap.

2. **Where Go does pay, stated honestly.** True parallelism across cores, which
   is natural with goroutines and awkward in Node (`worker_threads` plus
   structured-clone costs to move multi-megabyte arrays); a much smaller memory
   footprint; millisecond cold starts; and database-enforced job claiming, which
   is what lets `replicas: 1` expire. The first of those is the only one that is
   a latency multiple, and it is moot if the cache lands.

3. **If the analyses are ever ported, do not transliterate the arithmetic.**
   `math.Pow` in a hot loop is the trap this ADR measured. Discount factors
   through `exp(log1p(r) · t)`, and benchmark against the TypeScript before
   believing the port is faster.

## Consequences

**A future reader will have the same intuition, and now there is something to
read.** The cost of leaving this unrecorded is a rewrite undertaken for a
speed-up that does not arrive — and then attributed to the rewrite being
incomplete.

**The measurements are reproducible and cheap.** A deterministic benchmark in
both languages and a loop of `curl -w '%{time_starttransfer}'` over the routes
is the whole method. Re-run it before any decision that rests on these numbers;
V8 and Go both move, and the hardware may too.

**This ADR does not argue against the Go split.** ADR-0004's reasons stand on
their own, and the layer the split would own is — measured — the layer where the
time goes. What changed is the expected outcome: parity plus parallelism, not a
multiple for free.
