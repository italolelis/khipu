# 4. Postgres is production and SQLite is the test store, so CI tests only the database production does not use

Date: 2026-09-12

Status: Accepted

## Context

Everything lives in one SQLite file. `README.md` says so as a feature, and it
has been one: `data/` moves as a folder, `VACUUM INTO` takes a snapshot before
every risky change — there is a drawer full of them in `data/` right now — and
the unit suite gets a throwaway database in about a second with no daemon
anywhere.

That ends because the app is going to run as a container under an orchestrator
(Docker Swarm, for example). A file on a
container's filesystem is not a place to keep a financial history.

Four facts about the code as it stands set the price of the move.

**The database layer is synchronous.** 275 `.all()` / `.get()` / `.run()` call
sites across `src/`, and not one of them is awaited — checked same-line and
multi-line. `better-sqlite3` is synchronous; every Postgres driver for Node is
not. This is the shape of 98 files, not an adapter detail.

**Roughly 90 queries reach past Drizzle entirely.** `scope.db.$client.prepare(...)`
— raw `better-sqlite3`, raw SQLite SQL — concentrated in `src/db/rollup.ts`,
`src/lib/performance.ts`, `src/lib/prices/sync.ts` and `src/lib/sources/importer.ts`,
but present as far up as `src/app/(dashboard)/transactions/page.tsx:54`, a React
Server Component. A port cannot wrap `$client`.

**Those queries are where the dialects actually differ.** `AGENTS.md:362` already
records that SQLite resolves a bare column in `HAVING` to the source column
rather than the SELECT alias, and `AGENTS.md:364` that upserts report
`changes > 0` whether they inserted or updated. Postgres agrees with neither.
The divergences are in the code that computes money.

**Drizzle has no dialect-agnostic layer.** It ships `sqlite-core` and `pg-core`
as separate dialects with separate table builders. A query written against
`sqliteTable` does not typecheck against `pgTable`. Supporting two databases
therefore means two schemas and two implementations, whatever the architecture
is called.

## Decision

**Postgres is production. SQLite is the test store. Both adapters are real.**
Postgres runs the deployed app and local development; SQLite runs the test
suite, where a file-per-run is the cheapest isolation that exists and where
`src/db/index.ts:32` already refuses to open the real database from a test
process.

**CI never tests Postgres, deliberately.** 50 of 143 test files touch the
database. They will all run against SQLite, which means the Postgres
repositories, schema and migrations have no automated coverage — the rejected
alternative was a container in the test loop, and it was judged too much
machinery for too little return at one user. Two checks were kept instead
because neither needs a running Postgres, and they are the whole of the safety
net: the schema parity test below, and the migration diff check below. A third,
`npm run test:pg` against the local compose Postgres, is run by hand.

This is the part a future reader will find surprising, so: it is not an
oversight. The gap is known, it is named, and it is bounded by exactly those
three things.

**Ports live in a new domain layer; implementations live in storage.** There was
no domain layer — `src/` was `app`, `components`, `db`, `lib`, `views`. Read and
write repositories get interfaces there and one implementation per storage type
beside each adapter.

**Read and write repositories are separate ports.** `rollup.ts` and
`performance.ts` are not repositories in any sense; they are reports over
six-table joins with FX and splits. Forcing them into a `TransactionRepository`
produces a method named `spendByCategoryByMonthWithSplitsAndFx`, which is the
abstraction saying it is the wrong shape. Entity repositories per aggregate for
writes, a reporting port for reads.

**The 90 read queries stay raw SQL, in `.sql` files, one per dialect. Write
repositories use the Drizzle query builder.** The split is by what is worth
porting. The read queries carry the domain knowledge — FX handling, split
allocation, the `HAVING` workaround, the allocation logic — and raw SQL pastes
straight into `sqlc` when the backend moves to Go. Drizzle builder code is the
least portable artifact in the system and a Go rewrite discards all of it; CRUD
is worth nothing to port and gets the convenience and the typechecking.
Placeholders differ (`?` versus `$1`), so it is two files per query regardless.

**The port is async-only, in one mechanical sweep.** All 275 sites gain `await`,
and the SQLite adapter becomes async too so the surface is uniform. Incremental
migration behind a facade was rejected: a half-async database layer means every
caller has to know which half it is in, and the compiler cannot tell them.

**Money stays a float.** 56 `real` columns become `double precision`, not
`numeric`. Money-as-float is a real defect and this is not the change that fixes
it: with a price history of that size and a rollup that is trusted, "the number
moved" is the only signal that the migration worked, and a simultaneous
rounding-behaviour change destroys that signal. `numeric` was also the worst of
the options on offer — `pg` returns it as a string, so the two adapters would
return different types for the same column, which is the one thing a port exists
to prevent.

**Two hand-maintained Drizzle schemas, with a parity test.** ~60 lines
asserting every table and column in one schema exists in the other with a
compatible type. It is pure static analysis of two TypeScript files, so it runs
in CI with no Postgres — which is why it is the check that closes the largest
part of the coverage gap. Codegen was rejected: parity is the only property that
matters, so test the property rather than generate the artifact.

**golang-migrate is the only applier. `drizzle-kit generate` is only a
generator.** Versioned migrations replace `drizzle-kit push`, which had never
produced a migration here — `drizzle/` held only `meta/_journal.json` and
`0000_snapshot.json` — and which once deleted every transaction in the live
database under `--force`. drizzle-kit generates the SQL, including the 42-table
baseline for both dialects, because hand-transcribing that twice is where
errors live. The files are then renamed to `{version}_{title}.up.sql`, the
`.down.sql` written by hand, and drizzle-kit's own state tracking abandoned:
golang-migrate's `schema_migrations` is the only record.

**The apply-from-empty diff check is what holds that together.** Two sources of
truth now describe the schema — `schema.ts`, which Drizzle needs for queries and
types, and the migration chain, which actually creates the tables. CI applies
the chain to an empty database, diffs the result against `schema.ts`, and fails
on any difference. Without it, nothing reconciles them.

**A ~40-line TypeScript applier runs migrations for the test store.**
golang-migrate's SQLite driver requires CGO, and putting Docker or a CGO
toolchain in the path of `npm run test:unit` would slow down the loop that runs
hundreds of times a day. The applier reads the same `.sql` files in version
order, one transaction each, tracking `schema_migrations` with the same shape,
failing hard on a dirty state. The format is ordered files and one version
table; the risk of two appliers disagreeing is bounded by the diff check above.

**`better-sqlite3` moves to `devDependencies`, and adapter selection is a
dynamic `import()`.** `next.config.ts` lists it in `serverExternalPackages`, so
it must be physically present to be used at all — which means excluding it from
the production image is sufficient to guarantee the SQLite adapter is
unreachable there.

> **Correction (khipu-private#149): `devDependencies` alone does not exclude it, and the
> install command carries the other half.** The production install is
> `npm ci --omit=dev --omit=optional`. `drizzle-orm` declares `better-sqlite3`
> as an *optional peer* dependency, so npm marks it `devOptional` in the
> lockfile — dev by one route, optional by another — and drops it only when both
> are omitted. `npm ci --omit=dev` into an empty directory installs it anyway,
> which was verified by running both and diffing `node_modules`. The paragraph
> above is still true about what exclusion *buys*; it was wrong that moving the
> package achieved it. Omitting optional packages is safe here: it additionally
> drops `sharp`/`@img` (nothing uses `next/image`), `pg-cloudflare` (a Workers
> runtime shim), Playwright and the `@types` packages. The guard is
> `adapter-boundaries.test.ts` § "THE DRIVER IS OMITTABLE", which reads the
> lockfile rather than installing, because a real `npm ci` cannot sit in
> `test:unit`. A static import of both adapters would defeat this. The
boundary is enforced by the module graph, which is the same argument
`src/db/index.ts` already makes for why it is not marked `server-only`. Requires
`output: "standalone"`, which is not currently set. *(khipu-private#150 set it — see the
correction under "Migrations run as a `replicated-job`" for what that exposed.)*

**`DATABASE_ADAPTER` selects the adapter, defaulting to `sqlite`.** "Provider"
was rejected as a name: the variable selects a dialect, a driver and a
repository set together, which is what "adapter" means here.
`DATABASE_DSN` is the only Postgres connection input; the decomposed form
(`DATABASE_HOST`, `_PORT`, `_NAME`, `_USERNAME`, `_PASSWORD`, `_PASSWORD_FILE`)
applies **only** when `DATABASE_DSN` is unset, and setting both is an error
rather than a precedence puzzle. `DATABASE_PASSWORD_FILE` wins over
`DATABASE_PASSWORD`, because that is how Swarm and Kubernetes inject secrets.
This mirrors `KHIPU_KEY`, which is env-or-keyfile and never merged.

**`KHIPU_DB` survives unchanged as the SQLite path.** Not for compatibility —
because `src/db/index.ts:32` keys the "refuse to open the real database from a
test run" guard off `NODE_TEST_CONTEXT && !process.env.KHIPU_DB`. Rename the
variable and the guard silently stops guarding, which is the failure that has
already put fixture rows in real finances twice. It can be renamed later, in a
change that rewrites the guard in the same diff.

**Migrations run as a `replicated-job`, not at app startup.** Docker Swarm has
had one-shot jobs since Engine 20.10 and the Compose deploy spec accepts
`deploy.mode: replicated-job` — "executes a defined number of tasks until a
completion state". The app image does not migrate; it **refuses to start** if
`schema_migrations` is behind the chain it ships with, so a deploy that skips
the job fails loudly instead of serving against an old schema.

> **Correction (khipu-private#150): it refuses to be READY, not to start, and the image
> ships no applier at all.** Two amendments from building it.
>
> The refusal is `GET /ready` returning 503 and naming both versions, not a
> process that exits. A process that exits crash-loops, and a crash-looping
> container tells an operator only that it is crash-looping — the reason is in
> a log that has already scrolled. Swarm holds an unhealthy task out of the
> routing mesh either way, so the loud failure is kept and the diagnosis
> outlives it. It also refuses in the other direction, which this ADR did not
> consider: a database AHEAD of the image is a rollback that left the schema in
> place, and the fix is to roll forward rather than to migrate. `GET /live` is
> separate and deliberately never touches the database. `docs/self-hosting/deploy.md` is the
> operator-facing version.
>
> And this repository builds ONE image, the app. golang-migrate is still the
> production applier but it is invoked from the orchestration repo against
> `migrations/postgres`, so nothing here ships a migration entrypoint — the
> image carries no database client binary, which is what "distroless" was for.
>
> `output: "standalone"` IS now set, and the sentence below that says it is not
> is what this corrects. Setting it exposed something this ADR gets wrong in
> spirit: the standalone tracer FOLLOWS the dynamic `import()` that selects an
> adapter, so it copied `better-sqlite3` and its native binary into the image
> despite khipu-private#149 making it a devDependency. "Excluding it from the production
> image is sufficient" is still true; "moving it to devDependencies excludes
> it" was never true for this artifact. `outputFileTracingExcludes` is what
> does it, and the Dockerfile fails the build if any `*.node` survives.

Note the trap:
if `docker stack deploy` on a given Docker version does not honour
`replicated-job`, the mode falls back to `replicated` and Swarm restarts the
migration container forever after each successful exit. Verify the mode lands
as a job before trusting it.

**`replicas: 1` is a correctness constraint, and it expires.** `src/lib/jobs.ts`
states its own dependency: *"THIS WORKS BECAUSE THE APP IS SELF-HOSTED... Khipu
runs as one long-lived Node process, so a promise left running after the
response is sent keeps running."* Two replicas break that three ways — both
accept the same sync, `JobBusy` reads and writes the `jobs` table with no lock
and races, and a rolling update kills in-flight work. Database-enforced claiming
(`SELECT ... FOR UPDATE SKIP LOCKED`, or an advisory lock) was rejected *for
now* because it has no SQLite equivalent, so it would create a behavioural
divergence that the parity test cannot see and CI cannot run.

**The constraint expires when job claiming is database-enforced, which is part
of the Go backend split.** It is not a capacity decision. Do not raise it
because the box has spare cores.

**The `allocations` view becomes an ordinary migration on Postgres.**
`syncAllocationsView` is called at connection time (`src/db/index.ts:80`) and
its whole design — a marker comment, detect-stale-and-replace — exists because
SQLite does not validate a view body at `CREATE VIEW`. Postgres does. That
machinery has no Postgres counterpart and must not be reachable from the
Postgres adapter; the view is declared in SQL and versioned like everything
else. Not materialized: the row counts involved are trivial, and a
materialized view adds a refresh to forget.

**`pg` with a pooled client, the pool owned by the port.** The `globalThis`
singleton in `src/db/index.ts` survives, because Next dev HMR re-evaluates
modules and a naive module-level pool leaks a fresh set of connections on every
save until Postgres refuses them. But the port owns the lifecycle, not
`src/db/index.ts`. `max: 10` is already generous at one user. None of the three
pragmas transfer: foreign keys are always enforced on Postgres, WAL is the
default, and `busy_timeout = 5000` maps onto `lock_timeout`/`statement_timeout`
with different semantics.

> Since ADR-0008 the schema has 43 tables and 26 sequences: `health_scores` was
> added by migration 3. The counts below are as this ADR was written.

**The data migration copies rows and advances all 25 sequences to the
`sqlite_sequence` value, not to `max(id)`.** 42 tables, 25 of them with
autoincrement integer primary keys and 7 with text ids. `sqlite_sequence` for
`transactions` sits well above the live row count — a large number of ids have
been consumed and discarded by re-imports and dedupes. Advancing to
the sequence value rather than the maximum live id costs nothing and keeps ids
monotonic forever, which fits a schema whose stated design is that re-imports
must never double-count.

Re-importing from source instead of copying rows was rejected outright: it would
mint a fresh id for every row and re-run every rule and enrichment, leaving no
way to
tell a migration bug from a re-derivation difference.

**Verification is `AGENTS.md:903` extended across two databases.** Per-table
`COUNT(*)` compared between SQLite and Postgres, plus an assertion that every
one of the 25 sequences is at or above `max(id)`. That script is the only thing
that will ever check the sequences: SQLite has no sequences at all, so a missed
one cannot fail in CI. It fails on the first insert into that table, in the
production.

## Consequences

**The Postgres repositories are only ever exercised by using the app.**
`AGENTS.md:903` explicitly rejects "check the app looks fine" as verification,
and for the production database that is now most of what there is. The schema
parity test, the migration diff check and `npm run test:pg` are the three things
standing in for a test suite. If a rollup ever disagrees with expectation on
Postgres, this is the first paragraph to re-read.

**Every dialect-sensitive query is written twice and only one copy is tested.**
Roughly 90 read queries, two `.sql` files each. The Postgres copy is verified by
`test:pg` when it is remembered and by nothing when it is not.

**Two 1991-line schemas drift by default.** The parity test catches shape
divergence. It cannot catch semantic divergence — the `HAVING` resolution
difference would pass it cleanly.

**One snapshot-before-risky-change practice has to be rebuilt before cutover,
not after.** `VACUUM INTO` and `cp data/` both die here, and a distroless image
has no `pg_dump` binary. The replacement runs from the orchestration repo. Until
it exists, there is no equivalent of the 22 files currently sitting in `data/`.

**`README.md:19`, `data/README.md` and the `docs/self-hosting/encryption.md` threat model all
become wrong at cutover, in the direction of over-claiming privacy.** "Everything
is in one SQLite file", "to move an installation, copy this whole folder", and a
threat model with no network database in it. Corrected in the same change as the
cutover, because a privacy claim that is quietly false is worse than one that
was never made.

**A port transaction is atomic on SQLite only because the adapter makes the
connection exclusive (khipu-private#175).** `Store.transaction` is async, and SQLite has one
synchronous connection shared by every store, so a `BEGIN` on it puts any other
statement that arrives between the callback's awaits inside the transaction —
committed with it, or, for a dry run that always rolls back, lost. Postgres does
not have this: each transaction holds its own pooled client. It is the same shape
of divergence as the job-claiming one below, and the schema parity test and
`test:pg` cannot see it, because both assert results and not interleavings. So
the SQLite adapter queues every call through a store other than the open
transaction's own `tx` — reads included — until it ends, and throws instead of
hanging when the callback reaches for the outer store. `store-parity.test.ts`
fires an outside write and read during an open transaction and asserts the write
survives the rollback and the read never sees the unit's rows. The residue: code
that reaches the connection around the port (`@/db` directly) is invisible to the
lock; the import-graph guard keeps adapters off it. Nested units are savepoints
on both adapters (khipu-private#179).

**The Go rewrite inherits two obligations from this ADR.** Database-enforced job
claiming, which is what lets `replicas` exceed 1. And the `.sql` files, which are
the reason the read queries were written the way they were — if they get rewritten
into a Go query builder, this decision bought nothing.

**If the SQLite adapter is ever the only thing keeping a test fast, delete it.**
The whole case for keeping two adapters is a sub-second test loop. The moment
that stops being true, the honest configuration is one adapter, and this ADR is
what says so.
