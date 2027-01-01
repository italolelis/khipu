import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { adapter } from "@/storage";
import { globalScope, scopeFor } from "@/lib/scope";
/* khipu-private#146 — the credential round trip goes through the module that seals the
   envelope, because that is where the boundary is. See the block at the bottom
   of this file. */
import { getCredentials, saveCredentials } from "@/lib/sources/credentials";

/* ---------------------------------------------------------------------------
   THE SAME ASSERTIONS, AGAINST WHICHEVER DATABASE IS CONFIGURED.

   This is the parity suite in miniature, and the shape every db-touching test
   file takes as khipu-private#143 through khipu-private#148 migrate it. ADR-0004: "The suite's value is
   that flipping one environment variable re-runs every existing assertion
   against a different database." Nothing in this file mentions SQLite or
   Postgres except to print which one answered — the fixtures are built through
   the port, the figures are asserted through the port, and the adapter arrives
   from `DATABASE_ADAPTER`.

       npm run test:unit          SQLite, and this is what CI runs
       npm run test:pg            Postgres, by hand, against the compose server

   IT DRIVES `Scope` AND NOTHING ELSE, which is the one behavioural seam khipu-private#135
   asks for: "Every database-touching test constructs a scope and drives
   top-level functions through it." `scope.db` is deliberately never touched
   here — it is a SQLite query builder and there is no Postgres counterpart for
   it, which is exactly why every file that still uses it fails on Postgres
   until its batch lands. `scripts/test-pg.ts` reports those as pending rather
   than as failures, and this file is the one that has to be genuinely green on
   both.

   IT ASSERTS FIGURES AND TYPES, NOT SQL. ADR-0004 is explicit that a good test
   here "does not assert which SQL was issued, which repository method was
   called, or how many queries ran — all three change when the adapters change,
   which is the whole point of the exercise."

   THE RUNTIME TYPE CHECKS ARE NOT BELT AND BRACES OVER `row-shapes.test.ts`.
   That file proves the two SCHEMA DECLARATIONS agree with the port, which the
   compiler can see. This one proves the DRIVERS do, which it cannot: `pg`
   returns `count(*)` as a string because a `bigint` does not fit a double, and
   a declaration cannot say so. Every `::int` in `src/storage/postgres/sql/` is
   here because this file would otherwise catch its absence, and on SQLite these
   assertions are nearly free.

   THE FIXTURES ARE PER-RUN AND UNIQUE, because the store is shared across the
   whole run on both adapters — `.tmp/test.db` is one file for all fifty test
   files and the Postgres schema is rebuilt once per run, not once per file. So
   every id here is a fresh UUID and every count is scoped to it. A test
   asserting "there are three accounts" would be asserting something about the
   other forty-nine files.
--------------------------------------------------------------------------- */

/** Two users, deliberately lopsided, which is `isolation.test.ts`'s shape. */
const OWNER = randomUUID();
const NEIGHBOUR = randomUUID();

const owner = scopeFor(OWNER);
const neighbour = scopeFor(NEIGHBOUR);

test(`the store answers, and it is the ${adapter} adapter answering`, async () => {
  /* THE ADAPTER IS NAMED IN THE OUTPUT BECAUSE A PARITY SUITE THAT RAN TWICE
     ON THE SAME DATABASE WOULD PASS TWICE AND PROVE HALF AS MUCH. This is the
     one assertion in the file that is about the harness rather than about the
     data: `npm run test:pg` sets `DATABASE_ADAPTER=postgres`, and if that were
     ever dropped from the command the whole suite would go green against
     SQLite while reporting that it had checked Postgres. */
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);

  await owner.store.users.ensure({ name: "Owner", email: "owner@example.test" });
  const user = await owner.store.users.current();
  assert.equal(user?.id, OWNER, "the scope's user row is the scope's user row");
  assert.equal(user?.name, "Owner");
  assert.equal(typeof user?.createdAt, "number", "created_at is seconds, as a number");
});

test("AND `Scope` NO LONGER EXPOSES A DATABASE CLIENT, which is khipu-private#149's whole claim", () => {
  /* THE ASSERTION INVERTED, AND THE HISTORY IS WORTH KEEPING. khipu-private#142's defining
     constraint was that both forms coexist — "`Scope` exposes the repository set
     and STILL exposes `db`, so no existing call site breaks" — because there are
     275 synchronous `.all()` / `.get()` / `.run()` call sites and no Postgres
     driver for Node is synchronous, so the two could never be swapped in one
     commit. khipu-private#143 through khipu-private#148 moved them a module at a time; this is the
     assertion that says they all arrived.

     IT IS A PROPERTY OF THE OBJECT AND NOT OF THE TYPE, deliberately. The
     compiler already refuses `scope.db`, and would go on refusing it if a
     `db` were put back at runtime by a spread, a proxy or a compatibility shim
     typed as something else — which is the shape this ticket exists to make
     impossible rather than merely inconvenient. */
  assert.ok(!("db" in owner), "a database client is back on Scope");
  assert.ok(!("db" in globalScope()), "a database client is back on GlobalScope");
  assert.ok("store" in owner, "`store` is not on Scope");
  assert.equal(typeof owner.userId, "string");
});

test("an account round-trips, with every field the right RUNTIME type", async () => {
  const created = await owner.store.accounts.create({
    name: "A current account",
    kind: "checking",
    currency: "EUR",
    interestRate: 1.75,
    institution: "Test Bank",
    externalId: "DE00TEST",
    note: null,
  });

  /* FIELD BY FIELD, AND THE THREE THAT MATTER ARE `interestRate`, `active` AND
     `id`. A float column is `real` on SQLite and `double precision` on
     Postgres, and ADR-0004 rests on both returning a number — it rejected
     `numeric` precisely because `pg` returns that as a STRING. `active` is
     `integer(…, { mode: "boolean" })` against a real `boolean`, which is the
     third of the four kinds of difference `schema.pg.ts` permits. And `id` is a
     text UUID minted by `$defaultFn` in the application rather than by the
     database, so it has to arrive identically from both. */
  assert.equal(typeof created.id, "string");
  assert.equal(created.userId, OWNER);
  assert.equal(created.name, "A current account");
  assert.equal(created.currency, "EUR");
  assert.equal(typeof created.interestRate, "number");
  assert.equal(created.interestRate, 1.75);
  assert.equal(typeof created.active, "boolean");
  assert.equal(created.active, true, "the schema default, not a 1");
  assert.equal(created.note, null);

  const found = await owner.store.accounts.find(created.id);
  assert.deepEqual(found, created, "what was written is what comes back");

  const renamed = await owner.store.accounts.update(created.id, { name: "Renamed" });
  assert.equal(renamed.name, "Renamed");
  assert.equal(renamed.interestRate, 1.75, "an update touches only what it was given");
});

test("A SCOPE SEES ONLY ITS OWN ROWS, which is the invariant the port must not weaken", async () => {
  /* THE REASON THIS TEST IS HERE AND NOT ONLY IN `isolation.test.ts`. The
     multi-tenancy boundary used to be "every query carries `WHERE user_id = ?`,
     and `scope-audit.test.ts` proves nobody can get a connection without a
     user". A repository moves that predicate INSIDE the adapter, where a caller
     can no longer see it — so the question stops being "did this call site
     remember" and becomes "does the adapter do it", which is a question only a
     test with two users can answer. Both adapters, or the port has made the
     boundary weaker than the thing it replaced. */
  await neighbour.store.users.ensure({ name: "Neighbour" });
  const theirs = await neighbour.store.accounts.create({ name: "Not yours" });

  const mine = await owner.store.accounts.list();
  assert.ok(mine.length > 0, "the owner has accounts");
  assert.ok(
    mine.every((account) => account.userId === OWNER),
    "another user's account came back from a scoped list",
  );
  assert.ok(
    !mine.some((account) => account.id === theirs.id),
    "the neighbour's account is in the owner's list",
  );

  assert.equal(
    await owner.store.accounts.find(theirs.id),
    undefined,
    "a scope found a row it does not own by asking for it by id",
  );

  await assert.rejects(
    () => owner.store.accounts.update(theirs.id, { name: "Mine now" }),
    /not yours/i,
    "updating another user's row by id should throw, not silently do nothing",
  );

  // And the neighbour's row is untouched by the attempt.
  assert.equal((await neighbour.store.accounts.find(theirs.id))?.name, "Not yours");

  /* AND A TRANSACTION CANNOT BE WRITTEN INTO SOMEBODY ELSE'S ACCOUNT, which
     this file did not assert until review found it open on BOTH adapters. It
     was invisible for the reason a parity suite is always blind to a shared
     defect: the two sides agreed, so nothing disagreed.

     A FOREIGN KEY IS NOT THIS CHECK. `transactions.account_id` says the account
     exists and nothing about whose it is, so the insert succeeded and wrote a
     row carrying THIS scope's `user_id` against THAT scope's account.

     THE UPSERT WAS THE WORSE HALF. `tx_account_external` is unique on
     `(account_id, external_id)` and deliberately excludes `user_id` — it is the
     importer's idempotency key — so an upsert naming another user's account and
     a matching external id did not fail on the key. It took the `DO UPDATE`
     branch and rewrote their row. */
  const intruding = {
    accountId: theirs.id,
    date: "2026-03-01",
    amount: -10,
    description: "Not mine to write",
    externalId: `intrude-${randomUUID()}`,
  };

  await assert.rejects(
    () => owner.store.transactions.create(intruding),
    /not yours/i,
    "a scope wrote a transaction into another user's account",
  );
  await assert.rejects(
    () => owner.store.transactions.upsert(intruding),
    /not yours/i,
    "a scope upserted a transaction into another user's account",
  );

  assert.deepEqual(
    await neighbour.store.transactions.list({ accountId: theirs.id }),
    [],
    "the neighbour's account holds a row it did not ask for",
  );
});

test("A RE-IMPORT CANNOT DOUBLE-COUNT, and the upsert says honestly which it did", async () => {
  /* THE ONE TEST IN THIS FILE THAT WOULD HAVE BEEN WRONG IF TRANSLITERATED.
     AGENTS.md § Traps → Persistence: "Upserts report `changes > 0` whether they
     inserted or updated." The SQLite adapter answers by snapshotting the key
     first; the Postgres adapter answers with `xmax = 0` in the RETURNING
     clause, because it has a system column for exactly this and SQLite does
     not. Two implementations, one answer — and asserting the ANSWER rather
     than either mechanism is what makes this file run on both. */
  const account = await owner.store.accounts.create({ name: "B import target" });
  const external = `stmt-${randomUUID()}`;

  const first = await owner.store.transactions.upsert({
    accountId: account.id,
    date: "2026-01-15",
    amount: -42.5,
    description: "Groceries",
    counterparty: "A shop",
    externalId: external,
  });

  assert.equal(first.inserted, true, "the first import of a row is an insert");
  assert.equal(typeof first.transaction.id, "number");
  assert.equal(first.transaction.amount, -42.5);
  assert.equal(typeof first.transaction.isInternal, "boolean");
  assert.equal(typeof first.transaction.importedAt, "number");
  assert.equal(first.transaction.quantity, null, "a cash movement has no quantity");

  /* A HUMAN CATEGORISES IT BETWEEN THE TWO IMPORTS, which is the state the
     `IMPORTER_OWNS` list exists to protect. khipu-private#146: "A re-import still refreshes
     the facts the importer owns" AND "Price enrichment is not overwritten by a
     re-import" — a conflict clause built from the incoming row satisfies the
     first and quietly breaks the second. */
  const categorised = await owner.store.transactions.upsert({
    accountId: account.id,
    date: "2026-01-15",
    amount: -42.5,
    description: "Groceries",
    counterparty: "A shop",
    externalId: external,
    // Deliberately omitted on the re-import, exactly as a statement would omit
    // it: the importer never knew about it.
  });
  assert.equal(categorised.inserted, false, "the second import of the same row is an update");
  assert.equal(categorised.transaction.id, first.transaction.id, "and it is the same row");

  // The description moved because the statement is where descriptions come from.
  const corrected = await owner.store.transactions.upsert({
    accountId: account.id,
    date: "2026-01-15",
    amount: -43.75,
    description: "Groceries, corrected",
    externalId: external,
  });
  assert.equal(corrected.inserted, false);
  assert.equal(corrected.transaction.amount, -43.75, "the importer owns the amount");
  assert.equal(corrected.transaction.description, "Groceries, corrected");

  const rows = await owner.store.transactions.list({ accountId: account.id });
  assert.equal(rows.length, 1, "three imports of one statement line produced one row");
});

test("the counters are NUMBERS on both adapters, which is where a bigint would show", async () => {
  /* `count(*)` IS `bigint` ON POSTGRES AND `pg` HANDS A `bigint` BACK AS A
     STRING. So without the `::int` in `src/storage/postgres/sql/counts.sql`
     this passes on SQLite, fails here on Postgres, and in between would have
     put `"3"` on a status bar that adds numbers up. ADR-0004 calls two adapters
     returning different types for the same column "the one thing a port exists
     to prevent" — this is the assertion that says so. */
  const counts = await owner.store.reports.counts();

  for (const [what, value] of Object.entries(counts)) {
    assert.equal(typeof value, "number", `${what} came back as a ${typeof value}`);
    assert.ok(Number.isInteger(value), `${what} is not a whole number: ${value}`);
  }

  assert.equal(counts.transactions, 1, "one transaction, after three imports of it");
  assert.ok(counts.accounts >= 2, "the owner has at least the two accounts above");
  assert.equal(counts.periods, 0, "nothing here reconstructs a period");

  const theirs = await neighbour.store.reports.counts();
  assert.equal(theirs.transactions, 0, "the neighbour imported nothing");
  assert.equal(theirs.accounts, 1);
});

test("A LEFT JOIN WITH A GROUP BY AGREES ACROSS THE DIALECTS, figures and types", async () => {
  /* THE READ THAT ACTUALLY EXERCISES THE DIVERGENCE. SQLite permits a bare
     ungrouped column in a select list and Postgres rejects the statement; the
     related trap AGENTS.md records — SQLite resolving a bare column in `HAVING`
     to the source column rather than the SELECT alias — is the same
     permissiveness one clause further on. khipu-private#143 has to re-derive every grouping
     query against Postgres rather than transliterate it, and this is the
     smallest version of that query, asserted on both. */
  const totals = await owner.store.reports.accountTotals();

  // Ordered by name. "A current account" was renamed to "Renamed" above, so it
  // sorts after "B import target" — which is the cheapest way to assert that
  // the ordering comes from the query and not from insertion order.
  assert.deepEqual(totals.map((t) => t.name), ["B import target", "Renamed"]);

  for (const row of totals) {
    assert.equal(typeof row.transactions, "number", "a count arrived as a string");
    assert.equal(typeof row.total, "number", "a sum arrived as a string");
    assert.equal(typeof row.currency, "string", "a total with no currency means nothing");
  }

  const empty = totals.find((t) => t.name === "Renamed")!;
  assert.equal(empty.transactions, 0, "an account with no transactions is IN the answer");
  assert.equal(
    empty.total,
    0,
    "and its total is 0 rather than null — `sum` over no rows is null, which is "
    + "a figure missing from a screen rather than an error anybody sees",
  );

  const used = totals.find((t) => t.name === "B import target")!;
  assert.equal(used.transactions, 1);
  assert.equal(used.total, -43.75, "the corrected amount, summed");

  assert.deepEqual(
    await neighbour.store.reports.accountTotals(),
    [{ accountId: (await neighbour.store.accounts.list())[0]!.id,
      name: "Not yours", currency: "EUR", transactions: 0, total: 0 }],
    "and the report is scoped too",
  );
});

test("SPLITTING A PAYMENT IS ONE TRANSACTION, three writes, on both adapters", async () => {
  /* THE WRITE khipu-private#143 MOVED THAT `splits.test.ts` CANNOT YET COVER HERE. That file
     builds its fixtures with `scope.db` and so waits for its batch, which would
     have left `splits.replace` exercised on SQLite and on nothing else — and the
     two adapters spell it genuinely differently: a synchronous
     `db.transaction()` with an insert per part there, `tx.transaction` on the
     client already checked out with one multi-row insert here. ADR-0004 names
     exactly this as the standing risk: "the Postgres repositories are only ever
     exercised by using the app".

     THE THREE WRITES HAVE TO LAND TOGETHER, which is why they are one method
     and not three. Deleting the old parts, inserting the new ones and clearing
     the parent's own category are one unit: land the delete and lose the insert
     and the transaction has NO allocations with its category already null, so it
     drops out of every category total silently — by exactly the amount somebody
     cared enough about to split. `src/domain/splits.ts` argues the shape and
     `src/db/allocations.ts` keeps the rules above it.

     THE RULES ARE NOT TESTED HERE, deliberately. Whether a set of parts sums to
     the parent is identical on both adapters and belongs to `splits.test.ts`;
     what is adapter-specific is the write, and that is all this asserts. */
  const account = await owner.store.accounts.create({ name: "C split target" });
  const filed = await owner.store.categories.create({
    name: "Parity filed", slug: `parity-filed-${randomUUID()}`, bucket: "variable",
  });

  const parent = await owner.store.transactions.create({
    accountId: account.id, date: "2026-03-02", amount: -1_400, currency: "EUR",
    description: "One invoice, two purposes", externalId: `split-${randomUUID()}`,
    categoryId: filed.id,
  });

  assert.deepEqual(await owner.store.splits.list(parent.id), [],
    "an unsplit transaction has no parts, rather than one part that is itself");

  await owner.store.splits.replace(parent.id, [
    { categoryId: filed.id, amount: -400 },
    { categoryId: null, amount: -1_000 },
  ]);

  const parts = await owner.store.splits.list(parent.id);
  assert.equal(parts.length, 2, "the parts were not written, or were written twice");
  assert.deepEqual(parts.map((p) => p.amount), [-400, -1_000],
    "oldest first, which is the order the port promises and two adapters have to agree on");
  assert.equal(parts[0]!.categoryId, filed.id);
  assert.equal(parts[1]!.categoryId, null, "an unfiled part is null and not a guess");
  assert.equal(parts[0]!.userId, OWNER, "the scope's id is on the row, not the caller's word for it");
  assert.equal(typeof parts[0]!.id, "number");
  assert.equal(typeof parts[0]!.amount, "number", "a float column arrives as a number from both");

  /* THE THIRD WRITE, WHICH IS THE ONE A LOOSE IMPLEMENTATION FORGETS. The
     parent's own category stops meaning anything once the allocations carry
     one; left in place it is a second answer to the same question, and the
     transactions list shows a category the totals no longer use. */
  assert.equal(
    (await owner.store.transactions.find(parent.id))?.categoryId, null,
    "the parent kept its category, which is now a second answer the totals ignore",
  );

  /* AND THE UNDO. An empty list removes the parts and the transaction goes back
     to being its own single allocation. It deliberately does NOT restore the
     category — nothing recorded what it was, and inventing a plausible answer is
     how a figure moves without being asked. */
  await owner.store.splits.replace(parent.id, []);
  assert.deepEqual(await owner.store.splits.list(parent.id), []);
  assert.equal(
    (await owner.store.transactions.find(parent.id))?.categoryId, null,
    "clearing the parts put a category back that nothing had recorded",
  );
});

test("…and it cannot reach another scope's transaction", async () => {
  /* THE SAME HOLE `requireOwnedAccount` EXISTS FOR, one table along. A
     transaction id from a form is an id somebody typed, and a `WHERE id = ?`
     with no second predicate would let one user divide another's payment —
     rejected rather than silently doing nothing, for `src/lib/scope.ts`'s
     reason: a no-op on somebody else's row looks exactly like an edit that did
     not stick. Asserted on both adapters because the guard is written twice,
     once per adapter, and runs at a different point in each. */
  const account = await owner.store.accounts.create({ name: "D not theirs" });
  const mine = await owner.store.transactions.create({
    accountId: account.id, date: "2026-03-03", amount: -100, currency: "EUR",
    description: "Mine", externalId: `split-theirs-${randomUUID()}`,
  });

  await assert.rejects(
    () => neighbour.store.splits.replace(mine.id, [
      { categoryId: null, amount: -60 }, { categoryId: null, amount: -40 },
    ]),
    /Not found, or not yours/,
    "one scope divided another scope's payment",
  );
  assert.deepEqual(await owner.store.splits.list(mine.id), [],
    "and nothing was written before it refused");
});

test("A SHARED RATE IS UPSERTED AND NOT IGNORED, on the port with no identity", async () => {
  /* THE GLOBAL STORE, WHICH khipu-private#143 HAD TO INVENT AND WHICH HAS NO USER IN IT.
     `src/domain/global.ts` argues why it is a separate port rather than more
     fields on `Store`: a repository hanging off a store built for a user id
     invites `WHERE user_id = ?` on a table that has no such column. Reached
     through `globalScope()` here rather than through `owner.shared`, because
     that is the signature that says "this data belongs to nobody" and it is the
     one worth exercising.

     AND THE CONFLICT PATH IS THE POINT. `FxWrites.record` claims to REPLACE a
     rate already held for the same `(quote, date)` — `fetchFx` re-requests the
     last few days on every sync precisely because a published rate can be
     revised, so `DO NOTHING` would freeze the first answer for ever. That is the
     same trap AGENTS.md records for the importer, one table along, and the two
     adapters spell it differently: a loop of single-row upserts inside one
     transaction on SQLite, one multi-row statement with `excluded.rate` here.
     Neither spelling is checked by a write that never conflicts, so this writes
     twice.

     A CODE NO OTHER SUITE HAS CLAIMED, AND A DATE FAR OUT. `fx_rates` is shared
     across the whole run, so a quote two files both plant is a rate whichever
     ran first silently wins — the failure `rollup-currency.test.ts` names in its
     header. */
  const unscoped = globalScope();
  const quote = "XDR";
  const date = "2039-11-30";

  await unscoped.shared.fx.record([{ quote, date, rate: 2 }]);
  await unscoped.shared.fx.record([{ quote, date, rate: 3 }]);

  /* READ BACK BOTH WAYS, WHICH IS THE POINT OF DOING IT TWICE. The direct read
     is the one khipu-private#174 added to this port; the conversion in `monthly-spend.sql`
     is where the rate is actually SPENT, and it is a different code path in a
     different dialect file. A rate the port can read and the query cannot see
     would pass a single-sided assertion, and the whole reason the query is
     written twice is that the two halves can diverge. */
  const published = await unscoped.shared.fx.rates();
  const stored = published.filter((r) => r.quote === quote && r.date === date);
  assert.equal(stored.length, 1, "the upsert left two rows for one (quote, date)");
  assert.equal(stored[0]!.rate, 3, "the read returned the replaced rate, not the current one");
  assert.equal(typeof stored[0]!.rate, "number",
    "a float8 arrived as something other than a number, which is where a numeric would show");

  const quotes = await unscoped.shared.fx.quotes();
  assert.ok(quotes.includes(quote),
    "a currency with a stored rate is not reported as convertible");
  assert.ok(!quotes.includes("EUR"),
    "EUR is the pivot and is never stored, so it must not come back as a quote — "
    + "`convertibleCurrencies` adds it, and a duplicate here would hide its absence");

  /* AND THEN THROUGH THE ROLLUP: 100 units at 3 to the euro is 33.33, and at 2
     it would be 50. */
  const account = await owner.store.accounts.create({
    name: "An XDR wallet", currency: quote, institution: "parity",
  });
  await owner.store.transactions.create({
    accountId: account.id, date: "2039-12-01", amount: -100, currency: quote,
    description: "parity-fx", externalId: `parity-fx-${randomUUID()}`,
  });

  const spend = await owner.store.reports.monthlySpend("EUR", []);
  const line = spend.find((r) => r.month === "2039-12" && r.institution === "parity");

  assert.ok(line, "the XDR payment did not reach the spending report at all");
  assert.equal(line.unconverted, 0, "the rate was not found, so the row converted to nothing");
  assert.equal(
    Math.round((line.amount ?? 0) * 100) / 100, 33.33,
    "the second write did not replace the first rate — an upsert that ignores its "
    + "conflict freezes a revised rate for ever",
  );
});

test("THE PROFILE ROW IS ONE READ, and the base currency comes out of it", async () => {
  /* THE TWO STATES ARE DIFFERENT AND THE PORT HAS TO TELL THEM APART. khipu-private#174
     deleted `reports.baseCurrency()`, which wrapped the column in a `coalesce`
     so no caller could need to know the default. `meta.read()` deliberately
     does not: "never saved" and "saved, with everything at its default" render
     differently on the settings page, and a synthesised row makes them
     identical. `src/lib/profile.ts` owns the default and this asserts that it
     is the only thing that does.

     A SCOPE OF ITS OWN, because `owner` and `neighbour` are shared with every
     test above and one of them saving a profile would change what the others
     read. */
  const fresh = scopeFor(randomUUID());
  await fresh.store.users.ensure({ name: "Unsaved" });

  assert.equal(await fresh.store.meta.read(), undefined,
    "a user who has never opened Settings has no meta row, and the port must say so "
    + "rather than inventing one");

  const saved = await fresh.store.meta.save({ currency: "CHF", residence: "CH" });
  assert.equal(saved.currency, "CHF", "the upsert did not create the row on first save");
  assert.equal(saved.userId, fresh.userId, "the row was written against the wrong user");
  assert.equal(saved.occupation, null, "nothing was sent, so nothing should be stored");
  assert.equal(saved.preferences, null,
    "the JSON columns are unparsed strings on this port — `src/domain/meta.ts` says why");

  /* THE SECOND SAVE IS AN UPDATE, AND IT MUST NOT RESET WHAT IT WAS NOT SENT.
     A patch is a patch on both adapters: an upsert whose DO UPDATE set every
     column would silently clear the residence a reader entered once, which is
     the kind of loss nothing on screen would report. */
  const again = await fresh.store.meta.save({ occupation: "Nurse" });
  assert.equal(again.residence, "CH", "the second save cleared a column it was not given");
  assert.equal(again.currency, "CHF", "the second save cleared a column it was not given");
  assert.equal(again.occupation, "Nurse");

  /* AND THE ACCOUNT CURRENCIES ARE DISTINCT AND SCOPED. Two accounts in one
     currency is one entry, and the neighbour's currency is not in the answer —
     the second half is the isolation invariant, on a read that had no test
     until this one. */
  await fresh.store.accounts.create({ name: "a", currency: "CHF" });
  await fresh.store.accounts.create({ name: "b", currency: "CHF" });
  await fresh.store.accounts.create({ name: "c", currency: "NOK" });

  const used = await fresh.store.reports.accountCurrencies();
  assert.deepEqual([...used].sort(), ["CHF", "NOK"],
    "the read is not DISTINCT, or it is not scoped to this user");

  for (const account of await fresh.store.accounts.list()) {
    await fresh.store.accounts.remove(account.id);
  }
});

/* ===========================================================================
   khipu-private#146 — THE UNIT OF WORK, THE SNAPSHOT, AND THE CIPHERTEXT.

   Four properties the import and price paths rest on, asserted here because
   they are the ones where the two adapters do genuinely different things and
   ADR-0004 says the parity suite is the only thing that can see the difference.
=========================================================================== */

test("A TRANSACTION'S OWN WRITES ARE VISIBLE TO ITS OWN READS, on both adapters", async () => {
  /* THE ASSERTION THAT WOULD HAVE CAUGHT A DRY RUN ANSWERING FROM THE WRONG
     SNAPSHOT, which is the shape of bug this method was introduced with.

     `postgresReporting` used to go through `withPostgresClient`, which checks
     out its OWN pooled client. A read issued through it inside an open
     transaction is therefore on a different backend, and under read-committed
     cannot see that transaction's uncommitted rows. On SQLite the one shared
     connection sees everything. So `planImport` — which writes and then READS
     the depot back to compute what changed — would have returned the depot as
     it stood BEFORE the import on Postgres and after it on SQLite, with both
     adapters looking like they worked.

     IT IS ASSERTED THROUGH `tx.reports` AND NOT ONLY THROUGH A REPOSITORY,
     because the repositories and the read side reach the database by different
     routes: one through Drizzle bound to a client, the other through raw SQL.
     Binding one and not the other is the mistake this is about. */
  const account = await owner.store.accounts.create({ name: "E unit of work" });
  const external = `uow-${randomUUID()}`;

  await owner.store.transaction(async (tx) => {
    await tx.transactions.upsert({
      accountId: account.id, date: "2041-01-01", amount: -11, currency: "EUR",
      description: "written inside", externalId: external,
    });

    const mine = await tx.transactions.list({ accountId: account.id });
    assert.equal(mine.length, 1, "a repository read could not see its own transaction's write");

    const totals = (await tx.reports.accountTotals())
      .find((a) => a.accountId === account.id);
    assert.equal(
      totals?.transactions, 1,
      "the READ SIDE could not see the transaction's own write — on Postgres that means "
      + "the report took its own pooled client, so a dry run computes its plan from the "
      + "state before the import it just performed",
    );
    assert.equal(totals?.total, -11);
  });

  // And it committed, because nothing threw.
  assert.equal((await owner.store.transactions.list({ accountId: account.id })).length, 1);
});

test("A THROW INSIDE ONE UNWINDS EVERYTHING BEFORE IT, not just the last statement", async () => {
  /* `planImport`'S WHOLE CORRECTNESS, REDUCED TO ONE ASSERTION. It performs the
     real import and throws to unwind it, so a rollback that only undid the last
     statement would make the preview an import that looked like a preview.

     THREE WRITES ACROSS THREE TABLES, because the failure mode is partial: an
     account, a transaction in it, and a position. All three have to be gone. */
  const marker = `rollback-${randomUUID()}`;
  const unwind = Symbol("deliberate");

  await assert.rejects(
    () => owner.store.transaction(async (tx) => {
      const account = await tx.accounts.create({ name: marker });
      await tx.transactions.upsert({
        accountId: account.id, date: "2041-02-02", amount: -22, currency: "EUR",
        description: "should not survive", externalId: `${marker}-tx`,
      });
      await tx.holdings.replace([account.id], [{
        accountId: account.id, name: marker, value: 100, shares: 1,
      }]);
      throw unwind;
    }),
    (e: unknown) => e === unwind,
    "the transaction swallowed the error instead of propagating it",
  );

  assert.equal(
    (await owner.store.accounts.list()).find((a) => a.name === marker),
    undefined,
    "the account written before the throw survived the rollback",
  );
  assert.equal(
    (await owner.store.holdings.list()).find((h) => h.name === marker),
    undefined,
    "the position written before the throw survived the rollback",
  );
  assert.ok(
    !(await owner.store.transactions.list()).some((t) => t.externalId === `${marker}-tx`),
    "the transaction written before the throw survived the rollback",
  );
});

test("A NESTED UNIT IS A SAVEPOINT: its failure undoes ITS writes and the outer's survive", async () => {
  /* khipu-private#179. THE ASSERTION khipu-private#145 WROTE AND khipu-private#146 REVERSED, now in the direction the
     issue argues. An inner unit that throws, whose error the caller catches,
     used to leave its writes in the enclosing transaction; a savepoint undoes
     them. The outer unit's own writes, before and after, must survive.

     AND IT MUST NOT HANG: on SQLite the outer unit holds the connection
     exclusively, so a nested call that queued behind it would wait on a lock
     its own caller holds. A hung suite reads as a slow one. */
  const marker = `savepoint-${randomUUID()}`;
  const swallowed = Symbol("inner failure");

  await owner.store.transaction(async (outer) => {
    const before = await outer.accounts.create({ name: `${marker}-before` });
    await assert.rejects(
      () => outer.transaction(async (inner) => {
        await inner.accounts.create({ name: `${marker}-inner` });
        // Visible to the OUTER store's reads, because it is one backend.
        assert.ok(
          (await outer.accounts.list()).some((a) => a.name === `${marker}-inner`),
          "the nested call opened a second transaction the outer one cannot see into",
        );
        throw swallowed;
      }),
      (e: unknown) => e === swallowed,
    );
    await outer.accounts.create({ name: `${marker}-after` });
    assert.ok(before.id);
  });

  const names = (await owner.store.accounts.list()).map((a) => a.name);
  assert.ok(!names.includes(`${marker}-inner`),
    "the failed nested unit's write survived: nesting ran inline instead of as a savepoint");
  assert.ok(names.includes(`${marker}-before`), "the outer unit lost a write made before the nested one");
  assert.ok(names.includes(`${marker}-after`), "the outer unit lost a write made after the nested one failed");
});

test("A NESTED UNIT THAT SUCCEEDS IS UNWOUND BY AN OUTER FAILURE", async () => {
  /* The other direction of khipu-private#179: a savepoint that was RELEASED belongs to the
     enclosing transaction, so the enclosing rollback takes it too. Three
     levels, because a per-depth name that two units share would release the
     wrong one. */
  const marker = `nested-${randomUUID()}`;
  const unwind = Symbol("deliberate");

  await assert.rejects(
    () => owner.store.transaction(async (outer) => {
      await outer.accounts.create({ name: `${marker}-0` });
      await outer.transaction(async (middle) => {
        await middle.accounts.create({ name: `${marker}-1` });
        await middle.transaction(async (inner) => {
          await inner.accounts.create({ name: `${marker}-2` });
        });
      });
      throw unwind;
    }),
    (e: unknown) => e === unwind,
  );

  const names = (await owner.store.accounts.list()).map((a) => a.name);
  for (const level of [0, 1, 2]) {
    assert.ok(!names.includes(`${marker}-${level}`),
      `a nested unit at depth ${level} committed independently of the outer rollback`);
  }
});

test("A CONCURRENT OUTSIDE STATEMENT CANNOT LAND INSIDE AN OPEN TRANSACTION", async () => {
  /* khipu-private#175. THE INTERLEAVING THE SQLITE ADAPTER USED TO PERMIT. One connection is
     shared by every store, so a `BEGIN` put an unrelated write that arrived
     between the callback's awaits inside the transaction — and `planImport`'s
     dry run, which always rolls back, silently deleted it. A READ was as bad:
     it saw the dry run's uncommitted rows.

     So: open a unit, hold it open on an await, fire an outside WRITE and an
     outside READ without awaiting them, then roll the unit back. Both
     adapters must agree on the outcome — the outside write survives, the
     outside read never sees the unit's rows. They differ in HOW (SQLite queues
     the outside calls behind the unit; Postgres runs them on another backend),
     which is why the assertions are on the outcome and not on the timing. */
  const marker = `interleave-${randomUUID()}`;
  const unwind = Symbol("deliberate");
  /* THE OUTSIDE CALLS ARE CHAINED ON A PROMISE CREATED HERE, NOT MADE IN THE
     CALLBACK. Async context follows the code that CREATED a continuation, so
     calls written inside the callback are "inside" it — and the SQLite adapter
     rightly refuses those as a self-deadlock (the next test). A `.then`
     registered out here runs in this context, which is a different request. */
  let fire!: () => void;
  const trigger = new Promise<void>((resolve) => { fire = resolve; });
  const outsideWrite = trigger.then(() => owner.store.accounts.create({ name: `${marker}-outside` }));
  const outsideRead = trigger.then(() => owner.store.accounts.list());

  await assert.rejects(
    () => owner.store.transaction(async (tx) => {
      await tx.accounts.create({ name: `${marker}-inside` });
      fire();
      // Give a write that is going to interleave every chance to do so.
      await new Promise((resolve) => setTimeout(resolve, 25));
      throw unwind;
    }),
    (e: unknown) => e === unwind,
    "the unit swallowed its own error",
  );

  await outsideWrite;
  const seen = (await outsideRead).map((a) => a.name);
  assert.ok(!seen.includes(`${marker}-inside`),
    "an outside read saw a transaction's uncommitted rows");
  const names = (await owner.store.accounts.list()).map((a) => a.name);
  assert.ok(names.includes(`${marker}-outside`),
    "an outside write that arrived during the transaction was rolled back with it");
  assert.ok(!names.includes(`${marker}-inside`), "the transaction's own write survived its rollback");
});

test("USING THE OUTER STORE INSIDE A CALLBACK FAILS LOUDLY INSTEAD OF HANGING", async (t) => {
  /* khipu-private#175. On SQLite the outer store queues behind the open transaction, so a
     callback that reaches for it (a captured `scope.store`) would wait on
     itself for ever — and a hung suite reads as a slow one. The adapter detects
     it and throws. On Postgres the same call runs on another connection and
     succeeds, outside the unit, which is the bug the throw makes visible. */
  if (adapter !== "sqlite") {
    t.skip("Postgres does not serialise: the outer call runs on another backend");
    return;
  }
  await assert.rejects(
    () => owner.store.transaction(async () => {
      await owner.store.accounts.list();
    }),
    /OUTER store/,
  );
  // And the lock was released, so the connection is not wedged.
  await owner.store.transaction(async (tx) => { await tx.accounts.list(); });
});

test("A STORED CREDENTIAL IS CIPHERTEXT AT REST, on both adapters", async () => {
  /* khipu-private#146: "Stored credentials must survive a round trip through both adapters,
     still encrypted at rest." The second half is the one worth a test — that the
     plaintext comes back is what a round trip through a plaintext column also
     does.

     THE KEY IS SET IN THE ENVIRONMENT SO NOTHING IS WRITTEN TO `data/`.
     `src/lib/crypto.ts` falls back to minting a keyfile at `./data/.keyfile`,
     and AGENTS.md is unambiguous that nothing in `data/` may be written by a
     test. `key()` reads `KHIPU_KEY` on every call, so setting it here is
     sufficient and needs no module mocking.

     THE ENVELOPE IS SEALED ABOVE THE PORT, in `src/lib/sources/credentials.ts`,
     which is what makes "encrypted at rest" checkable at all: the adapter is
     handed a string it cannot read. `src/domain/connections.ts` argues why the
     boundary is there rather than inside an adapter. */
  const previous = process.env.KHIPU_KEY;
  process.env.KHIPU_KEY = "a".repeat(64);
  try {
    const secret = `sk-live-${randomUUID()}`;
    await saveCredentials(owner, "parity-provider", { apiKey: secret });

    /* READ BACK THROUGH THE PORT, WHICH IS THE COLUMN. `connections.find`
       returns the row unparsed, ciphertext included — that is the whole reason
       it is a separate method from `list()`, which has no `secret` field at
       all. */
    const row = await owner.store.connections.find("parity-provider");
    assert.ok(row?.secret, "nothing was stored");
    assert.ok(
      !row.secret.includes(secret),
      "the secret is in the stored column verbatim — it was not encrypted",
    );
    assert.ok(
      !row.secret.includes("apiKey"),
      "the JSON structure is in the stored column, so the value is not far behind",
    );
    /* THE SHAPE IS `iv.tag.ciphertext`, base64, and asserting it is not
       pedantry: a "ciphertext" that merely does not contain the secret could be
       base64 of the plaintext, which `includes` would also pass. Three parts,
       each valid base64, is what AES-256-GCM through `@/lib/crypto` produces
       and what a plain encoding does not. */
    const parts = row.secret.split(".");
    assert.equal(parts.length, 3, `the envelope is not iv.tag.ciphertext: ${row.secret}`);
    for (const part of parts) {
      assert.match(part, /^[A-Za-z0-9+/]+={0,2}$/, "an envelope part is not base64");
    }
    assert.ok(
      !Buffer.from(parts[2]!, "base64").toString("utf8").includes(secret),
      "the ciphertext is base64 of the plaintext",
    );

    // And the round trip works, which is the easy half.
    const opened = await getCredentials(owner, "parity-provider");
    assert.equal(opened?.apiKey, secret, "the credential did not survive the round trip");

    /* THE FINGERPRINT IS THE ONLY THING THE BROWSER GETS, and it is masked.
       AGENTS.md: credentials are "never returned to the browser — only a masked
       fingerprint". `ConnectionSummary` has no `secret` field, so widening the
       projection is a compile error rather than an envelope in an RSC payload. */
    const listed = (await owner.store.connections.list())
      .find((c) => c.sourceId === "parity-provider");
    assert.ok(listed, "the connection is not in the safe projection");
    assert.ok(!("secret" in listed), "the browser projection carries the secret");
    assert.ok(
      listed.fingerprint && !listed.fingerprint.includes(secret.slice(4, -4)),
      "the fingerprint is not masked",
    );

    /* AND ANOTHER SCOPE CANNOT REACH IT. `connections_user_source` is unique on
       the PAIR rather than on `source_id` alone, because a global unique would
       mean the second person to connect a bank overwrites the first's encrypted
       key and then reads it. The predicate in the adapter is the other half. */
    assert.equal(
      await neighbour.store.connections.find("parity-provider"), undefined,
      "one scope read another's stored credential",
    );

    await owner.store.connections.remove("parity-provider");
    assert.equal(await owner.store.connections.find("parity-provider"), undefined);
  } finally {
    if (previous === undefined) delete process.env.KHIPU_KEY;
    else process.env.KHIPU_KEY = previous;
  }
});

test("POSITIONS ARE REPLACED PER SOURCE AND NEVER APPENDED", async () => {
  /* AGENTS.md § Non-negotiables: "Holdings are a snapshot; transactions are
     append-only. Positions are replaced per source on import. Appending them
     triplicates the portfolio, which happened." `src/domain/holdings.ts` has
     ONE write method so appending is unwritable rather than discouraged, and
     the two adapters spell it differently — a loop of inserts inside a
     `db.transaction` on SQLite, one multi-row insert inside `tx.transaction`
     here — so it needs asserting on both.

     AN EMPTY ACCOUNT LIST INSERTS WITHOUT DELETING, which is the asymmetry the
     port documents and the importer depends on: a position belonging to no
     account has no account to be scoped by, and must not be swept up by another
     source's import. */
  const account = await owner.store.accounts.create({ name: "F snapshot" });

  await owner.store.holdings.replace([account.id], [
    { accountId: account.id, name: "One", value: 10, shares: 1 },
    { accountId: account.id, name: "Two", value: 20, shares: 2 },
  ]);
  let held = await owner.store.holdings.list({ accountIds: [account.id] });
  assert.equal(held.length, 2);
  assert.deepEqual(held.map((h) => h.name), ["One", "Two"],
    "oldest id first, which is the order the port promises and both adapters have to agree on");
  assert.equal(typeof held[0]!.value, "number", "a float column arrived as a string");
  assert.equal(held[0]!.marketValue, null, "an unpriced position must not claim a value");

  // The same call again is a REPLACE and not an append.
  await owner.store.holdings.replace([account.id], [
    { accountId: account.id, name: "One", value: 10, shares: 1 },
  ]);
  held = await owner.store.holdings.list({ accountIds: [account.id] });
  assert.equal(held.length, 1, "the depot was appended to rather than replaced");
  assert.equal(held[0]!.name, "One");

  // And a valuation touches three columns and no others.
  await owner.store.holdings.value(held[0]!.id, {
    marketValue: 12.5, marketValueAsOf: "2041-04-04", marketValueSource: "provider",
  });
  const valued = (await owner.store.holdings.list({ accountIds: [account.id] }))[0]!;
  assert.equal(valued.marketValue, 12.5);
  assert.equal(valued.marketValueAsOf, "2041-04-04");
  assert.equal(valued.shares, 1, "a valuation rewrote the share count");
  assert.equal(valued.value, 10, "a valuation rewrote the cost basis");

  /* AN EMPTY LIST OF ACCOUNTS DELETES NOTHING. The rows are still there after a
     replace that names no account, which is what lets the importer hand over a
     position with no account without another source's import removing it. */
  await owner.store.holdings.replace([], []);
  assert.equal((await owner.store.holdings.list({ accountIds: [account.id] })).length, 1,
    "a replace naming no accounts deleted the ones it was not scoped to");

  assert.deepEqual(await neighbour.store.holdings.list({ accountIds: [account.id] }), [],
    "one scope read positions in another scope's account");
});

test("AN ACCOUNT-LESS POSITION IS REPLACED TOO, not appended forever — khipu-private#177", async () => {
  /* Found while migrating khipu-private#146: `replace` scopes its delete by account, so a
     position with `accountId: null` — a holding no institution owns — was
     never removed by it, and a re-import of the same unchanged file added a
     second identical row every time. AGENTS.md § Non-negotiables:
     "Appending them triplicates the portfolio, which happened" — the same
     failure, for the one shape of row the account-scoped delete cannot reach.

     No adapter in this codebase produces an account-less holding today — see
     `src/lib/sources/importer.ts` — so this drives the port directly rather
     than through an importer fixture. The acceptance criterion is literal: a
     re-import of unchanged account-less holdings leaves the count unchanged. */
  const before = (await owner.store.holdings.list()).length;

  await owner.store.holdings.replace([], [
    { accountId: null, name: "Outside any institution", value: 500, isin: "IE00OUT0001" },
  ]);
  assert.equal((await owner.store.holdings.list()).length, before + 1,
    "the first import of an account-less position did not insert one");

  // The identical file, imported again: the count must not grow.
  await owner.store.holdings.replace([], [
    { accountId: null, name: "Outside any institution", value: 500, isin: "IE00OUT0001" },
  ]);
  const rows = await owner.store.holdings.list();
  assert.equal(rows.length, before + 1,
    "a re-import of the same account-less position duplicated it");
  assert.equal(rows.filter((h) => h.accountId === null && h.name === "Outside any institution").length, 1,
    "more than one row now claims to be the same account-less position");

  /* AND IT MUST NOT WIDEN INTO A VANISHING-POSITION BUG. A DIFFERENT
     account-less position — a stand-in for a second source that also has no
     account to scope by — must survive a replace call that names neither its
     account (it has none) nor its identity. */
  await owner.store.holdings.replace([], [
    { accountId: null, name: "A different source's own position", value: 40 },
  ]);
  const afterSecond = await owner.store.holdings.list();
  assert.ok(
    afterSecond.some((h) => h.name === "Outside any institution" && h.accountId === null),
    "a replace for one account-less identity deleted a different one",
  );
  assert.equal(afterSecond.filter((h) => h.accountId === null).length, 2,
    "the unrelated account-less position was not inserted, or the first one vanished");
});

test("RECLASSIFYING CHECKS THE PEER ACCOUNT AND NOT ONLY THE TRANSACTION", async () => {
  /* THE HOLE A FOREIGN KEY DOES NOT CLOSE, one column along from the one a
     review already found open on both adapters. `transfer_peer_account_id`
     references `accounts.id`, so it says the account EXISTS and nothing about
     whose it is — and `netTransfers` takes the peer from a pair it computed,
     which means an id from outside the scope would put a pointer to a
     stranger's account on the reader's row. Every report that follows the peer
     reads across the boundary from then on.

     BOTH DIRECTIONS, because the two predicates fail differently: a transaction
     that is not this scope's must be refused whatever the peer is, and a peer
     that is not this scope's must be refused even when the transaction is. */
  const mine = await owner.store.accounts.create({ name: "G reclassify mine" });
  const alsoMine = await owner.store.accounts.create({ name: "G reclassify peer" });
  const theirs = await neighbour.store.accounts.create({ name: "G reclassify theirs" });

  const row = await owner.store.transactions.create({
    accountId: mine.id, date: "2041-05-05", amount: -55, currency: "EUR",
    description: "to be netted", externalId: `reclass-${randomUUID()}`,
  });

  // The happy path first, so the refusals below are not passing vacuously.
  await owner.store.transactions.reclassify(row.id, {
    isInternal: true, categoryId: null, transferPeerAccountId: alsoMine.id,
  });
  const netted = await owner.store.transactions.find(row.id);
  assert.equal(netted?.isInternal, true);
  assert.equal(netted?.transferPeerAccountId, alsoMine.id);
  assert.equal(netted?.amount, -55, "reclassifying rewrote the amount, which it does not own");
  assert.equal(netted?.date, "2041-05-05", "reclassifying rewrote the date");

  await assert.rejects(
    () => owner.store.transactions.reclassify(row.id, {
      isInternal: true, transferPeerAccountId: theirs.id,
    }),
    /not yours/i,
    "a scope pointed its own transaction at another scope's account",
  );
  assert.equal(
    (await owner.store.transactions.find(row.id))?.transferPeerAccountId, alsoMine.id,
    "the peer was written before the refusal",
  );

  const theirRow = await neighbour.store.transactions.create({
    accountId: theirs.id, date: "2041-05-06", amount: -66, currency: "EUR",
    description: "not mine", externalId: `reclass-theirs-${randomUUID()}`,
  });
  await assert.rejects(
    () => owner.store.transactions.reclassify(theirRow.id, { isInternal: true }),
    /not yours/i,
    "a scope reclassified another scope's transaction",
  );
  assert.equal((await neighbour.store.transactions.find(theirRow.id))?.isInternal, false,
    "the neighbour's row was changed by the attempt");

  /* CLEARING THE PEER IS ALLOWED AND UNCHECKED, because un-netting a pair is
     what that means and there is nothing to own. */
  await owner.store.transactions.reclassify(row.id, { transferPeerAccountId: null });
  assert.equal((await owner.store.transactions.find(row.id))?.transferPeerAccountId, null);
});

test("A COUNT OVER SHARED MARKET DATA IS A NUMBER, which is where a bigint would show", async () => {
  /* `prices.closes()` DECIDES WHICH BENCHMARKS THE APP OFFERS, by comparing
     against `MIN_CLOSES_TO_PLOT`. `count(*)` is `bigint` on Postgres and `pg`
     hands a `bigint` back as a STRING — and `"101" >= 101` is TRUE by
     JavaScript's coercion while `"99" >= 101` is false, so a missing `::int`
     would work by accident until the day a string comparison went the other
     way. That is the failure ADR-0004 calls "the one thing a port exists to
     prevent", and this is the assertion that names it.

     A SYMBOL NO OTHER FILE CLAIMS, because `prices` is shared across the whole
     run and a close two files both plant is a count whichever ran first
     silently wins. */
  const unscoped = globalScope();
  const symbol = `PARITY${randomUUID().slice(0, 8).toUpperCase()}`;

  assert.equal(await unscoped.shared.prices.closes(symbol), 0,
    "a symbol with no history reported closes it does not have");
  assert.equal((await unscoped.shared.prices.lastDates([symbol])).get(symbol), undefined,
    "`max(date)` over no rows must be undefined and not a date the caller did not ask for");
  assert.equal((await unscoped.shared.prices.latestMany([symbol])).get(symbol), undefined);

  const written = await unscoped.shared.prices.record(symbol, [
    { date: "2041-01-01", close: 10, adjClose: 9.5 },
    { date: "2041-01-02", close: 11 },
  ], "EUR");
  assert.equal(written, 2);

  const n = await unscoped.shared.prices.closes(symbol);
  assert.equal(typeof n, "number", `a count came back as a ${typeof n}`);
  assert.ok(Number.isInteger(n), `a count is not a whole number: ${n}`);
  assert.equal(n, 2);

  assert.equal((await unscoped.shared.prices.lastDates([symbol])).get(symbol), "2041-01-02");

  const latest = (await unscoped.shared.prices.latestMany([symbol])).get(symbol);
  assert.equal(latest?.date, "2041-01-02", "the newest close is not the one returned");
  assert.equal(typeof latest?.close, "number", "a float8 close arrived as a string");
  assert.equal(latest?.close, 11);
  assert.equal(latest?.currency, "EUR", "a price with no currency means nothing");

  /* AND THE UPSERT REPLACES RATHER THAN IGNORING, on the same terms as the FX
     rate above: the sync re-requests the last few days on every run precisely
     because a published close can be revised. */
  await unscoped.shared.prices.record(symbol, [{ date: "2041-01-02", close: 12 }], "EUR");
  assert.equal(await unscoped.shared.prices.closes(symbol), 2,
    "the upsert left two rows for one (symbol, date)");
  assert.equal(((await unscoped.shared.prices.latestMany([symbol])).get(symbol))?.close, 12,
    "a revised close was ignored, freezing the first answer for ever");
});

/* ===========================================================================
   khipu-private#145: THE RECURSIVE WALK, THE TWO RECORDED DIALECT TRAPS, AND ADR-0003.

   EVERYTHING BELOW IS ONE SCOPE OF ITS OWN PER TEST, for the reason the profile
   test above gives: `owner` and `neighbour` are shared with every test in this
   file and a category tree planted on them is a tree the earlier assertions
   would count.
=========================================================================== */

test("A CATEGORY SUBTREE IS A WALK, and it walks three levels on both adapters", async () => {
  /* THE SHAPE THE APP DOES NOT CREATE IS THE SHAPE THE QUERY HAS TO SURVIVE.
     `canReparent` in `src/lib/category-tree.ts` enforces one level and
     `descendantIds` there is `[id, ...children]` on that basis — but
     `categories.parent_id` is an ordinary self-reference with no depth
     constraint in either schema, so a three-level chain goes straight through
     `CategoryWrites.reparent`. A query that assumed one level would quietly
     answer about PART of the tree: the reader filters to a parent and sees none
     of the spending two levels down.

     WHICH IS WHY THIS IS ASSERTED HERE AND NOT ONLY IN `subtree.test.ts`. That
     file drives the transactions page, where the app's own rule keeps the tree
     one level deep; this one plants the shape the rule forbids, through the
     port, and asks the WALK about it. */
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ name: "Deep" });

  const top = await scope.store.categories.create({
    name: "Living", slug: `living-${randomUUID()}`, bucket: "variable",
  });
  const mid = await scope.store.categories.create({
    name: "Food", slug: `food-${randomUUID()}`, bucket: "variable", parentId: top.id,
  });
  const leaf = await scope.store.categories.create({
    name: "Coffee", slug: `coffee-${randomUUID()}`, bucket: "variable", parentId: mid.id,
  });

  assert.deepEqual(
    await scope.store.reports.categorySubtree(top.id),
    [leaf.id, mid.id, top.id].sort(),
    "the walk stopped at one level, so the deepest spending is invisible to a parent filter",
  );
  assert.deepEqual(
    await scope.store.reports.categorySubtree(mid.id),
    [leaf.id, mid.id].sort(),
    "a middle node answers about itself and what is under it, and nothing above",
  );
  assert.deepEqual(
    await scope.store.reports.categorySubtree(leaf.id), [leaf.id],
    "a childless category is itself, which is what `descendantIds` has always returned",
  );

  /* AN ID NOBODY OWNS IS EMPTY AND NOT A LIST HOLDING IT. The anchor is a
     SELECT against the table rather than `select @rootId`, so a stale link
     naming a deleted category matches nothing — which is what it did before
     this was a walk. */
  assert.deepEqual(await scope.store.reports.categorySubtree(randomUUID()), [],
    "a stale id answered about itself, so a deleted category still filters");

  /* AND ANOTHER USER'S ROOT IS EMPTY TOO, which is the anchor's `user_id`
     predicate and not an accident of ids being UUIDs. */
  const stranger = scopeFor(randomUUID());
  await stranger.store.users.ensure({ name: "Stranger" });
  assert.deepEqual(await stranger.store.reports.categorySubtree(top.id), [],
    "the walk crossed a user boundary");

  for (const id of [leaf.id, mid.id, top.id]) await scope.store.categories.remove([id]);
});

test("A CYCLE IN THE TREE TERMINATES, which is what `union` buys and `union all` does not",
  async () => {
    /* THE ONE PROPERTY OF THE RECURSIVE QUERIES A READER CANNOT CHECK BY
       LOOKING, so it is checked by planting one. `categories.parent_id` has no
       cycle constraint in either schema, and `CategoryWrites.reparent` has no
       policy on it — so A-under-B-under-A is writable, and an unbounded
       `union all` walk over it does not stop. Measured while deriving the
       queries: on Postgres `union all` ran until a three-second
       `statement_timeout` cancelled it, and on SQLite it produced whatever the
       enclosing `limit` allowed.

       `union` DISCARDS A ROW ALREADY PRODUCED, in both dialects, which is what
       empties the queue. Both `category-subtree.sql` files say so and this is
       the row that proves it. A DEPTH COLUMN WOULD DEFEAT IT — `(A, 0)` and
       `(A, 2)` are different rows, so the dedupe stops — which is why neither
       file has one.

       IT IS A TIMEOUT TEST WITHOUT A TIMER. If the walk did not terminate this
       test would hang rather than fail, and node:test's own per-test timeout is
       what reports it. That is worse than an assertion and better than the
       alternative, which is choosing a bound and asserting the query respects
       it — a bound is the thing being tested. */
    const scope = scopeFor(randomUUID());
    await scope.store.users.ensure({ name: "Cyclic" });

    const a = await scope.store.categories.create({
      name: "A", slug: `cyc-a-${randomUUID()}`, bucket: "variable",
    });
    const b = await scope.store.categories.create({
      name: "B", slug: `cyc-b-${randomUUID()}`, bucket: "variable", parentId: a.id,
    });
    await scope.store.categories.reparent([a.id], b.id, "variable");

    assert.deepEqual(
      await scope.store.reports.categorySubtree(a.id), [a.id, b.id].sort(),
      "a cycle produced something other than its two members",
    );
    assert.deepEqual(
      await scope.store.reports.categorySubtree(b.id), [a.id, b.id].sort(),
      "the walk is not symmetric over a two-node cycle",
    );

    // Break the cycle before the cascade, or the delete order matters.
    await scope.store.categories.reparent([a.id], null, "variable");
    await scope.store.categories.remove([b.id, a.id]);
  });

test("EVERY khipu-private#145 COUNT IS A NUMBER, which on Postgres is what `::int` buys", async () => {
  /* THE ONE FAILURE MODE ADR-0004 CALLS "the one thing a port exists to
     prevent": `count(*)` is `bigint` on Postgres and `pg` hands a `bigint` back
     as a STRING, so the same read is `{ transactions: 3 }` from one adapter and
     `{ transactions: "3" }` from the other. Both render identically and the
     second is wrong the moment anything adds it up — `categoryImpact` does
     exactly that, `from.reduce((n, c) => n + c.transactions, 0)`, which over
     two strings is `"03"`.

     ASSERTED AT RUNTIME BECAUSE A DECLARATION CANNOT SAY IT. `row-shapes.test.ts`
     proves the schemas agree with the port, which the compiler can see; this
     proves the DRIVERS do, which it cannot. */
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ name: "Counted" });

  const account = await scope.store.accounts.create({ name: "Current", kind: "checking" });
  const category = await scope.store.categories.create({
    name: "Coffee", slug: `count-coffee-${randomUUID()}`, bucket: "variable",
  });
  await scope.store.rules.create({
    pattern: "coffee", categoryId: category.id, priority: 50,
  });
  const tx = await scope.store.transactions.create({
    accountId: account.id, date: "2024-04-01", amount: -3.5, currency: "EUR",
    description: "Coffee shop", externalId: `count-${randomUUID()}`, categoryId: category.id,
  });

  const [row] = await scope.store.reports.categoryRows();
  assert.ok(row, "the category read returned nothing for a scope that has one");
  assert.equal(typeof row.transactions, "number", "a count came back as a string");
  assert.equal(row.transactions, 1);
  assert.equal(typeof row.rules, "number", "a count came back as a string");
  assert.equal(row.rules, 1);
  assert.equal(row.budget, null, "no budget is null and never zero — `isCapped` tells them apart");
  assert.equal(typeof row.sortOrder, "number");

  await scope.store.budgets.set(category.id, 40);
  assert.equal((await scope.store.reports.categoryRows())[0]!.budget, 40);

  /* `setIfAbsent` IS THE MERGE PATH AND IT MUST NOT OVERWRITE. The destination's
     own figure is a figure the reader typed. */
  await scope.store.budgets.setIfAbsent(category.id, 999);
  assert.equal((await scope.store.reports.categoryRows())[0]!.budget, 40,
    "setIfAbsent overwrote a budget the reader had already set");

  const bySlug = await scope.store.reports.categoriesWithSlug(row.slug);
  assert.equal(bySlug.length, 1);
  assert.equal(bySlug[0]!.id, category.id);
  assert.deepEqual(await scope.store.reports.categoriesWithSlug("nothing-answers-to-this"), []);

  assert.equal(typeof await scope.store.reports.nextCategorySortOrder(), "number");
  assert.ok(await scope.store.reports.nextCategorySortOrder() > row.sortOrder);

  /* THE TRANSACTION PAGE'S COUNT AND ITS THREE FLAGS, which are the other half:
     the count is `::int` on Postgres and the flags are real booleans there and
     `integer` on SQLite, so the coercion is on the SQLite side and the cast is
     on this one. Both are the port promising ONE type. */
  const query = {
    view: "all" as const, q: null, categoryId: null, accountId: null,
    from: null, to: null, direction: null, kind: null, bucket: null,
  };
  const [match] = await scope.store.reports.transactionMatches(query);
  assert.ok(match, "the filtered set is empty for a scope that has one transaction");
  assert.equal(typeof match.transactions, "number", "a count came back as a string");
  assert.equal(match.transactions, 1);
  assert.equal(typeof match.amount, "number");
  assert.equal(match.amount, -3.5);
  assert.equal(match.currency, "EUR");

  const [record] = await scope.store.reports.transactionPage(query, 10, 0);
  assert.ok(record);
  assert.equal(record.id, tx.id);
  assert.equal(typeof record.isInternal, "boolean", "a flag came back as 0/1 rather than false");
  assert.equal(typeof record.manualCategory, "boolean");
  assert.equal(typeof record.isManual, "boolean");
  assert.equal(record.isInternal, false, "the schema default, not a 0");
  assert.equal(typeof record.amount, "number");

  const counts = await scope.store.reports.transactionViewCounts();
  for (const key of ["all", "uncategorised", "internal"] as const) {
    assert.equal(typeof counts[key], "number", `${key} came back as a string`);
  }
  assert.equal(counts.all, 1);
  assert.equal(counts.uncategorised, 0, "a filed transaction is not unfiled");

  /* khipu-private#414: the Needs review reads. Empty here (the row is filed), so what is
     asserted is that both dialects run the statements and that the group's
     numbers are numbers: `count(*)` is bigint on Postgres and `pg` hands bigint
     back as a string unless the query casts it. */
  for (const g of await scope.store.reports.reviewGroups(5)) {
    assert.equal(typeof g.count, "number");
    assert.equal(typeof g.groupCount, "number");
    assert.equal(typeof g.total, "number");
  }
  assert.deepEqual(await scope.store.reports.reviewGroupTransactionIds("nobody", "EUR"), []);
  /* The drawer's merchant read and its bucket sum: same statements on both
     dialects, and `sum` must arrive as a number (bigint-as-string trap). */
  assert.deepEqual(await scope.store.reports.merchantTransactionIds(-1), []);
  for (const r of await scope.store.reports.bucketTotals()) assert.equal(typeof r.sum, "number");

  assert.equal(typeof await scope.store.reports.transactionsByRule(
    (await scope.store.rules.list())[0]!.id,
  ), "number");

  /* AND THE EQUITY COUNT, which is the third `::int` and the one that reaches a
     sentence: `employerRemoval` builds "removing Acme takes 3 grants with it"
     out of it. */
  const employer = await scope.store.employers.create({ name: `Acme ${randomUUID()}` });
  await scope.store.grants.create({
    employerId: employer.id, kind: "rsu", units: 10, grantedOn: "2024-01-01", currency: "EUR",
  });
  const [employerRow] = await scope.store.reports.employerRecords();
  assert.ok(employerRow);
  assert.equal(typeof employerRow.grants, "number", "a count came back as a string");
  assert.equal(employerRow.grants, 1);
  assert.equal(typeof employerRow.createdAt, "number", "created_at is seconds, as a number");

  const [grantRow] = await scope.store.reports.grantRecords();
  assert.ok(grantRow);
  assert.equal(typeof grantRow.units, "number");
  assert.equal(grantRow.employer, employerRow.name, "the employer's name did not join in");
  assert.equal(grantRow.leftOn, null);

  await scope.store.employers.remove(employer.id);
  await scope.store.accounts.remove(account.id);
  await scope.store.categories.remove([category.id]);
});

test("THE TEXT FILTER FOLDS CASE, which a bare LIKE does on SQLite and not on Postgres",
  async () => {
    /* A DIALECT DIVERGENCE THE MIGRATION CLOSES RATHER THAN ONE IT WORKS
       AROUND, and it is the reason this assertion exists at all. Measured on
       both servers while deriving the queries: `'NETFLIX' like '%netflix%'` is
       TRUE on SQLite, whose `LIKE` is case-insensitive for ASCII by default, and
       FALSE on Postgres, whose `LIKE` is case-sensitive. The clause this
       replaced used a bare `LIKE` — so a reader searching "netflix" found every
       row on the test store and would have found NONE in production. No error,
       an empty table, and nothing on screen to say the search had been taken
       literally.

       `lower()` ON BOTH SIDES IS WHAT MAKES THEM AGREE FOR ASCII. It does not
       make them agree for anything else: SQLite's `lower()` folds ASCII only
       and Postgres's is locale-aware, so `lower('NÜRNBERGER')` matches
       `nürnberger` there and not here. Postgres therefore matches a strict
       SUPERSET, which is the direction `src/lib/rules.ts` argues for on its own
       matcher — "prefer to match rather than miss" — and exact parity is not
       reachable with `LIKE` at all. `ILIKE` was rejected for widening the gap
       rather than closing it. The ASCII case is asserted; the residue is
       recorded here rather than left to be discovered. */
    const scope = scopeFor(randomUUID());
    await scope.store.users.ensure({ name: "Searcher" });
    const account = await scope.store.accounts.create({ name: "Current", kind: "checking" });

    await scope.store.transactions.create({
      accountId: account.id, date: "2024-05-01", amount: -12.99, currency: "EUR",
      description: "NETFLIX.COM", externalId: `q-upper-${randomUUID()}`,
    });
    await scope.store.transactions.create({
      accountId: account.id, date: "2024-05-02", amount: -9.99, currency: "EUR",
      description: "a subscription", counterparty: "Spotify AB",
      externalId: `q-party-${randomUUID()}`,
    });

    const ask = (q: string | null) => scope.store.reports.transactionMatches({
      view: "all", q, categoryId: null, accountId: null,
      from: null, to: null, direction: null, kind: null, bucket: null,
    });
    const count = async (q: string | null) =>
      (await ask(q)).reduce((n, m) => n + m.transactions, 0);

    assert.equal(await count("netflix"), 1,
      "a lower-case search did not match an upper-case description");
    assert.equal(await count("NETFLIX"), 1);
    assert.equal(await count("spotify"), 1,
      "the search does not reach the counterparty column");
    assert.equal(await count(null), 2, "a null query is not a filter");
    assert.equal(await count("nothing here"), 0);

    await scope.store.accounts.remove(account.id);
  });

test("A FAILED UNIT OF WORK LEAVES NOTHING BEHIND, on both adapters", async () => {
  /* THE PROMISE `Store.transaction()` MAKES, ASSERTED RATHER THAN DESCRIBED.
     A category merge is five writes — transactions repointed, split parts
     repointed, rules repointed, children re-parented with the destination's
     bucket, then the rows removed — and AGENTS.md records what landing four of
     them costs: deleting a category used to cascade into `rules` and take twelve
     patterns the reader had approved one decision at a time, silently, while the
     transactions survived uncategorised. The schema was fixed; the ORDERING of
     the replacement is what this method protects, and a method that did not
     actually roll back would protect nothing while reading as though it did.

     THE THROW IS THE LAST STATEMENT, AFTER A WRITE THAT SUCCEEDED, because that
     is the only shape that can tell a transaction from a sequence: if the budget
     below survives, the writes were never one unit.

     IT IS ALSO WHERE THE TWO ADAPTERS DIFFER MOST IN HOW THEY KEEP IT. Postgres
     holds one checked-out client and issues `BEGIN`/`ROLLBACK` on it; SQLite
     drives the same statements by hand on the one connection `@/db` owns,
     because `better-sqlite3`'s own wrapper takes a SYNCHRONOUS callback and this
     port's is async. `src/storage/sqlite/index.ts` § transaction states the
     bound that follows — another write between two awaits joins the open
     transaction — and this test does not exercise it, deliberately: it awaits
     only its own writes, which is what every caller in khipu-private#145 does. */
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ name: "Rolled back" });
  const category = await scope.store.categories.create({
    name: "Doomed", slug: `rb-${randomUUID()}`, bucket: "variable",
  });

  const boom = new Error("the fifth write failed");
  await assert.rejects(
    () => scope.store.transaction(async (tx) => {
      await tx.budgets.set(category.id, 500);
      await tx.categories.update(category.id, { name: "Renamed inside" });
      throw boom;
    }),
    (err: unknown) => err === boom,
    "the callback's own error has to reach the caller, not a rollback error on top of it",
  );

  assert.deepEqual(await scope.store.reports.budgetLines(), [],
    "the budget written inside a failed unit of work survived it");
  assert.equal((await scope.store.categories.find(category.id))!.name, "Doomed",
    "the rename written inside a failed unit of work survived it");

  /* AND THE CONNECTION IS USABLE AFTERWARDS, which is the half a hand-driven
     `BEGIN`/`ROLLBACK` can get wrong: a rollback that did not run leaves SQLite
     inside a transaction, and the next write either joins it or fails with
     "cannot start a transaction within a transaction". */
  await scope.store.transaction(async (tx) => {
    await tx.budgets.set(category.id, 250);
  });
  assert.deepEqual(
    (await scope.store.reports.budgetLines()).map((b) => b.monthly), [250],
    "the store was left inside the failed transaction",
  );

  /* NESTING IS A SAVEPOINT (khipu-private#179), AND THIS IS THE ASSERTION khipu-private#145 WROTE, khipu-private#146
     REVERSED to describe inline nesting, and khipu-private#179 put back. A nested unit whose
     error the CALLER catches has ITS write undone and the enclosing unit's
     survives: `900` is the outer write, and the inner `1` is gone. If this reads
     `[1]` nesting has gone back to running inline. */
  await scope.store.transaction(async (tx) => {
    await tx.budgets.set(category.id, 900);
    await assert.rejects(() => tx.transaction(async (inner) => {
      await inner.budgets.set(category.id, 1);
      throw new Error("the inner unit failed");
    }));
  });
  assert.deepEqual(
    (await scope.store.reports.budgetLines()).map((b) => b.monthly), [900],
    "nesting ran inline, so the inner write survived its own failed unit — a nested "
    + "unit is a savepoint (khipu-private#179)",
  );

  /* AND THE OUTER UNIT STILL ROLLS THE NESTED WRITE BACK WITH IT, which is the
     half that must never change: whatever nesting means, an outer failure has to
     unwind what happened inside it. */
  await assert.rejects(() => scope.store.transaction(async (tx) => {
    await tx.budgets.set(category.id, 777);
    await tx.transaction(async (inner) => inner.budgets.set(category.id, 888));
    throw new Error("the outer unit failed");
  }));
  assert.deepEqual(
    (await scope.store.reports.budgetLines()).map((b) => b.monthly), [900],
    "an outer failure did not unwind the write made inside a nested call",
  );

  await scope.store.categories.remove([category.id]);
});

test("THE BUDGET FIGURES ARE THE SAME NUMBERS ON BOTH ADAPTERS, converted and grouped",
  async () => {
    /* THE TWO RECORDED DIALECT TRAPS BOTH LAND IN THESE TWO QUERIES, and this
       is the row that pins the answer rather than the prose.

       AGENTS.md § Traps → Persistence: SQLite resolves a bare column in `HAVING`
       to the source column rather than the SELECT alias, and `GROUP BY` prefers
       an input column name to an output one in BOTH dialects. `category-spend.sql`
       and `income-months.sql` project the conversion once in a CTE and then group
       and filter on REAL COLUMNS, which makes both questions not arise. Measured
       by mutation: swapping `having sum(base_amount) > 0` for `having spent > 0`
       makes Postgres refuse the statement — `column "converted.spent" must
       appear in the GROUP BY clause` — and SQLITE ACCEPT IT SILENTLY. The silent
       half is why the figures are asserted here as well.

       AND A SECOND CURRENCY, because the conversion is the other thing these
       queries carry. XTS is ISO 4217's code reserved for testing, chosen for the
       reason `equity-price.test.ts` states in capitals: `fx_rates` has no
       `user_id`, so a rate planted here is visible to every other file in the
       run, and writing USD turned three unrelated tests red once. */
    const scope = scopeFor(randomUUID());
    await scope.store.users.ensure({ name: "Budgeted" });
    await scope.shared.fx.record([{ quote: "XTS", date: "2024-02-01", rate: 2 }]);

    const bank = await scope.store.accounts.create({ name: "Current", kind: "checking" });
    const coffee = await scope.store.categories.create({
      name: "Coffee", slug: `spend-coffee-${randomUUID()}`, bucket: "variable",
    });
    const rent = await scope.store.categories.create({
      name: "Rent", slug: `spend-rent-${randomUUID()}`, bucket: "fixed",
    });
    /* AN INCOME-BUCKET CATEGORY, which `category-spend.sql` excludes outright: a
       salary is not a cost to budget, and its sign would make every statistic
       negative. It is in the fixture so the exclusion is asserted rather than
       assumed. */
    const salary = await scope.store.categories.create({
      name: "Salary", slug: `spend-salary-${randomUUID()}`, bucket: "income",
    });

    const spend = (categoryId: string, date: string, amount: number, currency = "EUR") =>
      scope.store.transactions.create({
        accountId: bank.id, date, amount, currency,
        description: "x", externalId: `sp-${randomUUID()}`, categoryId,
      });

    await spend(coffee.id, "2024-01-05", -10);
    await spend(coffee.id, "2024-01-20", -15);
    await spend(coffee.id, "2024-02-05", -30);
    await spend(rent.id, "2024-01-01", -1000);
    // 40 XTS at two per euro is €20, on the date the rate is quoted.
    await spend(rent.id, "2024-02-01", -40, "XTS");
    await spend(salary.id, "2024-01-25", 3000);

    const months = await scope.store.reports.categorySpend("EUR", []);
    assert.deepEqual(
      months.map((m) => [m.month, m.name, m.spent]),
      [
        ["2024-01", "Coffee", 25],
        ["2024-01", "Rent", 1000],
        ["2024-02", "Coffee", 30],
        ["2024-02", "Rent", 20],
      ],
      "the grouping, the sign, the conversion or the income exclusion differs by adapter",
    );
    for (const m of months) {
      assert.equal(typeof m.spent, "number", "a converted sum came back as a string");
      assert.notEqual(m.bucket, "income", "an income category reached the spending read");
    }

    /* THE INCOME READ, WITH THE FLOOR APPLIED PER ROW AND AFTER CONVERSION. The
       €3,000 salary clears a floor of 500; the €25 of coffee is an outflow and
       is not income at all. Ordered newest first, which is the caller's window. */
    assert.deepEqual(
      (await scope.store.reports.incomeMonths("EUR", 500, [])).map((m) => [m.month, m.total]),
      [["2024-01", 3000]],
      "the income months, the floor or the conversion differs by adapter",
    );
    /* A FLOOR ABOVE EVERYTHING LEAVES NOTHING, which is what makes the
       assertion above about the floor rather than about the rows. */
    assert.deepEqual(await scope.store.reports.incomeMonths("EUR", 5000, []), []);

    /* AND THE SAME SPENDING IN THE OTHER CURRENCY AS THE BASE, so the
       conversion is asserted in both directions rather than only away from the
       pivot: €1,000 of rent at two XTS per euro is 2,000 XTS. */
    const inXts = await scope.store.reports.categorySpend("XTS", []);
    assert.equal(
      inXts.find((m) => m.month === "2024-02" && m.name === "Rent")?.spent, 40,
      "a row already in the base currency was converted anyway",
    );

    await scope.store.accounts.remove(bank.id);
    await scope.store.categories.remove([coffee.id, rent.id, salary.id]);
  });

test("A GRANT COMPOSES SCOPES RATHER THAN WIDENING THEM, on both adapters", async () => {
  /* ADR-0003, AND IT IS AN ASSERTION ABOUT WHAT IS *NOT* THERE. The decision
     rejected two shapes before settling on the third: `Scope` gaining a
     `granted: UserId[]` field, because "once a scope can carry grants, the next
     person to write `WHERE user_id IN (scope.userId, ...scope.granted)` in an
     ordinary selector has widened an ordinary read, and nothing in the type
     objects"; and a second implementation of every reading taking an extra
     argument. What was chosen is composition: "The Household reading obtains
     one scope per granting Member and calls the selectors that already exist,
     then combines the results."

     SO THE PROPERTY khipu-private#145 HAS TO KEEP IS THAT THE MIGRATED READS TAKE NO WIDER
     KEY THAN A SCOPE. Every `.sql` file in this batch binds `user_id` from the
     scope and nothing else; every repository method puts it in a WHERE clause.
     A composed reading is therefore exactly the sum of two per-member readings,
     and there is no argument any of them accepts that would make one of them
     return both. `grantedScope` itself is unbuilt — ROADMAP § 2.10 — so what is
     asserted here is the shape it will compose over.

     AND IT IS ASSERTED ON WHICHEVER ADAPTER IS CONFIGURED, which is the part
     that is new: the Postgres copies of these queries are nine files nothing
     else exercises, and a missing `user_id` predicate in one of them is a leak
     that reads as a working feature. */
  const a = scopeFor(randomUUID());
  const b = scopeFor(randomUUID());
  await a.store.users.ensure({ name: "Member A" });
  await b.store.users.ensure({ name: "Member B" });

  const planted = async (scope: typeof a, name: string, units: number) => {
    const account = await scope.store.accounts.create({ name: `${name} bank`, kind: "checking" });
    const category = await scope.store.categories.create({
      name, slug: `hh-${randomUUID()}`, bucket: "variable",
    });
    await scope.store.transactions.create({
      accountId: account.id, date: "2024-06-01", amount: -units, currency: "EUR",
      description: name, externalId: `hh-${randomUUID()}`, categoryId: category.id,
    });
    const employer = await scope.store.employers.create({ name: `${name} GmbH` });
    await scope.store.grants.create({
      employerId: employer.id, kind: "rsu", units,
      grantedOn: "2024-01-01", currency: "EUR",
    });
    await scope.store.rules.create({ pattern: name, categoryId: category.id, priority: 50 });
    return { account, category, employer };
  };

  const mine = await planted(a, "Groceries", 100);
  const theirs = await planted(b, "Flights", 7);

  /* ONE READING PER MEMBER, THROUGH THAT MEMBER'S OWN SCOPE, and the two
     answers are disjoint. This is the composition the ADR describes, done with
     the selectors that already exist. */
  for (const [scope, own, other] of [[a, mine, theirs], [b, theirs, mine]] as const) {
    const categories = await scope.store.reports.categoryRows();
    assert.deepEqual(categories.map((c) => c.id), [own.category.id],
      "a category read crossed the user boundary");
    assert.equal(categories[0]!.transactions, 1);
    assert.equal(categories[0]!.rules, 1);

    const employers = await scope.store.reports.employerRecords();
    assert.deepEqual(employers.map((e) => e.id), [own.employer.id],
      "an employer read crossed the user boundary");
    assert.equal(employers[0]!.grants, 1, "the per-employer grant count crossed the boundary");

    const grants = await scope.store.reports.grantRecords();
    assert.equal(grants.length, 1, "a grant read crossed the user boundary");
    assert.equal(grants[0]!.employer, own.employer.name);

    /* AND NAMING THE OTHER MEMBER'S ROW DOES NOT WIDEN THE DOOR. Every id below
       exists — it is the other scope's, and it came back from a write a moment
       ago — so an unscoped predicate would answer about it. `src/lib/scope.ts` §
       requireOwned: the answer for another user's row has to be
       indistinguishable from the answer for one that does not exist. */
    assert.deepEqual(await scope.store.reports.categorySubtree(other.category.id), [],
      "the subtree walk answered about another member's category");
    assert.equal(await scope.store.employers.find(other.employer.id), undefined,
      "an employer lookup answered about another member's company");
    assert.equal(await scope.store.categories.find(other.category.id), undefined,
      "a category lookup answered about another member's row");

    const filed = await scope.store.reports.transactionPage({
      view: "all", q: null, categoryId: other.category.id, accountId: null,
      from: null, to: null, direction: null, kind: null, bucket: null,
    }, 50, 0);
    assert.deepEqual(filed, [],
      "filtering by another member's category returned rows");

    /* AND THE BULK WRITES REFUSE IT TOO, WHICH THE READS ABOVE DO NOT COVER.
       `remove`, `setBucket`, `reparent` and `reorder` take an ARRAY of ids and,
       unlike `update`, deliberately do not throw on a row that is not there —
       `src/domain/categories.ts` argues why: they are set operations derived
       from a preview, and refusing the whole merge over an id that has since
       gone would refuse the operation the reader asked for. Which means the
       ONLY thing standing between them and another member's rows is the
       `user_id` predicate, and a missing one is silent: the merge would appear
       to work and would delete somebody else's category.

       THIS IS THE SHAPE THE EPIC ALREADY FOUND ONCE — "a port that let one user
       write into another's account", where "both adapters were equally wrong,
       which is precisely the class of defect a parity suite cannot see". It is
       seen here because the assertion is about the OTHER scope's row surviving,
       which is true on neither adapter if the predicate is gone. */
    await scope.store.categories.remove([other.category.id]);
    await scope.store.categories.setBucket([other.category.id], "fixed");
    await scope.store.categories.reparent([other.category.id], null, "fixed");
    await scope.store.categories.reorder([other.category.id]);
    await scope.store.transactions.recategorise([other.category.id], null);
    await scope.store.splits.recategorise([other.category.id], null);
    await scope.store.rules.recategorise([other.category.id], null);
    await scope.store.grants.remove(9_999_999);
    await scope.store.liquidations.remove(9_999_999);
    await scope.store.tranches.remove(9_999_999);

    /* A BUDGET IS THE ONE WRITE HERE THAT REFUSES RATHER THAN MISSING, and the
       difference is the foreign key. The seven above delete or update nothing
       and are silent about it, which is right: they are set operations. A budget
       INSERTS a row, and `budgets.category_id` references `categories.id`
       without checking whose category it is — so before khipu-private#145's guard this
       succeeded and left a row carrying this member's id against the other's
       category. Nothing read it, because both budget reads join on
       `b.user_id = c.user_id`, which is what made it worth refusing rather than
       leaving: an orphan nobody sees is an orphan nobody fixes. */
    await assert.rejects(
      () => scope.store.budgets.set(other.category.id, 123),
      /Not found, or not yours/,
      "a budget was written against another member's category",
    );
    await assert.rejects(
      () => scope.store.budgets.setIfAbsent(other.category.id, 123),
      /Not found, or not yours/,
      "the merge path wrote a budget against another member's category",
    );
    /* `clear` NEEDS NO GUARD AND HAS NONE: its WHERE clause carries the user id,
       so another member's row is not found — which is the right answer for a
       delete, exactly as `./accounts.ts` § remove says. */
    await scope.store.budgets.clear(other.category.id);
  }

  /* CHECKED AFTER BOTH PASSES, so neither member's writes above are still in
     flight when the other's rows are read back. Every field the seven writes
     could have touched is asserted, because each of them is a different
     predicate that could be the one missing. */
  for (const [scope, own] of [[a, mine], [b, theirs]] as const) {
    const [row] = await scope.store.reports.categoryRows();
    assert.ok(row, "the other member's bulk writes removed this member's category");
    assert.equal(row.id, own.category.id);
    assert.equal(row.bucket, "variable", "another member's setBucket reached this row");
    assert.equal(row.parentId, null);
    assert.equal(row.transactions, 1, "another member's recategorise reached this row");
    assert.equal(row.rules, 1, "another member's rule recategorise reached this row");
    assert.equal(row.budget, null, "another member's budget write reached this row");
  }

  /* THE COMPOSED FIGURE IS THE SUM, which is the whole point of the shape: the
     household reading adds two per-member answers rather than running one wider
     query. Two entries, not one — `src/domain/reporting.ts` § CurrencyMatch is
     explicit that a single figure across currencies is the assumption that put
     R$10,000 on a euro chart, and the same rule applies across MEMBERS. */
  const per = await Promise.all([a, b].map(async (scope) =>
    (await scope.store.reports.transactionMatches({
      view: "all", q: null, categoryId: null, accountId: null,
      from: null, to: null, direction: null, kind: null, bucket: null,
    })).reduce((n, m) => n + m.amount, 0)));
  assert.deepEqual(per, [-100, -7], "a per-member reading is not the member's own figure");
  assert.equal(per[0]! + per[1]!, -107, "the composed total is not the sum of its members");

  for (const [scope, own] of [[a, mine], [b, theirs]] as const) {
    await scope.store.employers.remove(own.employer.id);
    await scope.store.accounts.remove(own.account.id);
    await scope.store.categories.remove([own.category.id]);
  }
});

test("AN IDENTITY IS RESOLVED WITHOUT ONE, which is the port khipu-private#149 needed", async () => {
  /* THE SEAM THAT PRODUCES A SCOPE, on both adapters.

     `src/lib/auth/current.ts` was the last module in the app reading the SQLite
     query builder off a scope, and it could not stop until this existed: every
     other repository is built FOR a user id, and this is the code that answers
     which one. `src/domain/identity.ts` carries the argument.

     THE ROW IS THREE COLUMNS AND THE FOURTH IS THE POINT. `wrapped_dek` is the
     key material that makes a stored credential readable, and a projection that
     widened to `select()` would hand it to a caller with no identity — silently,
     since nothing downstream would fail on an extra field. So the shape is
     asserted, not just the values. */
  const { shared } = globalScope();
  const sub = `auth0|${randomUUID()}`;
  const email = `${randomUUID()}@example.test`;

  const made = await shared.identities.create({ auth0Sub: sub, email, lastSeenAt: 1 });
  assert.deepEqual(Object.keys(made).sort(), ["auth0Sub", "email", "id"],
    "an Identity grew a column — `wrapped_dek` is one widening away");
  assert.equal(typeof made.id, "string");

  /* `bySub` is the read a request authenticates by, so it also carries the moment before which
     none of the user's credentials counts (ADR-0040): null until something ended them. */
  assert.deepEqual(await shared.identities.bySub(sub), { ...made, sessionsValidAfter: null });
  /* BOTH SPELLINGS OF `--user`, AND THE ID ONE IS NOT DECORATION: on Postgres an
     `id` column declared `uuid` would make an email compared against it an
     invalid-input ERROR rather than a miss, so `--user ada@example.test` would
     abort instead of falling through. Ids are `text` on both adapters. */
  assert.deepEqual(await shared.identities.named(made.id), made);
  assert.deepEqual(await shared.identities.named(email), made);
  assert.equal(await shared.identities.named(`${randomUUID()}@nobody.test`), undefined);

  /* THE ADOPTION READ. `all()` is the one deliberately cross-user read in the
     app — `userIdForAuth0Sub` adopts a pre-Auth0 row only when it is the ONLY
     row, because with two users "first to sign in wins" hands one person's
     finances to whoever authenticated first. Asserted as membership rather than
     as a count: the store is shared across all fifty test files. */
  const all = await shared.identities.all();
  assert.ok(all.some((i) => i.id === made.id), "a created identity is not in all()");

  /* AND THE REFUSAL, WHICH IS THE BRANCH THAT MATTERS. By the time this runs the
     store holds many users, so sole-user mode has no answer — and the honest
     output is the COUNT for the caller to refuse with, not a guess. A version
     that returned the first row would pass every other assertion in this file. */
  const sole = await shared.identities.ensureSole();
  assert.ok("ambiguous" in sole && sole.ambiguous > 1,
    `ensureSole picked a user out of ${all.length}: ${JSON.stringify(sole)}`);

  const before = await shared.identities.unclaimed();
  assert.equal(typeof before, "number",
    "a bigint arrived as a string — `count(*)::int` is missing on Postgres");

  /* CLAIMING IS THE SELF-HOSTED UPGRADE PATH: a row created before Auth0 was
     configured carries a null subject and all of the data, and signing in must
     attach the subject rather than mint a second user and present an empty app. */
  const orphan = await shared.identities.create({});
  assert.equal(orphan.auth0Sub, null);
  assert.equal(await shared.identities.unclaimed(), before + 1);

  const claimSub = `auth0|${randomUUID()}`;
  await shared.identities.claim(orphan.id, claimSub, { email: "claimed@example.test" });
  assert.equal((await shared.identities.bySub(claimSub))?.id, orphan.id);
  assert.equal(await shared.identities.unclaimed(), before,
    "the claimed row is still counted as waiting");

  await shared.identities.touch(orphan.id, 4242);
  assert.equal((await scopeFor(orphan.id).store.users.current())?.lastSeenAt, 4242);
});

after(async () => {
  /* THE FIXTURES ARE REMOVED BECAUSE THE STORE OUTLIVES THIS FILE. Both
     adapters share one store for the whole run — `.tmp/test.db` across fifty
     files, one Postgres schema across the same — so rows left here are rows the
     next file counts. `scripts/test-db.ts` rebuilds the store from the
     migration chain on every run, so this is about the files after this one and
     not about the next run.

     THE ACCOUNTS ARE ENOUGH, and that is the schema's design rather than a
     shortcut: `transactions.account_id` references `accounts.id` with
     `ON DELETE CASCADE`, declared once in each schema file so the two cannot
     drift, so removing an account takes its transactions with it. The two
     `users` rows are left behind — they hold a name and an email and are
     counted by nothing, and there is deliberately no `users.remove` on the
     port: deleting a user is not something this app does, and a method that
     exists only for a test is a method somebody eventually calls in anger. */
  for (const scope of [owner, neighbour]) {
    for (const account of await scope.store.accounts.list()) {
      await scope.store.accounts.remove(account.id);
    }
  }
});

test("IDEMPOTENCY KEYS: RECORD SAYS WHETHER IT INSERTED, AND A KEY IS ONE USER'S — khipu-private#241", async () => {
  const owner = scopeFor(randomUUID());
  const neighbour = scopeFor(randomUUID());
  await owner.store.users.ensure({ email: `idem-${owner.userId}@example.invalid` });
  await neighbour.store.users.ensure({ email: `idem-${neighbour.userId}@example.invalid` });
  const entry = { operation: "op", key: "k", fingerprint: "f".repeat(64), response: "{\"a\":1}", createdAt: 1_000 };

  assert.equal(await owner.store.idempotency.record(entry), true);
  assert.equal(await owner.store.idempotency.record({ ...entry, response: "{}" }), false, "a clash inserts nothing");
  assert.equal((await owner.store.idempotency.find("op", "k"))?.response, "{\"a\":1}", "and changes nothing");
  assert.equal(await neighbour.store.idempotency.find("op", "k"), undefined);
  assert.equal(await neighbour.store.idempotency.record(entry), true, "the neighbour's key is its own");

  await owner.store.idempotency.deleteCreatedBefore(999);
  assert.ok(await owner.store.idempotency.find("op", "k"), "newer than the cutoff stays");
  await owner.store.idempotency.deleteCreatedBefore(1_000);
  assert.equal(await owner.store.idempotency.find("op", "k"), undefined, "at or before the cutoff goes");
  assert.ok(await neighbour.store.idempotency.find("op", "k"), "and only the owner's");
});

test("THE AUDIT LOG CAN BE READ BY ACTOR, SCOPED TO THE USER — khipu-private#241", async () => {
  const owner = scopeFor(randomUUID());
  const neighbour = scopeFor(randomUUID());
  await owner.store.users.ensure({ email: `aud-${owner.userId}@example.invalid` });
  await neighbour.store.users.ensure({ email: `aud-${neighbour.userId}@example.invalid` });
  const row = (actorId: string | null, t: number) => ({ actor: "PAT", actorId, operation: "x", target: null, recordedAt: t });
  await owner.store.audit.record(row("tok", 1));
  await owner.store.audit.record(row("other", 2));
  await owner.store.audit.record(row("tok", 3));
  await neighbour.store.audit.record(row("tok", 4));
  assert.deepEqual((await owner.store.audit.listByActor("tok", 10)).map((r) => r.recordedAt), [3, 1]);
  assert.equal((await owner.store.audit.listByActor("tok", 1)).length, 1);
});

test("THE AUDIT LOG ANSWERS 'WHAT HAS THIS OPERATION EVER TARGETED', SCOPED AND UNBOUNDED — ADR-0026", async () => {
  const owner = scopeFor(randomUUID());
  const neighbour = scopeFor(randomUUID());
  await owner.store.users.ensure({ email: `tg-${owner.userId}@example.invalid` });
  await neighbour.store.users.ensure({ email: `tg-${neighbour.userId}@example.invalid` });
  const row = (operation: string, target: string | null, t: number) =>
    ({ actor: "SESSION", actorId: null, operation, target, recordedAt: t });
  await owner.store.audit.record(row("updateTransaction", "transaction:1", 1));
  await owner.store.audit.record(row("updateTransaction", "transaction:1", 2));
  await owner.store.audit.record(row("updateTransaction", "transaction:2", 3));
  await owner.store.audit.record(row("updateTransaction", null, 4));
  await owner.store.audit.record(row("deleteRule", "rule:9", 5));
  await neighbour.store.audit.record(row("updateTransaction", "transaction:77", 6));
  assert.deepEqual((await owner.store.audit.targetsOf("updateTransaction")).sort(), ["transaction:1", "transaction:2"]);
  assert.deepEqual(await owner.store.audit.targetsOf("never"), []);
});

/* LAST ON PURPOSE: the tests above count `owner`'s accounts and transactions. */
test("A MANUAL INTERNAL FLAG SURVIVES A RE-IMPORT, and every other fact still refreshes", async () => {
  /* THE CONFLICT CLAUSE IS A CASE EXPRESSION, NOT A READ-THEN-WRITE, and it is
     written twice — once per dialect. So the claim is proved on whichever
     adapter is configured, and `npm run test:pg` proves the other. THREE ROWS,
     because the clause has three states and the dangerous bug is the one where
     all three behave the same:
       · `manual`   keeps `is_internal` AND `internal_reason`, but still takes
                    the statement's amount and description — a WHERE on the
                    conflict would have skipped the whole update and frozen
                    those too;
       · `adapter`  is refreshed, so a better adapter can un-flag its own row;
       · NULL       (every row from before the column) is refreshed, so the
                    importer's first word on it lands — UNLESS it carries the
                    mark a hand flag leaves (`manual_category`, no Category),
                    which ADR-0026 reads as `manual` and so must this clause:
                    guarding only `manual` let a re-sync clear every old
                    hand-marked transfer on a database the upgrade had not
                    reached. A hand-filed row WITH a Category is not that mark. */
  const account = await owner.store.accounts.create({ name: "B manual protection" });
  const stored = async (externalId: string) =>
    (await owner.store.transactions.list({ accountId: account.id })).find((t) => t.externalId === externalId)!;

  const manual = `manual-${randomUUID()}`;
  const adapterFlagged = `adapter-${randomUUID()}`;
  const legacy = `legacy-${randomUUID()}`;
  const legacyHandSet = `legacy-hand-${randomUUID()}`;
  const legacyFiled = `legacy-filed-${randomUUID()}`;
  const category = await owner.store.categories.create({
    name: "B filed", slug: `b-filed-${randomUUID()}`, bucket: "variable",
  });
  for (const externalId of [manual, adapterFlagged, legacy, legacyHandSet, legacyFiled]) {
    await owner.store.transactions.upsert({
      accountId: account.id, date: "2026-03-01", amount: -10, description: "first", externalId,
    });
  }
  // A person marks the first internal; an adapter flagged the second.
  await owner.store.transactions.reclassify((await stored(manual)).id, {
    isInternal: true, internalReason: "manual",
  });
  await owner.store.transactions.reclassify((await stored(adapterFlagged)).id, {
    isInternal: true, internalReason: "adapter",
  });
  // The third carries no reason, as every row did before the column existed.
  await owner.store.transactions.reclassify((await stored(legacy)).id, { isInternal: true });
  assert.equal((await stored(legacy)).internalReason, null);
  // Flagged by hand before the column existed: no reason, `manual_category`, no Category.
  await owner.store.transactions.reclassify((await stored(legacyHandSet)).id, {
    isInternal: true, manualCategory: true,
  });
  // Filed by hand under a Category, with an old flag beside it: not a hand flag.
  await owner.store.transactions.reclassify((await stored(legacyFiled)).id, {
    isInternal: true, manualCategory: true, categoryId: category.id,
  });

  // The statement now says: not internal, and the amount was corrected.
  for (const externalId of [manual, adapterFlagged, legacy, legacyHandSet, legacyFiled]) {
    await owner.store.transactions.upsert({
      accountId: account.id, date: "2026-03-01", amount: -12, description: "second",
      externalId, isInternal: false, internalReason: null,
    });
  }

  const m = await stored(manual);
  assert.equal(m.isInternal, true, "a re-import un-flagged a row a person marked internal");
  assert.equal(m.internalReason, "manual", "a re-import cleared the author of a manual flag");
  assert.equal(m.amount, -12, "a manual row stopped refreshing the facts the importer owns");
  assert.equal(m.description, "second");

  const h = await stored(legacyHandSet);
  assert.equal(h.isInternal, true, "a re-import un-flagged a row a person marked internal before reasons existed");
  assert.equal(h.internalReason, null, "the clause invented an author; attributing one is the upgrade's job");
  assert.equal(h.amount, -12, "a legacy hand-set row stopped refreshing the facts the importer owns");

  for (const externalId of [adapterFlagged, legacy, legacyFiled]) {
    const t = await stored(externalId);
    assert.equal(t.isInternal, false, "a non-manual flag was protected from the importer");
    assert.equal(t.internalReason, null);
    assert.equal(t.amount, -12);
  }

  // A non-manual row is not blocked from being flagged again, with its new author...
  await owner.store.transactions.upsert({
    accountId: account.id, date: "2026-03-01", amount: -12, description: "third",
    externalId: adapterFlagged, isInternal: true, internalReason: "rule",
  });
  const refreshed = await stored(adapterFlagged);
  assert.deepEqual([refreshed.isInternal, refreshed.internalReason], [true, "rule"]);

  // ...and a caller that names neither the flag nor a reason cannot clear a manual one.
  await owner.store.transactions.upsert({
    accountId: account.id, date: "2026-03-01", amount: -12, description: "fourth", externalId: manual,
  });
  assert.equal((await stored(manual)).internalReason, "manual");
});

test("RECLASSIFYING A ROW BACK TO COUNTABLE CLEARS WHO FLAGGED IT", async () => {
  const account = await owner.store.accounts.create({ name: "B reason cleared" });
  const row = await owner.store.transactions.create({
    accountId: account.id, date: "2026-03-02", amount: -5, description: "x",
    externalId: `clear-${randomUUID()}`, isInternal: true, internalReason: "netting",
  });
  assert.equal(row.internalReason, "netting");

  await owner.store.transactions.reclassify(row.id, { isInternal: false });
  const after = await owner.store.transactions.find(row.id);
  assert.equal(after?.isInternal, false);
  assert.equal(after?.internalReason, null, "a row that is not internal kept an author for the flag");

  // A reason named alongside the flag is written as given; a patch that does not
  // name the flag leaves the author alone.
  await owner.store.transactions.reclassify(row.id, { isInternal: true, internalReason: "own_name" });
  assert.equal((await owner.store.transactions.find(row.id))?.internalReason, "own_name");
  await owner.store.transactions.reclassify(row.id, { transferPeerAccountId: null });
  assert.equal((await owner.store.transactions.find(row.id))?.internalReason, "own_name",
    "a patch that does not name the flag changed its author");
});

/* --- #155 --- */
test("THE WINDOW'S SPENDING LINES: money out in the spend Buckets, with its text, and nothing else", async () => {
  /* A scope of its own, so the rows the tests above write are not in the window. */
  const s = scopeFor(randomUUID());
  await s.store.users.ensure({ name: "Window spend" });
  const account = await s.store.accounts.create({ name: "Current", institution: "parity", kind: "checking", currency: "EUR" });
  const food = (await s.store.categories.create({ name: "Food", slug: "food", bucket: "variable" })).id;
  const pay = await s.store.categories.create({ name: "Salary", slug: "salary", bucket: "income" });
  const row = (date: string, amount: number, description: string, extra: Record<string, unknown> = {}) =>
    s.store.transactions.create({
      accountId: account.id, date, amount, currency: "EUR", description, externalId: `ws-${randomUUID()}`, ...extra,
    });
  await row("2026-03-01", -12.5, "CAFE", { categoryId: food, counterparty: "Cafe Kante" });
  await row("2026-03-02", 3000, "SALARY", { categoryId: pay.id });
  await row("2026-03-03", -700, "To savings", { isInternal: true });
  await row("2026-02-28", -1, "BEFORE");
  await row("2026-04-01", -1, "AFTER");

  const lines = await s.store.reports.windowSpend([], "2026-03-01", "2026-03-31");
  assert.deepEqual(lines, [
    { date: "2026-03-01", description: "CAFE", counterparty: "Cafe Kante", spent: 12.5, currency: "EUR",
      institution: "parity", categoryId: food, category: "Food", bucket: "variable" },
  ]);

  /* The line a row with no Category falls on, and an account with no institution (#223). */
  const loose = await s.store.accounts.create({ name: "Loose", kind: "checking", currency: "EUR" });
  await s.store.transactions.create({
    accountId: loose.id, date: "2026-03-04", amount: -3, currency: "EUR", description: "KIOSK", externalId: `ws-${randomUUID()}`,
  });
  const after = await s.store.reports.windowSpend([], "2026-03-04", "2026-03-04");
  assert.deepEqual(after.map((l) => [l.institution, l.categoryId, l.category, l.bucket]), [["other", null, "Uncategorised", "variable"]]);
});
/* --- end #155 --- */

/* --- review fixes --- */
test("WHEN A ROUTE FIRST RECORDED A COUNTRY AND AN ORIGINAL AMOUNT, over all history, manual rows left out", async () => {
  const s = scopeFor(randomUUID());
  await s.store.users.ensure({ name: "Recording since" });
  const account = await s.store.accounts.create({ name: "Current", institution: "bunq", kind: "checking", currency: "EUR" });
  const row = (date: string, extra: Record<string, unknown> = {}) => s.store.transactions.create({
    accountId: account.id, date, amount: -1, currency: "EUR", description: date, externalId: `rs-${randomUUID()}`, ...extra,
  });
  await row("2025-01-01", { route: "api" });
  await row("2025-03-01", { route: "api", country: "DE" });
  await row("2025-02-01", { route: "api", country: "ES", isManual: true });
  await row("2025-06-01", { route: "api", originalAmount: -2, originalCurrency: "GBP" });
  await row("2024-12-01", { route: "statement" });

  assert.deepEqual(await s.store.reports.recordingSince([account.id]), [
    { accountId: account.id, institution: "bunq", route: "api", country: "2025-03-01", originalAmount: "2025-06-01" },
    { accountId: account.id, institution: "bunq", route: "statement", country: null, originalAmount: null },
  ]);
  assert.deepEqual(await s.store.reports.recordingSince([]), []);
});
/* --- end review fixes --- */

/* --- #137: the batched upsert, held to the one-row upsert it replaced in the importer --- */

test("A BATCH LEAVES EXACTLY WHAT ONE UPSERT PER ROW WOULD, counts and order included", async () => {
  /* THE ONE-ROW `upsert` IS THE SPECIFICATION HERE, so the same rows go through both,
     into two accounts, and the accounts have to match column for column. What is being
     hunted is absence: a field left out keeps the stored value, a null clears it, and a
     statement writing many rows has one SET clause for all of them. So each optional
     field is independently absent, null or set, keys repeat, and some rows were already
     there with a flag a person set. The generator is seeded, so a failure repeats. */
  let seed = 137;
  /* The HIGH bits of a 32-bit LCG, multiplied with `Math.imul`: the low ones cycle in a
     few hundred steps, and a float product of these two numbers drops the digits that differ. */
  const next = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16) % n;
  const pick = <T,>(values: readonly T[]): T => values[next(values.length)]!;
  const category = await owner.store.categories.create({
    name: "B batch", slug: `b-batch-${randomUUID()}`, bucket: "variable",
  });
  const subscription = await owner.store.subscriptions.create({ name: "B batch" });
  const optional = {
    currency: ["EUR", "USD"], counterparty: ["A shop", null], categoryId: [category.id, null],
    isInternal: [true, false], internalReason: ["manual", "adapter", "rule", null],
    transferPeerAccountId: ["peer", null], securityId: ["IE00TEST0137", null], quantity: [2.5, null],
    pricePerShare: [10, null], movement: ["trade", "transfer", null], ruleId: [7, null],
    manualCategory: [true, false], isManual: [true, false], subscriptionLocked: [true, false],
    note: ["a note", null], taxOf: ["pay-1", null], taxCountry: ["US", null], paidOn: ["US0000000137", null],
    country: ["NL", "PT", null], originalAmount: [-12.5, null], originalCurrency: ["GBP", null],
    route: ["api", "statement", null],
    subscriptionId: [subscription.id, null],
    // Small, so a row that left it to the database's clock is told apart below.
    importedAt: [1, 2, 3],
  } as const;
  const generate = (keys: number) => ({
    date: `2026-04-0${1 + next(9)}`, amount: -next(1000) / 4, description: `row ${next(1000)}`,
    externalId: `k${next(keys)}`,
    // Now and then a key present and `undefined`, which must read as absent too.
    ...Object.fromEntries(Object.entries(optional).flatMap(([key, values]) => {
      const dice = next(5);
      return dice < 2 ? [] : [[key, dice === 2 ? undefined : pick<unknown>(values)]];
    })),
  });

  const oneByOne = await owner.store.accounts.create({ name: "B one by one" });
  const batched = await owner.store.accounts.create({ name: "B batched" });
  const stored = async (accountId: string) =>
    (await owner.store.transactions.list({ accountId })).sort((a, b) => a.id - b.id)
      .map(({ id: _id, accountId: _accountId, importedAt, ...rest }) =>
        // The clock's own value differs between the two paths; a supplied one may not.
        ({ ...rest, importedAt: importedAt <= 3 ? importedAt : "clock" }));

  // Few keys: mostly repeats. Many: mostly new rows, over more than one statement.
  for (const [size, keys] of [[60, 12], [60, 12], [1300, 2000], [1300, 2000]] as const) {
    const rows = Array.from({ length: size }, () => generate(keys));
    // The fixture has to reach what it claims to: a second statement, and an explicit clear.
    if (size > 1000) assert.ok(new Set(rows.map((r) => r.externalId)).size > 500, "too few distinct keys");
    assert.ok(rows.some((r) => (r as { originalAmount?: unknown }).originalAmount === null) || size < 1000);
    let inserted = 0;
    for (const row of rows) {
      const one = await owner.store.transactions.upsert({ ...row, accountId: oneByOne.id });
      if (one.inserted) inserted++;
    }
    const many = await owner.store.transactions.upsertMany(rows.map((row) => ({ ...row, accountId: batched.id })));
    assert.deepEqual(many, { inserted, updated: size - inserted });
    assert.deepEqual(await stored(batched.id), await stored(oneByOne.id));
  }
});

test("CONCURRENT BATCHES FOR ONE ACCOUNT WAIT UNTIL THE FIRST UNIT COMMITS", async () => {
  const account = await owner.store.accounts.create({ name: "B batch concurrent" });
  const row = (externalId: string) => ({ accountId: account.id, externalId, date: "2026-04-01", amount: -1, description: "x" });
  let release!: () => void;
  let ready!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { ready = resolve; });
  const first = owner.store.transaction(async (tx) => {
    await tx.transactions.upsertMany([row("first")]);
    ready();
    await held;
  });
  await started;
  const second = owner.store.transactions.upsertMany([row("second")]);
  try {
    const result = await Promise.race([second.then(() => "finished"), new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 300))]);
    assert.equal(result, "waiting", "the second batch passed the first before it committed");
  } finally {
    release();
    await first;
    await second;
  }
  assert.equal((await owner.store.transactions.list({ accountId: account.id })).length, 2);
});

test("A BATCH CORRECTS THE CURRENCY AND CLEARS THE FOREIGN AMOUNT IT IS TOLD TO", async () => {
  /* STATED OUTRIGHT, not compared with `upsert`: the two share one conflict clause, so a
     column dropped from it leaves both equally stale and the comparison above still passes. */
  const account = await owner.store.accounts.create({ name: "B batch restated" });
  const base = { accountId: account.id, date: "2026-04-01", amount: -1, description: "x", externalId: "restated" };
  await owner.store.transactions.upsertMany([
    { ...base, currency: "EUR", originalAmount: -2, originalCurrency: "GBP" },
  ]);
  await owner.store.transactions.upsertMany([
    { ...base, currency: "USD", originalAmount: null, originalCurrency: null },
  ]);
  const [row] = await owner.store.transactions.list({ accountId: account.id });
  assert.deepEqual([row?.currency, row?.originalAmount, row?.originalCurrency], ["USD", null, null]);
});

test("TWO KEYS THE DATABASE STORES AS ONE ARE ONE ROW, and the later one wins", async () => {
  /* Text is stored as UTF-8, where a lone surrogate becomes U+FFFD: two strings here, one key there. */
  for (const [name, later] of [
    ["same fields", { amount: -2 }],
    ["different fields", { amount: -2, counterparty: "Second" }],
  ] as const) {
    const account = await owner.store.accounts.create({ name: `B surrogate, ${name}` });
    const base = { accountId: account.id, date: "2026-04-01", amount: -1, description: "x" };
    const counts = await owner.store.transactions.upsertMany([
      { ...base, externalId: "k\uD800" },
      { ...base, ...later, externalId: "k\uFFFD" },
    ]);
    assert.deepEqual(counts, { inserted: 1, updated: 1 }, name);
    assert.deepEqual((await owner.store.transactions.list({ accountId: account.id })).map((t) => t.amount), [-2], name);
  }
});

test("A BATCH IS CHECKED FOR OWNERSHIP PAST ONE STATEMENT'S WORTH OF ACCOUNTS", async () => {
  const s = scopeFor(randomUUID());
  await s.store.users.ensure({ name: "Many accounts" });
  const rowIn = (accountId: string) =>
    ({ accountId, date: "2026-04-01", amount: -1, description: "x", externalId: "many" });
  const mine: string[] = [];
  for (let i = 0; i < 501; i++) mine.push((await s.store.accounts.create({ name: `Many ${i}` })).id);
  const theirs = await neighbour.store.accounts.create({ name: "B batch past a statement" });

  await assert.rejects(
    () => s.store.transactions.upsertMany([...mine, theirs.id].map(rowIn)),
    /not yours/i,
  );
  assert.deepEqual(await s.store.transactions.list(), [], "written before the last account was checked");
  assert.deepEqual(await neighbour.store.transactions.list({ accountId: theirs.id }), []);
  assert.deepEqual(await s.store.transactions.upsertMany(mine.map(rowIn)), { inserted: 501, updated: 0 });

  // Postgres counts bound parameters in 16 bits, and the user id takes one of them.
  const unknown = Array.from({ length: 65_535 }, () => randomUUID());
  await assert.rejects(() => s.store.transactions.upsertMany(unknown.map(rowIn)), /not yours/i);
});

test("A BATCH NAMING ANOTHER READER'S ACCOUNT IS REFUSED WHOLE, on both adapters", async () => {
  const mine = await owner.store.accounts.create({ name: "B batch mine" });
  const theirs = await neighbour.store.accounts.create({ name: "B batch theirs" });
  const base = { date: "2026-04-01", amount: -1, description: "theirs", externalId: "shared" };
  await neighbour.store.transactions.upsert({ ...base, accountId: theirs.id });

  await assert.rejects(
    () => owner.store.transactions.upsertMany([
      { ...base, accountId: mine.id, description: "mine" },
      { ...base, accountId: theirs.id, description: "rewritten" },
    ]),
    /not yours/i,
  );
  assert.deepEqual(await owner.store.transactions.list({ accountId: mine.id }), [], "half the batch was written");
  const [kept] = await neighbour.store.transactions.list({ accountId: theirs.id });
  assert.equal(kept?.description, "theirs", "a batch rewrote another reader's row");
});

test("ONE KEY IN TWO ACCOUNTS IS TWO ROWS, and an empty batch is no work", async () => {
  const a = await owner.store.accounts.create({ name: "B batch a" });
  const b = await owner.store.accounts.create({ name: "B batch b" });
  const base = { date: "2026-04-01", amount: -1, description: "x", externalId: "same" };
  assert.deepEqual(
    await owner.store.transactions.upsertMany([{ ...base, accountId: a.id }, { ...base, accountId: b.id }]),
    { inserted: 2, updated: 0 },
  );
  assert.deepEqual(await owner.store.transactions.upsertMany([]), { inserted: 0, updated: 0 });
});

test("A BATCH THAT FAILS PARTWAY WRITES NONE OF IT, even outside a unit of work", async () => {
  const account = await owner.store.accounts.create({ name: "B batch atomic" });
  const rows = Array.from({ length: 700 }, (_, i) => ({
    accountId: account.id, date: "2026-04-01", amount: -1, externalId: `r${i}`,
    description: i === 650 ? null as unknown as string : "x",
  }));
  await assert.rejects(owner.store.transactions.upsertMany(rows));
  assert.deepEqual(await owner.store.transactions.list({ accountId: account.id }), []);
});
/* --- end #137 --- */
