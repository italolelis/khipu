# AGENTS.md

Read this before changing anything. It exists because most of what follows was
learned by getting it wrong first, and the failures here are the quiet kind —
a number that is confidently incorrect, a chart that is plausible and false.

Companion documents: `README.md` for what the app is and how to run it,
`docs/roadmap.md` for what is unbuilt and what the hard part of each will be.
`CONTRIBUTING.md` is the short version for a contributor, and `docs/README.md` maps
every document.

---

## How this file is organised

This is a long file because every rule here carries the reason it exists — a
rule without its reason gets deleted the first time it is inconvenient. Read it
in full before a first change, and follow a stub's pointer when the work
matches it. The map below groups the sections under the
headings a coding agent expects (per [agents.md](https://agents.md)); the
section order further down is unchanged so existing cross-references still hold.
The situational, narrative material has been lifted into `docs/agents/` and is
linked from short stubs where it used to live.

**Project overview** — [What this is](#what-this-is) ·
[The discipline that matters most](#the-discipline-that-matters-most) ·
[Non-negotiables](#non-negotiables)

**Setup, build & test** — [Quick start](#quick-start-setup-build-and-test) ·
[Commands](#commands) (Postgres → docs) · [Testing](#testing)

**Code style & conventions** — [Conventions](#conventions)
(comments, commits, components, code) ·
[Commits, releases and versions](#commits-releases-and-versions) (→ docs)

**Architecture** — [Architecture](#architecture) ·
[Project structure](#project-structure) (component tiers, navigation → docs)

**Correctness rules (hard-won)** — [Traps](#traps) ·
[Performance](#performance-three-mistakes-that-have-each-cost-a-day),
[deferred panels](#a-page-that-mounts-one-panel-must-not-await-five) and
[database pagination](#a-paginated-table-is-paginated-by-the-database) (→ docs) ·
[Every page opens with its figure](#every-page-opens-with-its-figure) ·
[A figure Khipu worked out says so](#a-figure-khipu-worked-out-says-so) ·
[A figure that is not there says why](#a-figure-that-is-not-there-says-why)

**Security & data safety** — [Data safety](#data-safety) ·
[Schema changes: never against the real database](#schema-changes-never-against-the-real-database)

**Working as an agent here** —
[Reviewing a change](#reviewing-a-change-and-when-to-stop) (→ docs) ·
[Delegating work](#delegating-work-and-what-a-wide-refactor-costs) (→ docs) ·
[Agent skills](#agent-skills) · [Before you finish](#before-you-finish)

---

## Quick start: setup, build and test

The essentials, so an agent can build and verify without scrolling. The full
command reference (Postgres, migrations, prices, backfill) and the environment
variables live under [Commands](#commands); the testing philosophy — what to
assert and what never to — is under [Testing](#testing).

```bash
npm install              # install dependencies

npm run dev              # dev server; on :3000 it asks for an Auth0 login
npm run preview          # LOOK AT THE APP: production build, real data, no login,
                         # no automatic price or bank pulls. PORT=3300 for a 2nd

npm run test:unit        # the loop: node:test over src/**/__tests__, SQLite, ~65s, no daemon
npm run lint             # oxlint

# Before you finish:
npm run build            # typecheck + production build
npm test                 # Playwright smoke: builds, then ~90s against the build
```

Never run a schema migration or any write against the real database in
`data/`. The committed Postgres chain on the local `compose.yaml` database is the
exception: `npm run migrate:pg` before `npm test` when the chain has grown. Read [Schema changes](#schema-changes-never-against-the-real-database)
and [Data safety](#data-safety) first — the worst incident in this project's
history was a migration run the wrong way.

---


## What this is

A self-hosted wealth-management application. It pulls a person's accounts from
their banks and brokers, keeps one honest record of cashflow, net worth and
portfolio, and tells them what to do about it.

**Goals, in priority order.**

1. **Be right, or say you don't know.** A wrong figure in a finance app is
   worse than a missing one, because the user acts on it.
2. **Be legible.** Every number must trace to something the user can check.
3. **Be actionable.** Ranked, quantified, few. Twelve amber badges is not
   advice.
4. **Be generic.** Built and tested against one real portfolio, but nothing may
   assume that person, their country, their currency or their bank.
5. **Be pleasant.** It should feel like a product, not a dashboard someone
   generated.

---

## The discipline that matters most

**Never show a number you cannot defend.** This is the whole product. Everything
below is a consequence.

In practice:

- If a figure is partially known, say which part. The portfolio refuses to
  report a return until every position is priced, because comparing a
  part-priced total against a full cost base produces a gain figure that is
  simply wrong.
- If two sources disagree, **surface the conflict — do not resolve it
  silently.** A manual valuation and a computed one differing by 10% means
  something is wrong with the inputs; picking one hides it.
- If the jurisdiction, currency or history is unknown, **say nothing about it.**
  Silence is a valid output. A model left to guess a tax regime will reach for
  whichever one it knows best and be authoritative about an allowance the user
  does not have.
- Distinguish **a gap in the data** from **a gap in the finances**, always, and
  in those words.
- Prefer "—" with an explanation to a plausible fabrication. `NaN`,
  `undefined` and `Infinity` reaching the screen are bugs; a test asserts they
  never do.

---

## Non-negotiables

Break these and something will be wrong in a way nobody notices for months.

| Rule | Why |
|---|---|
| **Transactions are the grain; a Precomputed result is derived from them.** Store one when it pays — speed, or a history the inputs cannot give back — but it must be rebuildable from the grain, and every event that changes its inputs (an import, a sync, a rule or setting change) must refresh it. One shown on a page must also be checked on read against the input version it was built from, cover only the reader's own data, and equal a fresh calculation exactly. | Change a rule and every past month updates. A stored result that no event refreshes is a second source of truth that drifts from its own transactions; the check on read is what keeps a missed refresh from showing a wrong number. ADR-0008, ADR-0042. |
| **Import is idempotent** on `(account_id, external_id)`. | Re-importing an overlapping export must never double-count. Never synthesise an id from a row index — a different export range shifts every index. |
| **Holdings are a snapshot; transactions are append-only.** | Positions are replaced per source on import. Appending them triplicates the portfolio, which happened. |
| **`periods.coversSources` is the anti-double-count key.** | A reconstructed month declares which institutions it already accounts for. Transactions from those sources are drill-down detail, not extra spend. |
| **A Category comes from a Rule or the reader's hand, never from a model directly.** The model may write Rules, but by itself only for Transactions nothing has categorised; every Rule names its author, a model's stays unconfirmed until the reader acts on it, and the reader's Rule outranks the model's. Re-filing anything already categorised stays a proposal. It may also suggest structure — a Subcategory under an existing parent, or a new parent over Categories that already exist. | Direct LLM classification makes aggregates irreproducible: the same data yields different totals on different days and no audit trail explains why. A pattern matches identically forever, whoever wrote it. The gap-only limit means an automatic step never restates a month the reader has seen. ADR-0031; built in `sortUncategorised` (`src/services/ai.ts`), the policy in `src/lib/ai/auto-rules.ts`. An agent calling the API with the owner's token is the owner — ADR-0011. |
| **The model is never asked for a Bucket.** A new parent's Bucket is derived from children that already share one; a grouping whose children disagree is dropped before the reader sees it. | A Subcategory inherits its parent's Bucket, so a grouping is the one proposal that can restate what past Transactions count as — the savings rate and the emergency runway moving backwards through every month, on something ticked to tidy up a list. `src/lib/ai/validate.ts` § "Structure the model proposed". |
| **Arithmetic is never done by a model.** | Allocation, returns, drawdown, yields, tax rates: all computed in TypeScript and handed over as a finished table. A hallucinated percentage looks identical to a measured one. |
| **`value` is cost basis. `marketValue` is market value.** Never conflate. | Most broker exports carry no prices. The app states which it is showing. |
| **A manual figure outranks a computed one.** | A correct price times a wrong share count is confidently wrong. Report the disagreement instead of overwriting. |
| **Returns need trade history, not today's positions.** | Valuing today's shares against past prices is a backtest of the current portfolio. It looks exactly like a performance chart and is not one. |
| **Currency travels with every price.** | Summing a USD quote and a EUR quote produces a number that means nothing and looks fine. |
| **Convert FX at the date of the valuation**, never today's rate. | Otherwise years of currency movement appear as investment performance. |
| **Never a dual axis.** Two measures of different scale get two charts. | A dual axis lets the author choose where the lines cross. |
| **Validate palettes with the script.** Never by eye. | `dataviz/scripts/validate_palette.js`, both modes. |
| **Nothing in `data/` is ever committed.** | It is one person's entire financial life. |

---

## Architecture

Hexagonal where it earns its keep. Four ports exist; each was created because
the alternative was a growing `if (bank === …)`.

### Source adapters — `src/lib/sources/types.ts`

Everything that puts data in implements `SourceAdapter`. The importer, the
settings UI and the credential store speak only to this interface.

```
kind: "api" | "csv" | "pdf"      transport, and it genuinely differs
capabilities                      declared, not guessed, so the UI renders honestly
test() / fetch()                  api adapters
detect() / parse()                file adapters
```

**Adding an institution is one file plus a registry line. Nothing else
changes.** If a change requires touching the importer to support a specific
bank, the abstraction is being violated — push it into the adapter.

Adapters return `RawAccount`, `RawTransaction`, `RawHolding`. Persistence,
categorisation and idempotency all live in `importer.ts`, exactly once.

### Price providers — `src/lib/prices/types.ts`

```
resolve(isin, hints) → symbol    resolution is a SEPARATE step and can fail
history(symbol, from)             daily closes, in the symbol's own currency
splits(symbol, from)              share splits, for restating past quantities
quote(symbol)
```

Resolution is separate from pricing because an ISIN is not a ticker: the
mapping is provider-specific, ambiguous, and frequently wrong. It is resolved
once, stored on `securities`, and overridable by hand — and a manual choice is
never overwritten by a later sync.

**Two providers, and they do not compete.** Yahoo covers every security here
with a euro quote and a decade of history. It covers no crypto worth trusting,
and crypto has no ISIN for it to resolve against in the first place, so Binance
is not a fallback — it is the provider for a different asset class.

**Which provider prices a security is a decision over data, in `routing.ts`.**
`assetClass`, set at import, and never a pattern match on the identifier. A coin
is priced by Binance because it IS a coin; the app's own `coin:BTC` key is
minted FROM that class, so reading the class back out of the key would close a
circle. Getting it wrong is silent both ways: a coin at Yahoo resolves to
nothing and sits at cost for ever, and a security at Binance resolves against
whatever coin shares its first letters and is priced, plausibly, as a different
asset. `securities.provider` records the answer once resolution succeeds and
wins from then on.

### Aggregators — `src/lib/aggregators/types.ts` (ADR-0016)

A licensed third party that reads a bank under a Consent the reader gives at the
bank itself. Enable Banking is the first implementation, each reader bringing their
own application; Plaid is the candidate for the US, later.

```
banks(country)                    what the reader can pick, already named as Sources
startConsent() / completeConsent()  the redirect out and the callback's code back in
fetch(consent, …)                 rows in the SAME shapes a Source adapter returns
endConsent() / checkApplication() disconnect, and Settings' Test
```

It is a port beside `SourceAdapter` rather than a kind of one because a Consent has
a life a Source's credentials do not: it ends on a date, can be withdrawn at the bank
without notice, and narrows to what was linked in a console Khipu cannot see. `fetch`
returns `RawAccount` and `RawTransaction` and **writes nothing**; persistence,
categorisation and idempotency stay in `importer.ts`, exactly once. An error carries
a KIND, never an HTTP status, because the vendor answers an expired Consent and a bad
key with the same 401. A bank arrives already named as a Source (`identity.ts`), so a
bank read this way is still that bank. A Connection has a Route, `api` or `aggregator`,
and bunq's two are compared before the reader switches (`switch-conditions.ts`).

### Jurisdiction packs — `src/lib/tax/types.ts`

Not a conventional port, but the same idea: each country is a self-describing
module.

```
brief        prose handed to a model
allowances   the few figures worth naming, each dated
fields       WHAT TO ASK the user — declared by the pack
marginal()   turn those answers into a rate, with breakdown and caveats
```

`fields` is what stops the settings page carrying every country's questions at
once. **Adding a country adds no UI code.** The fallback pack (`XX`) instructs
the model to say nothing about tax, which is the correct behaviour for an
unknown residence.

### The service layer — `src/services/` (ADR-0009)

Every caller — server actions, the public API in `/api`, the `/internal/*` route
handlers, server-component pages and `scripts/` — is a DRIVING ADAPTER, and reaches
Khipu's logic only through a Service. A Service is one module per feature; each of
its Operations takes `(ctx, input)`, `ctx = { scope, actor }`, and is declared with
`defineOperation`, which is the one place Permissions are checked, the transaction
opened, `dry_run` rolled back, `Idempotency-Key` honoured and the audit row written.
`revalidatePath`, `FormData` and status codes stay in the adapter.

The public API is spec-first: `api/openapi.yaml`, Zalando's guidelines, snake_case
on the wire, routed by the spec, `operationId` equal to the Operation's name. It
takes bearer tokens only — Personal Access Tokens first — and a token is always its
owner (ADR-0010).

**The migration is finished, and the guards are total.** No adapter reaches logic or
storage around a Service, and three tests keep it so:

- `src/services/__tests__/import-graph.test.ts` walks adapters BY CLASS — server
  actions (`actions.ts`, `*-actions.ts`), pages and layouts, every route handler under
  `src/app`, the API's handlers and every file under `scripts/` — so a feature added tomorrow is
  covered with no list to edit. An adapter may import `@/services/*`, the session, pure
  formatting and utilities, its views and components, and TYPES; nothing else. The
  only exits are named, with a reason, in `scripts/storage-tools.ts` (the tools that
  build, migrate and check the database, and the diagnostics that run on a COPY of it)
  and in `ADAPTER_EXEMPT` (`scripts/_scope.ts`, where a script names its Actor). An
  exemption whose file is gone, or that is not an adapter, fails.
- `src/api/__tests__/operation-parity.test.ts` also requires every exported server
  action to reach an Operation that an API handler serves, that is `sessionOnly` with
  its reason, or that is on `UI_ONLY` with one. A new Operation reachable from no
  caller is a decision somebody wrote down.
- Scripts that write name an Actor (`systemCtx`) and call an Operation, so what they
  change is audited as SYSTEM.

New work goes in the Service, never in an adapter. Do not add a file to a list to get
past a guard: if a guard refuses an import, the import is the thing to move.

### Where the layers sit

```
adapters ─┐
          ├─→ importer ─→ SQLite ─→ selectors ─→ views
providers ┘                   │        │
                              │        └─→ signals (deterministic)
                              │                  │
                              └── profile ───────┴─→ advice (LLM interprets)
```

The arrow that must never reverse: **nothing below `signals` may call a model,
and the model may never write a figure back.**

---

## Project structure

```
src/
  app/            Next routes and server actions, grouped by feature
    */actions.ts  "use server" — the only place mutations happen
  components/
    ui/           primitives and shared shapes, incl. data-table.tsx
    chrome/       frame, sidebar, app-bar, job-status — the frame, not the page
    charts/       the app's charts, on EvilCharts over Recharts; these own the rules
    evilcharts/   EvilCharts, vendored (MIT). Edits are listed in its README.md
    <feature>/    feature-scoped components
  views/          one per dashboard tab, presentational
  domain/         THE PORTS. Plain TypeScript interfaces and row types. It
                  imports nothing OUTSIDE ITSELF — no drizzle, no driver, no
                  `@/db`; its own four interface files, type-only, and that is
                  all. A relative path is resolved before it is judged, since
                  `../db/schema` is relative and is not within the layer.
                  `store.ts` is the repository set `Scope` carries. A Go
                  rewrite reads this directory and reimplements `storage/`
                  underneath it, which is what ADR-0004 buys; a storage type in
                  a signature is what would spend it.
                  `domain-has-no-storage.test.ts` is the check.
  storage/        THE ADAPTERS. One implementation per storage type.
    index.ts      which adapter, by a DYNAMIC `import()` keyed on
                  `DATABASE_ADAPTER` — a static import of both would put the
                  SQLite native module in the production image whatever the
                  configuration said. `adapter-boundaries.test.ts` walks the
                  static graph and refutes it.
    sqlite/       writes via the drizzle builder; reads from `sql/*.sql`
    postgres/     the same port, the other dialect, its own `sql/*.sql`
    */sql/        the read queries, raw, one file per dialect. They are FILES
                  because that is what `sqlc` can be pointed at; the cost is
                  the `outputFileTracingIncludes` entry in `next.config.ts`
  db/
    schema.ts     Drizzle. Read the comments — they carry the invariants
    schema.pg.ts  the same tables in Postgres. A COLUMN ADDED TO ONE GOES IN
                  BOTH; `schema-parity.ts` is the test that says which you
                  forgot, and `npm run schema:parity` prints it
    migrate.ts    the migration chain reader and the applier the TEST STORE
                  uses; golang-migrate is the applier in production
    sqlite-shape.ts  what a SQLite database actually is, read back out of it —
                  shared by `schema:check` and `migrations:check`
    queries.ts    the read model, returns FinanceData
    rollup.ts     month merging, and the coversSources logic
  lib/
    sources/      the import port + adapters
    prices/       the market-data port + Yahoo, openFIGI, ECB FX
    tax/          jurisdiction packs and marginal-rate estimation
    ai/           client, tasks, cached advice, deterministic validators
    signals.ts    deterministic findings, ranked. The overview's substance
    performance.ts TWR, XIRR, drawdown, reconciliation
    portfolio.ts  allocation, concentration, overlap, duplicates
    dividends.ts  payment history, cadence, forward calendar
    selectors.ts  cashflow doctrine, thresholds
    profile.ts    user settings; reads the DB
    preferences.ts pure type + defaults. MAY NOT import the DB
scripts/          CLI: seed, rules, import, backfill, prices, validate
  test-db.ts      builds the throwaway store, on EITHER adapter
  test-pg.ts      the suite against Postgres, one file per process. Leads its
                  output with the four buckets over the files that COULD reach a
                  database, because a bare pass count is not a coverage number
                  here — and the four have to sum to that denominator
  preview.ts      `npm run preview`; its environment is `preview-env.ts`, which
                  the Playwright web server spreads too
  pg-classify.ts  reads a file's `test-pg: sqlite-only because …` declaration
                  and the reason attached to it. Unit-tested in
                  `src/storage/__tests__/pg-classify.test.ts`, which also PINS
                  the set: each member is a hole in the parity suite
tests/            Playwright: smoke.spec.ts, screens.spec.ts
```

**`scope.store` IS THE ONLY WAY TO REACH A DATABASE**, and the SQLite driver is
reachable only from `src/storage/sqlite/`. The production install's
`--omit=optional`, the `test-pg: sqlite-only because …` header and clearing
inherited `DATABASE_*` variables in a test are each a rule with a history. Read
[`docs/agents/postgres.md`](docs/agents/postgres.md) § The adapter seam before
touching `src/storage/`, `src/db/`, the install, or a test that drives the real
`@/db`.

### The component tiers

Atomic design's ladder, as a LENS not a filing system. The folders are grouped
by domain and stay that way — colocation is what makes "adding a source is one
file plus a registry line" true, and a component's tier changes as it grows.
Use this to ask *is the thing I am about to write missing a layer?*, which is
the question that would have caught the page-contract mess a lot sooner.

| Tier | Where | Examples |
|---|---|---|
| Atoms | `ui/` | `button` `badge` `separator` `card` `tabs` `tone.ts` |
| Molecules | `ui/` | `stat` `hero` `callout` `empty` `filter-bar` `assist` |
| Organisms | `ui/`, `<feature>/` | `section` `data-table`, every domain component |
| Templates | `ui/page.tsx` | **`Page`** — the slot order every screen obeys |
| Pages | `views/`, `app/**/page.tsx` | the 11 routes |

**The template tier is the one that went missing**, and it cost a redesign:
atoms through organisms were all good, so eleven pages each hand-assembled
organisms in their own order. See "Every page opens with its figure" below.

**Two rules the lens does enforce.** `ui/` may not know about this application
— every file in it imports `lib/utils` and at most `lib/format`. The two that
reached into server actions were the chrome, and they now live in `chrome/`.
And feature folders may not import each other; today none do.

**`preferences.ts` may not import the database.** Client components read
preferences; importing them from `profile.ts` pulls `better-sqlite3` into the
browser bundle and the build fails with a bare `Can't resolve 'fs'` and no clue
why. Asserted by `frame.test.ts`, which greps the imports — the build is too slow
a loop for a rule this easy to break by accident.

### Navigation has exactly two levels, and both lists live in `lib/navigation.ts`

ADR-0030 is built. `NAV_GROUPS` is the section: `chrome/sidebar.tsx` draws group
headings over flat rows on every route, with no submenu. `SUB_NAVS` is the reading of
it: the section's layout draws a tab strip (`SectionTabs`) under the title, each tab
its own route (`/portfolio`, `/portfolio/returns`), the first being the bare route,
and a filter that means the same on every tab is a query parameter. A page that grows
long gets a `SUB_NAVS` entry rather than a control of its own, and a reading is never
a `?view=` or a `#hash` (old links redirect). A tab is a reading someone arrives
wanting, with its own figure; a switch that redraws the same data stays in its card.
Read [`docs/agents/navigation.md`](docs/agents/navigation.md) before adding
a route, a reading or a pager: it says why each rule exists and what to measure
afterwards, including the dynamic routes the page-contract loop does not walk.

---

## Traps

Specific, hard-won, and every one of them shipped a wrong number first.

### Broker data

- **Sell quantities are usually already signed negative.** Applying your own
  sign double-negates and turns every disposal into a purchase. This was found,
  documented in one adapter, and then *reintroduced in the next one*. Check the
  raw payload before signing anything.
- **Stock splits restate history.** A fill records the quantity as it stood. Sum
  raw quantities across a 10-for-1 and the position reads a tenth of its size.
- **Split events must be fetched over the FULL history**, never the incremental
  price window — a split is a fact about trades already recorded, so asking for
  the last five days returns nothing and silently leaves every past quantity
  wrong.
- **A partial export produces confidently wrong valuations.** A CSV whose range
  starts after the account did reconstructs a smaller position; a correct price
  times that quantity has nothing on screen to betray it.
- **Two endpoints returning "positions" are not interchangeable.** Different
  shapes, different currencies. Falling back between them silently produced
  nameless holdings.
- **Verify reconstructions against the broker's own figure.** `reconcilePositions()`
  exists for this and has caught three separate bugs. Everything downstream
  rests on those quantities.

### Market data

- **Yahoo `range=max` silently returns MONTHLY bars** while accepting and
  ignoring `interval=1d`. Use `period1`/`period2`. Asking for the most data and
  quietly getting the least is the trap.
- **ISIN search returns the wrong listing** — routinely a London line in USD or
  pence for a fund held on Xetra in euros. openFIGI gives exchange codes, so the
  home listing can be chosen deliberately.
- **London quotes in GBp — pence.** A bare number invites a 100× error.
- **`close` values the position; `adjClose` measures the investment.** Using raw
  closes for a distributing fund reports every dividend as a price fall.

### Persistence

- **SQLite resolves a bare column in `HAVING` to the source column, not the
  SELECT alias.** Repeat the expression — or give the grouping real column names,
  which is what the reporting queries do now and is the better fix. Postgres
  accepts no output alias in `HAVING` at all: `having amount > 0` is `column
  "amount" does not exist` when nothing shadows the name, and binds the ungrouped
  source column when something does.
- **`GROUP BY` prefers an INPUT column name to an output one, in BOTH dialects.**
  Worse than the `HAVING` trap because it is silent on SQLite: `GROUP BY bucket`
  over a `bucket` alias binds `categories.bucket`, merges two groups and labels
  the total from an arbitrary row. Postgres binds the same column and then
  REFUSES the statement over whatever else the expression reads. Project the
  derived columns in a CTE and group by their names; `monthly-spend.sql` is the
  pattern and `rollup-dialects.test.ts` is the row that proves it.
- **Upserts report `changes > 0` whether they inserted or updated.** Snapshot
  the existing keys first if you want to count new rows honestly. Postgres does
  have an answer — `xmax = 0` in the `RETURNING` clause, computed by the
  statement that did the work — so a port promises the ANSWER and each adapter
  reaches it its own way. Do not transliterate the snapshot.
- **`count(*)` and `sum` over an integer are `bigint` on Postgres, and `pg`
  returns a `bigint` as a STRING.** So the same read is `{ n: 41 }` from one
  adapter and `{ n: "41" }` from the other. Cast in the query (`::int`), not in a
  mapper: a mapper fixes the query it was written for and not the next one.
- **`is_internal = 0` is a hard error on Postgres**, not a slightly wrong answer:
  the column is `integer` on SQLite and a real `boolean` there, and `boolean =
  integer` has no operator. Every `integer(…, { mode: "boolean" })` column has
  this.
- **NULLs sort FIRST on SQLite and LAST on Postgres.** An `ORDER BY` over a
  nullable column returns the same rows in a different sequence, which is
  invisible until something compares two adapters row for row. `coalesce` the key.
- **An import must refresh the facts it owns.** Only updating one field on
  conflict freezes rows under an earlier, worse mapping forever.
- **Never seed an account for an institution that has a live connection.** Two
  rows for the same real account, keyed differently, double-count net worth —
  and the duplicate holds no transactions, which is exactly why nobody notices.
- **`@/db` opens `KHIPU_DB` at MODULE EVALUATION and keeps one connection.** So
  a script that repoints `KHIPU_DB` at a throwaway copy must not statically
  import anything that reaches the database — `./_scope` does, and a static
  import is hoisted above the assignment. `scripts/crypto-price-check.ts`
  acquired one while being tidied and synced prices into the live database
  twice before anyone looked. Nothing was lost, because a price sync only adds
  closes and revalues; the point is that it was neither intended nor noticed.
  Dynamic-import after the repoint, and assert the connection's filename —
  that script now refuses to run otherwise.

### Analysis

- **Collapse per-lot rows by date before measuring rhythm.** Brokers pay one
  distribution as several rows; the median gap becomes zero and everything looks
  monthly.
- **Median, not mean, for forecasting.** A settled backlog is one payment at 24×
  the normal size and a mean absorbs it.
- **Exclude closed positions from forward projections.**
- **Measure drawdown on the return index, never on value.** A portfolio taking
  monthly contributions can fall 30% while its balance rises.
- **XIRR by bisection, not Newton–Raphson.** Newton diverges on the irregular,
  sign-alternating flows a real portfolio produces, and a silently divergent
  rate is worse than a slow certain one.
- **Table totals belong to the FILTERED set, never the visible page.**

### Models

- **Derived analysis is memoised PER REQUEST in `src/lib/cache.ts`.** The
  overview took 1.9s while other routes took 30ms, because the same analyses
  ran three times per render and each walks two thousand days across a hundred
  instruments. Per-request dedupe brings it to 0.6s in production with flat
  memory.

  Do not "improve" this to a cross-request cache without measuring `next dev`
  memory over a hundred requests. A module-level Map keyed on a data
  fingerprint is correct in principle and made production twelve times faster —
  and it is a trap, because dev retains module instances across hot reloads and
  each retained copy holds its own multi-megabyte arrays.
- **`next dev` leaks about 30MB per request to `/` and starts at roughly 1.1GB.**
  This is Next's own behaviour, not application code: production on the same
  load is flat at 535MB, and the leak persists with every application cache
  removed. The dev script sets an 8GB heap so a working session survives. If you
  are measuring memory, measure production — and get the PID from
  `lsof -ti tcp:PORT`, because `ps` in a sandbox may return the npm wrapper and
  a suspiciously flat number.
- **Check `finish_reason` before complaining about missing content.** A
  reasoning model can spend the whole budget thinking and return `length` with
  an empty string, which reads as a network fault.
- **OpenRouter rejects a `models` array longer than three.**
- **Cache advice against a hash of its inputs.** Generating on page load is slow
  and bills the user for every glance; generating on a timer reproduces
  identical output from unchanged data. Mark it stale when the figures move —
  advice describing a closed position is worse than none.

### Environment

- **Never set `NODE_ENV` manually.** A stale `development` breaks `next build`
  with a baffling `useContext of null`.
- **A global gitignore with an unanchored `lib/`** (common in Python templates)
  silently drops all of `src/lib`. `.gitignore` re-includes it.
- **React 19 warns on a raw `<script>` inside a component** — it never executes
  on a client render. Use `next/script` with `beforeInteractive`.
- **`package.json`'s `overrides`, the `esbuild` alert dismissed as `not_used`,
  and the limits on Renovate's automerge are all deliberate.** Read
  [`docs/agents/dependencies.md`](docs/agents/dependencies.md) before changing a
  dependency, an override, `renovate.json5` or a security alert.

---


## Performance: three mistakes that have each cost a day

1. **A client-side poll is a route handler.** A server action's reply carries the
   re-rendered RSC payload of the page that called it, so polling one re-renders
   the dashboard every tick.
2. **Arm a timer outside the state updater.** StrictMode runs updaters twice, so a
   timer armed inside one doubles on every tick. `react-hazards.test.ts` checks it.
3. **Pair a mutation with `useRefresh()` on the client**, not `revalidatePath` in
   the action: every route is `force-dynamic`, so the call only makes the action's
   reply wait for a full re-render.

When a page feels slow, measure the PAGE, not the interaction: the Network tab
while nobody is doing anything.

## A page that mounts one panel must not await five

A reading chosen by URL hash is chosen in the browser, so a panel fetches what only
it shows when it mounts, through a route handler. A hint beside a panel heading has
to be right for every reading, so fix its read rather than defer it. Measure the
batch read that replaces a loop; the obvious one can be slower.

## A paginated table is paginated by the DATABASE

**If a table's row count grows with imported data, its pages come from SQL**: one
WHERE clause for both the count and the page, the filter in the URL, the server's
count on screen, the page clamped. `DataTable`'s `server` prop does this. Decide by
what makes ONE ROW, not by how big the table is today: transactions, months,
dividend payments and disposals grow with time; rules and holdings grow with
effort. A read model handed to every page is sized by its greediest caller, so it
takes a window.

The history, the measurements and the per-table audit behind these three sections
are in [`docs/agents/performance.md`](docs/agents/performance.md). Read it before
adding a poll, a deferred panel, a list, or a caller of the read model.

## Every page opens with its figure

**Building a screen? Read `docs/concepts/design.md` § The page contract first, and use
`Page`.** The slots are named and the order is fixed: hero → notices → stats →
assist → sections.

This is the same class of failure as the pagination rule above — invisible
locally, obvious across the app. `Hero`, `Stat`, `Section` and `Callout` all
existed and were all documented, and seven screens still opened seven different
ways, because nothing said what order to compose them in. Portfolio put seventy
words of caveat above its number; Subscriptions hand-rolled a 26px headline with
no label; Transactions had no figure at all and kept its name in the app bar.
Every one of those was locally reasonable, so no type, lint rule or per-page
test could see it.

What that costs, measured: the biggest figure on a page ranged 16–46px and
landed anywhere from y=81 to y=314. It is now 46px at y=109±4 on every page.

The short version:

- **`Page` is required, and it takes `hero` OR `title`** — a union, not two
  optional props. A route with a figure leads with a hero card. A route with no
  figure passes `title={<PageTitle>…</PageTitle>}` and gets **no card at all**,
  which is legal only if the route is on `TITLE_ROUTES` in
  `src/lib/page-contract.ts` (`/settings` and `/account`). The exemption used to
  read "Settings has no figure", was implemented as an EMPTY card — a bordered box
  containing the word already in the sidebar and again in the app bar — and became
  a list the day a second configuration route appeared. If it is unbuilt, `Stub`
  leads with its record count.
- **A caveat goes UNDER the figure it qualifies**, never above. Long ones get a
  `Callout` `title` so the claim stays and the reasoning folds.
- **One stat row, at most four tiles.** Columns are derived from the count.
- **AI is `Assist`**, once per page, below the numbers, and it must state what
  pressing it does to your data before you press it.
- **And an `Assist` that only OBSERVES does not belong on the page at all.** It
  goes on `/insights`, which is the one surface for narration. The slot stays for
  AI that WRITES — proposing a rule, a budget, a notice period, a valuation —
  because the object it edits is on the page. The rule said *where* for a year
  and never *how many*, and the app reached twenty AI surfaces across eight of
  seventeen routes with every one of them compliant.
  `docs/adr/0006-insights-is-the-one-observation-surface.md`.
- **A card is `Section`**, not a hand-rolled `Card`+`CardHeader`+`CardTitle`.
  There were twenty of those and they had already drifted apart on line height.

Enforced by `tests/smoke.spec.ts` § *the page contract*, which loops every route
and was mutation-tested both ways round — plus `pageContract` in
`src/views/__tests__/render.ts` per view, and a source guard in
`design-system.test.ts` asserting the routes that lead with a title EQUAL
`TITLE_ROUTES`. Three guards because no one of them can see the whole rule: the
markup cannot tell a route that reports nothing from a route whose figure was
forgotten.

**AND 160 WORDS ABOVE THE FOLD, ON EVERY ROUTE AND EVERY READING OF ONE.**
`WORD_BUDGET` and `aboveFold` in `tests/smoke.spec.ts` measure it, and `OVER_BUDGET`
names each route allowed more, with its measurement. Records (`data-record`) are not
counted, because their length is the reader's data, and the count waits for
`aria-busy` regions to finish loading. The reasoning is in `docs/concepts/design.md` § The word
budget binds every route.


## A FIGURE KHIPU WORKED OUT SAYS SO

**A balance is `reported` or `derived`, and the reader is told which.** Some Sources
state no balance — Trade Republic's export has no such column — and the read model
turned that missing snapshot into a `0`, so an account holding several thousand euros was
absent from net worth and looked empty. `lib/balances.ts` sums the account's own
rows instead, `db/queries.ts` and `lib/accounts.ts` both read that one function, and
every surface reporting the figure names its provenance: the row stamps what it was
summed from, and net worth names the accounts in a notice beside the total.

**It refuses far more often than it produces, and the refusals are the design.** A
sum over a history that starts mid-life is the movement over a window, which looks
exactly like a balance and is wrong by whatever was carried into it — strictly worse
than the dash it replaces. Four preconditions, each a way the figure could lie:
the adapter says its export is a ledger (`balances: "derives"`), the Source has
exactly one cash account to attribute it to, the account is not a credit card
(which opens on a purchase), and the earliest day's movement is money arriving.
That last one separates the two live cases correctly on the real database: Trade
Republic's first row is a deposit, Amex's is a purchase on a card years older than
any statement imported.

**Derived at read time, not stored.** `db/queries.ts` already argues this for loans
— "DERIVED, NOT READ", because the tables that stored them held each loan's ORIGINAL
principal and "every repayment ever made was invisible". A `balances` row would be a
second source of truth beside rows that already answer the question, and it would go
stale the moment a transaction was edited.

## A FIGURE THAT IS NOT THERE SAYS WHY

**A dash is not a figure.** `Stat` and `Hero` take either a `value` or a
`withheld` reason, and the type refuses a tile that has neither — because a
convention did not hold. Nine call sites had grown
`value={x !== undefined ? fmt(x) : "—"}`, and the money-weighted return printed
its dash under the caption *"annualised, counts when you paid in"*: a description
of the figure that was not there. A reader meeting one cannot tell a missing input
from a broken app, and no lint rule, type or build could see it.

**The reason names the condition, not the absence.** "needs money in and money out
— these flows all run one way" tells a reader whether to wait, import something,
or do nothing. "Unavailable" tells them what they already knew, and is asserted
against.

**It comes from whatever decided to withhold it.** Only the solver knows which of
three things stopped it, so `Performance.mwr` is a union — a rate or a reason,
never both, never neither — rather than two optional fields with a fallback string
for a case that cannot happen.

**Three answers are legitimate, and the third is the one to check for first:**

1. a reason rendered, through the withheld state;
2. an argument recorded, at the call site, marked `figure-audit: keeps its dash
   because …` — two property tiles are here, where a zero would read as "settled"
   on a figure that is merely in another currency;
3. **the figure was known all along.** A count of nothing is `0`, not a dash. The
   stub pages printed a mark for a figure the app had; "nothing yet" and "none"
   are different facts and only one of them is unknown.

Enforced twice, because neither check is sufficient alone.
`src/lib/__tests__/figure-audit.test.ts` reads the SOURCE, so it sees every call
site whatever the local data does — and it asserts its own reach first, after an
early version cut elements short at a `>` inside a prop and under-reported, then
bled past them on an apostrophe in a comment and blamed an innocent hero.
`tests/smoke.spec.ts` § *the page contract* reads the RENDERED page on every route,
which is the only place a tile's markup can be checked.


## Testing

```
npm run test:unit    65s    node:test over src/**/__tests__, on SQLite, no daemon
npm run test:pg      110s   the same files on Postgres, by hand. Needs `pg:up`
npm test             ~90s   Playwright smoke, against a production build
npm run screens      15s    the visual pass, opt-in
```

**`test:unit` is the loop and it stays SQLite-only.** ADR-0004 rejects Postgres
in CI deliberately, and the whole case for keeping two adapters is that this
command needs no daemon. `test:pg` is run by hand before pushing; CI never
runs it.

**Speed is a feature of a test suite.** This ran for nearly four minutes before
three things were fixed, and almost none of it was the tests:

- It ran against the DEV SERVER, which compiles each route on first request.
  It now builds once and runs against `next start` on its own port.
- Screenshots were in the default run — fourteen full-page captures for a
  review tool nobody looks at every time. Separate command now.
- `networkidle` waits 500ms of silence per navigation. The app is
  server-rendered; `domcontentloaded` is the honest signal.

Mobile runs only tests tagged `@responsive`. Re-running every assertion at a
second viewport doubles the suite to catch almost nothing that is not CSS.

Timeouts are deliberately short (15s per test). Against a compiled build,
anything slower is a hang rather than a slow page, and waiting thirty seconds
to be told so helps nobody.

**Read-only by default.** The only data available is the user's real finances,
so a suite that regenerates advice or rewrites rules would both cost money and
change what the app reports. Anything destructive is tagged `@mutates` and
excluded unless `RUN_MUTATING=1`.

**Assert structure, not figures.** The database changes on every sync. A test
asserting a specific net worth fails tomorrow for a reason that is not a bug.
Assert instead that the page renders, that ordering holds, that no placeholder
reaches the screen where a value belongs.

**`npm run screens` captures every surface** at 1440px and 412px in both themes,
into `tests/__screens__/` (gitignored — real balances). These are not
visual-regression tests; regression tells you a page changed, never whether it
is any good. They exist to be **looked at**, and page height alone has been the
most useful signal so far — it exposed a settings page 58,456px tall on mobile.

**Verifying a data change** means running it against the real database and
reconciling, not just typechecking. `npm run prices -- list`,
`reconcilePositions()`, and comparing a computed total against the broker's own
figure are the checks that have actually caught things.

---

## Conventions

### Comments

The codebase has a house style and it is load-bearing. Match it.

- **A block comment at the top of every non-trivial file**, explaining what the
  file is for and — more importantly — *why it is shaped that way*. Name the
  alternative that was rejected and the reason.
- **Inline comments at the point of subtlety**, naming the failure mode rather
  than restating the code. `// Repeat the expression: SQLite resolves a bare
  column in HAVING to the source column, not the alias.`
- **Record the bug next to the fix.** A rule without its reason gets deleted the
  first time it is inconvenient.
- Do not comment the obvious. Density should match the surrounding file.

### Commits

**The subject is a [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/).
The body explains the *reasoning*, not the diff** — what was wrong, why it was
wrong in a way that was hard to see, and what invariant the fix protects. Past
commits are the best examples. The two halves are not in competition: the prefix
is a machine-readable label on an argument, never a replacement for one.

    <type>(<optional scope>): <description>

    Why the old behaviour was wrong, and how it hid.

    Closes khipu-private#188

Enforced by `.githooks/commit-msg`, installed with `npm run hooks`. See
[Commits, releases and versions](#commits-releases-and-versions) for the types,
the breaking-change footer, and what any of it has to do with a release.

### Components are a design system, not a pile

**Before writing markup, look in `src/components/ui/`.** If a card, tile,
callout, badge or expandable row already exists, use it. If what you need is
nearly it, extend the primitive rather than forking a copy — a second
implementation drifts within two commits and then the app has two visual
languages.

The primitives, and what each is for:

| Primitive | Use for |
|---|---|
| `Stat`, `StatGrid` | any headline figure with a label, note and tone |
| `Section` | a card with an icon, title, description and header actions |
| `Callout` | inline warnings, notes and explanations |
| `ExpandableRow` | a summary line that opens to detail — signals, advice, findings |
| `DataTable` | any tabular data. Never hand-roll a `<table>` |
| `Empty` | the nothing-here state |
| `tone.ts` | the single mapping from semantic tone to colour |

Rules that keep it coherent:

- **Colour is chosen in one place.** `tone.ts` maps `pos | neg | warn | default`
  and severity to CSS variables. No component picks a colour literal.
- **Chart colours are fixed slots, never cycled.** A filter that changes the
  series count must not repaint the survivors.
- **A component owns its layout, the caller owns its content.** If a primitive
  needs a `variant` for every caller, it is the wrong primitive.
- **Feature components compose primitives.** `components/<feature>/` may not
  reimplement a card or a tile.

### Charts are EvilCharts on Recharts, drawn in the browser

**`components/charts/` is the only place a chart is built**, and each file there
wraps an EvilCharts component (`components/evilcharts/`, vendored) rather than
calling Recharts from a view. The wrapper is where the rules live, because the
library will happily break every one of them:

- **One axis.** Recharts accepts a second `<YAxis>`; no wrapper passes one. The
  non-negotiable is unchanged.
- **Colour arrives as a palette slot** through `ChartConfig` — `var(--chart-*)` or
  a `tone.ts` variable, the same in both themes because the variable already
  carries its dark value. Never a hex in a config.
- **The domain is ours.** `niceDomain` sets the range and the round ticks; a value
  line does not anchor at zero and a spend bar does.
- **A chart's figures exist without the drawing.** Recharts lays out client-side,
  so the server's markup holds no geometry and no labels. A chart that a reader or
  a test needs to read carries an `sr-only` list of what it shows — the Sankey's
  nodes, the ranked rows — and tests assert on that list or on the pure model
  (`charts/sankey-model.ts`), never on SVG coordinates.
- **Motion is EvilCharts'**, and it honours `prefers-reduced-motion` itself.

Decided in `docs/adr/0007-charts-are-evilcharts-on-recharts.md`, which replaced
the hand-drawn SVG and records what that cost.

### Code

- TypeScript strict. No `any` without a comment justifying it.
- Server actions in `app/*/actions.ts` are the only mutation path from the UI, and each
  is a thin call into a Service Operation — resolve the session, call, shape the reply,
  `revalidatePath` — never the place the work is written (ADR-0009; the guards under
  [The service layer](#the-service-layer--srcservices-adr-0009) enforce it) —
  **except the one background trigger**, `/internal/prices/refresh`, which writes
  because it starts a sync. It is a route handler rather than an action on purpose
  and the rule above is why it had to be: an action's reply carries the re-rendered
  RSC payload of the calling page, and this fires on EVERY page load, so as an
  action it would double the cost of every page load to ask a question that is
  usually answered "no". It takes no arguments, decides server-side whether
  anything is due (and also writes the day's health snapshot, ADR-0008, which
  rode the removed Source trigger's call), and is the only one. **A Source sync is never a background
  trigger** (ADR-0017): it starts when the reader presses Sync, because an
  Aggregator's rules about fetching while the reader is away would otherwise decide
  how the rest of the app behaves. A second trigger is a sign it wants to ride this
  endpoint's decision, not that the rule has stopped applying.
- Named constants over magic numbers, with a comment on where the number came
  from.
- Thresholds are **defaults, not laws** — read them from preferences and fall
  back to the default.

---

## Commits, releases and versions

Every commit subject is a Conventional Commit of at most 72 characters.
`.githooks/commit-msg` enforces it locally (`npm run hooks`), and CI checks each PR
title the same way, because a squash merge puts the title on `main`. A breaking
change is `!` before the colon plus a `BREAKING CHANGE:` footer. A PR carries one
release-note label: `enhancement`, `bug`, `performance`, `documentation`,
`dependencies` or `security`. A corrected figure is a PATCH, and it goes first in
the notes.

Read [`docs/agents/releases.md`](docs/agents/releases.md) before cutting a release
or choosing a version bump.

## Commands

```bash
npm run dev              # dev server; on :3000 it asks for an Auth0 login
npm run preview          # LOOK AT THE APP: production build, real data, no login,
                         # no automatic price or bank pulls. PORT=3300 for a 2nd
npm run build            # typecheck + production build
npm run db:push          # apply schema changes (drizzle-kit)
npm run seed:demo        # an EMPTY database filled with an invented household, through
                         # the Operations; refuses any database that has a user.
                         # KHIPU_DB=data/demo.db to keep it beside the real one
npm run migrations:generate   # rewrite the baseline SQL from both schemas
npm run migrations:generated  # are the committed migrations what the schemas produce?
npm run migrations:check      # apply the chain to an empty database, diff against schema.ts

npm run pg:up            # Postgres commands: docs/agents/postgres.md § Commands
npm test                 # playwright
npm run screens          # capture every surface for visual review
npm run lint             # oxlint

npm run prices           # refresh market data, incremental
npm run prices -- list   # what each instrument resolved to
npm run prices -- set <securityId> <symbol>
npm run crypto:check     # a coin, priced against the live exchange and a COPY
                         # of the real database. Confirms the two claims no
                         # fixture can: that a coin's closes have no weekend
                         # gaps, and that a reader's own coin actually prices.
npm run passkeys:update  # refresh the list that names each passkey's app, from the
                         # community AAGUID list. Refuses an empty (retired) or
                         # malformed list; read the diff before committing it
npm run verify:snapshot -- --source <db> --restore <db>
                         # a pg_dump restored beside its source: row counts and
                         # every sequence. Run it after any risky change
npm run backfill -- <sourceId>   # full history for one source; slow, rate-limited
npm run rules            # list rules
npm run rules -- apply   # re-run rules over all history
```

Environment: `KHIPU_DB`, `KHIPU_KEY`, `KHIPU_KEYFILE`. All optional; sensible
defaults under `data/`. The Postgres variables — `DATABASE_ADAPTER` and the
connection form under it — are in `.env.example`, including the block to paste
into `.env.local` to develop against `compose.yaml`. SQLite is still the
default and needs none of them.

`GET /internal/db`, `GET /ready` and `GET /live` are argued in
[`docs/agents/postgres.md`](docs/agents/postgres.md) § Health probes. `/live` never
touches the database.

---

## Schema changes: never against the real database

**`drizzle-kit push --force` deleted every transaction in the live database.**
Adding one nullable column with a default made SQLite recreate the table, the
rows were not carried across, and `--force` had suppressed the prompt that
says so. It printed "Changes applied" and exited 0. The loss was found much
later, by a UI test that happened to assert a table was on screen.

This is the worst thing that has happened to this project. The rules below are
not process for its own sake; each one would have prevented it.

**1. NEVER pass `--force` to a migration against `data/khipu.db`.** The
confirmation prompt is the last thing standing between a schema edit and a
table recreate. If a command needs `--force` to run unattended, it must run
against a throwaway copy, not the real thing.

**2. Prove every schema change on a copy first.** `VACUUM INTO` a scratch file,
point `KHIPU_DB` at it, migrate that, and check the row counts survived. Only
then touch the real database. A migration that has not been rehearsed is a
migration whose behaviour is unknown, whatever the diff looks like.

**3. Back up with `VACUUM INTO`, never `cp` — on SQLite. On Postgres it is
`pg_dump -Fc` from a container beside the app, restored into a FRESH database and
checked with `npm run verify:snapshot`** ([`docs/self-hosting/backups.md`](docs/self-hosting/backups.md); the image has no `pg_dump`, and `VACUUM INTO` does not exist
there). The reasoning below is the SQLite half. The database runs in WAL mode,
so `cp khipu.db` copies only what has been checkpointed and silently leaves
recent writes behind in `khipu.db-wal`. Three backups taken with `cp` during
the incident above were each several hundred rows short, and that was only
discovered while trying to restore from them. `VACUUM INTO 'path'` is
transactional, includes the WAL, and produces a compacted single file.

**4. Count the rows before and after, and restore if any table shrank.** (On Postgres,
`verify:snapshot` is this rule, plus every sequence.) Not
"check the app looks fine" — compare `SELECT COUNT(*)` per table,
programmatically. The failure mode is silent by nature: the command succeeds,
the schema is right, and the data is gone.

**5. Stop at the first sign and say so.** When something looks wrong with the
data, do not run another write hoping to fix it. Each further command can
overwrite the WAL that still holds the recoverable rows.

`npm run db:push` implements 1–4 in `scripts/db-push.ts`, for SQLite. Use it rather
than calling `drizzle-kit` directly — and read what it prints. The Postgres chain is
applied by golang-migrate in production and `npm run migrate:pg` locally.

**On the local Postgres from `compose.yaml`, just run the chain.** Applying the
committed migrations with `npm run migrate:pg` is routine there, with no snapshot
first: `npm test` serves the app from that database, so a release that adds a
migration cannot be verified until it is applied. The chain is the same one CI
builds every test store from, and a production snapshot can be taken later if one
is ever needed. This covers the committed chain only. A hand-written statement, a
bulk `UPDATE` or `DELETE`, or anything against the SQLite file in `data/` still
follows 1–5.

**6. A SCHEMA EDIT IS NOW TWO ARTIFACTS, and the second one is easy to forget.**
`src/db/schema.ts` and `src/db/schema.pg.ts` are the declarations;
`migrations/{sqlite,postgres}/` is the chain that builds a database from
nothing. The unit suite builds its store from the CHAIN — so a migration that
is broken or missing fails the suite, which is the whole reason it was moved
off `drizzle-kit push`. The reverse drift, a declaration that has moved ahead
of the chain, is what `migrations:check` catches: it applies the chain to an
empty database and diffs the result against the declaration, in both
directions.

Do not hand-write a baseline. `migrations:generate` derives both dialects from
the schemas, because transcribing 42 tables twice is where errors live and the
errors are the silent kind — a foreign key that lost its `ON DELETE SET NULL`
still creates and still passes a row count.

The same applies to any bulk `UPDATE` or `DELETE`: back up with `VACUUM INTO`,
run it as a `SELECT` first to see exactly which rows match, and report the
count that changed against the count you expected.

## Data safety

`data/` holds the SQLite database (the default adapter; under Postgres the history
is in the database server and `data/` does not hold it), the credential encryption
keyfile and any per-adapter session state. **All of it is gitignored and none of it may ever be
committed.** Before any commit, confirm no `.db`, `.keyfile`, `.env.local` or
adapter context file is staged.

Screenshots contain real balances and are gitignored for the same reason.

A `pg_dump` is the same file in another shape: every row, in the clear. Keep it off
shared storage and delete the temporary copy.

Do not put real figures, account names, IBANs or personal details in source
comments, commit messages, sample data or documentation — including this file.
"Found in testing" is enough; the amount is not needed to make the point.

Credentials are AES-256-GCM at rest, verified before saving, and never returned
to the browser — only a masked fingerprint. Note honestly what this does not
protect against: the key lives beside the database, so it defends against a
stray copy, not against someone who already has the home directory.

**Every table carries a `userId`, and every query must be scoped through
`Scope`.** See `docs/concepts/multi-tenancy.md`. This was retrofitted; the isolation test in
`src/lib/__tests__/isolation.test.ts` is the gate that keeps it true, and it
fails loudly if a query forgets. Credentials are scoped too.

---

## Reviewing a change, and when to stop

Moved to **[`docs/agents/reviewing.md`](docs/agents/reviewing.md)** — it applies
during review, not on every change. Carry these regardless: **a review that costs
more than the ticket has failed, even if every finding is real.** Send blockers and
file the rest; one round of fixes per review; take the split when offered; and
**verify a claim by breaking the thing it rests on.**

---

## Delegating work, and what a wide refactor costs

Moved to **[`docs/agents/delegation.md`](docs/agents/delegation.md)** — orchestration
lore that applies only when fanning out subagents on a wide refactor. In one line:
**the orchestrator researches, decides and reviews on Opus; subagents implement on
Sonnet; do not write a codemod for a mechanical sweep; and verify a claim before you
write it down, including in a commit message.**

The Postgres test-harness lore that used to sit here — the deleted ratchet and
the `npm run test:pg` cross-run flake (khipu-private#178) — is now in
**[`docs/agents/postgres.md`](docs/agents/postgres.md)**.

---

## Agent skills

### Issue tracker

GitHub Issues on `italolelis/khipu`, via the `gh` CLI. See
`docs/agents/issue-tracker.md`.

### Triage labels

The five canonical roles, each label string equal to its name. See
`docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` at the root, ADRs under `docs/adr/`. See
`docs/agents/domain.md`.

---

## Before you finish

- `npm run build` passes.
- `npm test` passes.
- For anything touching figures: run it against a COPY of the real data
  (`VACUUM INTO`) and check the result against a source of truth outside the
  app. Reading the real database is fine; writing to it to see what happens is
  not.
- For anything touching the UI: `npm run screens`, then actually look.
- Nothing from `data/` is staged.
- The reasoning is in the code, not only in the conversation.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
