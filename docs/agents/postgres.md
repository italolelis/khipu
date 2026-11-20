# Postgres test-harness lore

> Extracted verbatim from the repository root `AGENTS.md`, which keeps a
> one-line pointer here. Moved because it applies only in a specific
> situation, not on every change — keeping it out of the always-loaded
> `AGENTS.md` trims context without losing a word of the reasoning.

## The ratchet is gone, and the lesson it taught is not

`scripts/pg-pending.txt` and `npm run test:pg -- --write-pending` were deleted
by khipu-private#149, along with `scope.db` itself: with no SQLite query builder on `Scope`
there is no expected failure to ratchet, and a failure on Postgres is simply a
failure. **What the mechanism taught is worth carrying to the next one.**

A baseline regenerated from ONE run is not a verification step. A flaked file
written in as "expected to fail" did not merely fail that run — it could
permanently mark a PASSING file as pending and remove it from the coverage the
list existed to measure. Four branches in khipu-private#135's epic regenerated that file and
one of them recorded a claim it had not checked. khipu-private#178 made the flag refuse
itself: it wrote nothing when the run did not pass. **If you find yourself
adding a second expected-failure list, build the refusal in on the first day** —
and read the diff before accepting a write anyway, because a flake proven not to
recur is still evidence while a refusal silenced is not.

## `npm run test:pg` used to flake about one run in five (khipu-private#178)

Two symptoms travelled together: `date-format.test.ts` failing "unset means
the default" because it read a preference a DIFFERENT run had saved, and a
file erroring inside the Postgres driver mid-query. The rebuild itself was
never the cause — it is `spawnSync` and fully awaited before the first test
file starts, so one invocation cannot outrun its own migration chain.
**Two invocations can outrun EACH OTHER**, and reproducing that — two
`npm run test:pg` processes started moments apart against the same target —
reliably produced both symptoms: one run's `DROP SCHEMA public CASCADE` firing
while the other's files were mid-suite. Nothing coordinated two developers, or
one developer's forgotten background run, sharing `khipu_test`. The fix is a
session-level Postgres advisory lock on the target database, held for the
whole run: a second invocation that cannot get it refuses to start rather than
interleave. **A run that cannot prove it owns its database fails loudly
instead of proceeding on borrowed state.**

## The adapter seam

From `AGENTS.md` § Project structure.

**`scope.store` IS THE ONLY WAY TO REACH A DATABASE.** `Scope` carried a second
field until khipu-private#149 — `db`, the SQLite query builder, with 275 synchronous call
sites on it — and the two could not be swapped in one commit because no Postgres
driver for Node is synchronous, which is why ADR-0004 specifies an async sweep.
khipu-private#143 through khipu-private#148 moved the call sites a module at a time and khipu-private#149 deleted the
field.

**The SQLite driver is a devDependency and is reachable only from
`src/storage/sqlite/`.** The connection lives in `client.ts` there, behind the
dynamic `import()` in `src/storage/index.ts`, and that module refuses to load at
all under `DATABASE_ADAPTER=postgres`. So the boundary is a property of the
module graph rather than a convention: `adapter-boundaries.test.ts` walks it,
`scope-audit.test.ts` polices the seam, and a production install without the
driver is the proof.

**THE PRODUCTION INSTALL IS `npm ci --omit=dev --omit=optional`, AND THE SECOND
FLAG IS LOAD-BEARING.** `drizzle-orm` declares `better-sqlite3` as an optional
peer dependency, so npm marks it `devOptional` and `--omit=dev` on its own
installs it regardless — measured, not reasoned about. Moving the package to
`devDependencies` is therefore only half of ADR-0004's mechanism, and the half
that is silent when it fails: `serverExternalPackages` lists the driver, so an
image that still carries it can still load it, and every module-graph guard
goes on passing because the module graph is not what changed.
`adapter-boundaries.test.ts` § "THE DRIVER IS OMITTABLE" asserts the lockfile
marker instead of installing, and says which flag to change if drizzle ever
stops declaring the peer.

**A test that is about ONE adapter says so in its header**, with
`test-pg: sqlite-only because …` and a reason naming where the other adapter is
covered. `npm run test:pg` then does not run it. There are three such files and
`pg-classify.test.ts` pins the set with each member's named coverage, because
each is a hole in the parity suite. A file is the unit a declaration applies to:
if one assertion in a dual-adapter file is genuinely SQLite-only, move THAT
ASSERTION to a declared file rather than declaring the file around it.

**A test that drives the real `@/db` must clear the environment it did not set.**
`npm run test:pg` exports six `DATABASE_*` variables, and so does the shell of
anybody developing against a remote Postgres — `src/db/pg.ts` names that state
explicitly. `db-config.test.ts` inherited them and reported the
refuse-to-open-the-real-database guard as broken, which is the one guard that has
twice been all that stood between the unit suite and a real financial history.

## A port transaction is exclusive on SQLite, and a dry run cannot lose a job's writes (khipu-private#175, khipu-private#179, khipu-private#264)

`Store.transaction` is atomic on Postgres because the unit owns a pooled client.
SQLite has one synchronous connection shared by every store, so the adapter
(`src/storage/sqlite/serialise.ts`) makes it exclusive for the length of the
callback: any call through a store other than the unit's `tx` waits until it
commits or rolls back, reads included. Inside a callback, use the `tx` you were
handed; the outer store throws there rather than hanging, and on Postgres it
would have silently run outside the unit. A nested `tx.transaction()` is a
savepoint on both adapters, so a caught inner failure undoes its own writes.

**This is what closed khipu-private#264.** `dry_run` is the real write inside a transaction,
rolled back by throwing. Before the lock, a background job's write landing on the
shared SQLite connection while a dry run was open was rolled back with it, so a
dry run could erase a running sync's work. The decision is therefore NOT a
"preview refuses dry runs while a job runs" mechanism: the interleaving is
impossible, and `operation.test.ts` ("A DRY RUN CANNOT ROLL BACK A CONCURRENT
WRITE FROM A BACKGROUND JOB") proves it, as does the parity test beside the
store. The cost is that a job's write waits for an open unit, and a long
transaction therefore stalls jobs and requests on SQLite (the test store and
`npm run preview`); production is Postgres and does not wait. Code that bypasses
the port (`@/db` directly) is outside the lock.

Backing up and restoring a Postgres database is not here: see `docs/self-hosting/backups.md`, and prove a restore with `npm run verify:snapshot`.

## Commands

From `AGENTS.md` § Commands.

```bash
npm run pg:up            # the local development Postgres (docker compose, waits for healthy)
npm run migrate:pg       # apply migrations/postgres to it; -- --status just reads the version
npm run migrate:data     # move the SQLite history into it, ONCE. Refuses a populated
                         # target; the source is opened read-only. -- --dry-run shows
                         # the table order, -- --sequences repairs only the sequences
npm run verify:data      # per-table row counts across both databases, every sequence
                         # above every id ever issued, and all 67 foreign keys
                         # anti-joined. Runs standalone; -- --read-only takes no id
npm run test:pg          # THE WHOLE UNIT SUITE, against Postgres, one file per process.
                         # Needs a live server and FAILS without one — it does not skip.
                         # Rebuilds the store first by dropping the public schema, so it
                         # targets khipu_test by default and NEVER the compose database.
                         # Since khipu-private#149 every file is expected to pass; the three that
                         # declare themselves sqlite-only are named in the output. Exits
                         # non-zero on any failure or on a wrong-target refusal.
                         # Sets KHIPU_TEST_POSTGRES=1; a test run refuses to connect to
                         # Postgres without it, the way KHIPU_DB guards SQLite — and a
                         # target other than khipu_test must be named in BOTH variables:
                         #   KHIPU_TEST_POSTGRES=db DATABASE_NAME=db npm run test:pg
                         # Takes an advisory lock on the target for the whole run (khipu-private#178);
                         # a second invocation against the same target refuses to start
                         # rather than race the first one's rebuild.
npm run pg:down          # stop it. `docker compose down -v` also wipes the volume
```

## Health probes

From `AGENTS.md` § Commands.

`GET /internal/db` reports the adapter and the schema version the running app sees.
It names no host — see the comment in `src/app/internal/db/route.ts` for why it is
not behind auth.

**`GET /ready` is the second reader of `schema_migrations`, and the one that
ACTS on it.** It compares the applied version against `KHIPU_SCHEMA_VERSION`,
which `next.config.ts` stamps into the build from `migrations/postgres`, and
returns 503 with both numbers when they disagree in either direction — behind
means the migration job did not run, ahead means the app was rolled back
without reversing the schema. `GET /live` is the other probe and **must never
touch the database**: liveness decides whether the container is killed, so
wiring it to Postgres turns an outage into a restart loop that cannot fix it.
`src/lib/health.ts` argues both, `docs/self-hosting/deploy.md` is the operator's copy, and
`health.test.ts` guards the `/live` rule by reading the route's source — because
"add a database check to the liveness probe" is a reasonable-looking edit that
nothing else would catch.

Environment, for these two: `KHIPU_SCHEMA_VERSION` is set by the build and is
deliberately not an operator input — `env` inlines it, so it cannot be
overridden to silence a mismatch.
