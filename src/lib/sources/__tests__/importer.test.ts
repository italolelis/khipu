import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor } from "@/lib/scope";
import { SEED_RULES } from "@/lib/rules";
import { ingest, planImport } from "../importer";
import { readWarnings, toCheck } from "../warnings";
import type { FetchResult } from "../types";

/* ---------------------------------------------------------------------------
   The dry run must write nothing. Ever.

   This is the load-bearing property of the whole preview feature: it works by
   performing the real import inside a transaction and rolling it back, so if
   the rollback ever stops working the preview silently becomes an import.
   Nothing in the UI would look different.

   Runs against the real store on purpose — a mock would prove the mock rolls
   back. It writes nothing by construction, which is the thing being asserted.

   khipu-private#146 MOVED IT ONTO THE PORT, AND THAT IS WHAT MAKES THIS FILE RUN ON BOTH
   ADAPTERS. Every fixture and every count below goes through `Scope`, so
   `npm run test:pg` re-runs the same assertions against Postgres — which
   matters here more than almost anywhere, because two of them are about
   behaviour ADR-0004 records the dialects disagreeing on:

     · the dry run's rollback, which on Postgres is `BEGIN` on one pooled
       client and the store bound to it, and on SQLite is a manual `BEGIN` on
       the one shared connection. `src/domain/store.ts` § transaction argues
       both, and names the one hazard the SQLite side keeps.
     · "a re-import must not duplicate", which rests on an upsert reporting
       honestly whether it inserted. AGENTS.md § Traps → Persistence: "Upserts
       report `changes > 0` whether they inserted or updated." SQLite answers by
       snapshotting the key first; Postgres answers with `xmax = 0` in the
       RETURNING clause. Two mechanisms, one answer, and this file asserts the
       ANSWER — which is the only reason it can run on both.

   THE FIXTURE IS PER-RUN AND UNIQUE, because the store is shared across the
   whole run on both adapters: `.tmp/test.db` is one file for every test file
   and the Postgres schema is rebuilt once per run, not once per file. So the
   user id and the source id are fresh UUIDs and every count is scoped to them.
   A test asserting "there are two transactions" over the whole table would be
   asserting something about the other forty-nine files.
--------------------------------------------------------------------------- */

/** Unique per run, so no other file's rows can reach these counts. */
const TEST_USER = randomUUID();
const SOURCE = `test-source-${randomUUID().slice(0, 8)}`;

const scope = scopeFor(TEST_USER);

await scope.store.users.ensure({ name: "Importer", email: "importer-test@example.invalid" });

/* THE IMPORTER CLASSIFIES THROUGH THE RULES, SO THE FIXTURE NEEDS THEM. This
   was implicit for as long as the tests ran against the real database, which
   already had them installed — "a BUY is internal" was really asserting on that
   database's contents rather than on anything the test set up. It is planted
   through `rules.create` since khipu-private#146; `src/domain/rules.ts` defends a write
   whose first caller is a fixture, and this is the fixture. */
for (const r of SEED_RULES) {
  await scope.store.rules.create({
    pattern: r.pattern, matchField: "description",
    marksInternal: r.marksInternal ?? false, priority: r.priority ?? 100, note: r.note,
  });
}

const fixture: FetchResult = {
  accounts: [
    { externalId: "main", name: "Test account", kind: "brokerage", currency: "EUR", iban: null },
  ],
  transactions: [
    { externalId: "t1", accountExternalId: "main", date: "2020-01-02", amount: -100,
      currency: "EUR", description: "BUY Example Fund 1 @ 100", counterparty: "Example Fund",
      securityIsin: "IE00TEST0001", quantity: 1, pricePerShare: 100 },
    { externalId: "t2", accountExternalId: "main", date: "2020-02-02", amount: 5,
      currency: "EUR", description: "Dividend Example Fund", counterparty: "Example Fund" },
  ],
  holdings: [
    { accountExternalId: "main", name: "Example Fund", isin: "IE00TEST0001",
      value: 100, shares: 1, costBasis: 100 },
  ],
  warnings: ["a warning from the adapter"],
};

/**
 * What this scope owns, counted through the port.
 *
 * SCOPED TO THIS TEST'S OWN USER, which is why it is `reports.counts()` and the
 * repositories rather than `SELECT count(*)`. Counting globally made the
 * assertions depend on every other file sharing the store — the isolation suite
 * creating an account was enough to fail "the dry run modified the database",
 * pointing at entirely the wrong thing.
 *
 * `securities` IS DELIBERATELY NOT COUNTED. It is global by design and this
 * fixture's ISIN is shared with whatever else the run has resolved, so a count
 * of it is a count of the suite rather than of this import. What the dry run
 * must not change is the scope's own rows, and `syncSecurities` is not part of
 * an import anyway.
 *
 * NEITHER IS `imports`, AND THAT ONE IS NOT A CHOICE. An audit row deliberately
 * does not cascade with the account it wrote to — the record that a run
 * happened has to outlive whatever it created — and there is no `imports.remove`
 * on the port, because deleting an audit trail is not something this app does.
 * So `removeFixture` cannot bring the count back, and a cleanup assertion that
 * included it would fail on the second test in the file for a reason that is
 * not a bug. `importRuns()` below is the separate reading, used where the
 * question is actually "did this write an audit row".
 */
async function counts() {
  const c = await scope.store.reports.counts();
  return {
    transactions: c.transactions,
    accounts: c.accounts,
    holdings: (await scope.store.holdings.list()).length,
  };
}

/** How many runs this scope has recorded, for the dry run's sake. */
async function importRuns(): Promise<number> {
  return (await scope.store.imports.list()).length;
}

test(`the importer answers, and it is the ${adapter} adapter answering`, () => {
  /* THE ADAPTER IS NAMED BECAUSE A PARITY SUITE THAT RAN TWICE ON THE SAME
     DATABASE WOULD PASS TWICE AND PROVE HALF AS MUCH. `store-parity.test.ts`
     makes the same assertion for the same reason: `npm run test:pg` sets
     `DATABASE_ADAPTER=postgres`, and if that were ever dropped from the command
     every file would go green against SQLite while reporting Postgres. */
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

test("planImport writes nothing", async () => {
  const before = await counts();
  /* THE AUDIT ROW IS COUNTED HERE AND NOWHERE ELSE, because this is the one
     test where it is the point: `persist` records a run, and the dry run must
     not leave one. An import that was never accepted showing in `/import`'s
     history is a Statement the reader never imported. */
  const runsBefore = await importRuns();

  await planImport(scope, SOURCE, fixture, { fileName: "fixture.csv" });

  assert.deepEqual(await counts(), before, "the dry run modified the database");
  assert.equal(await importRuns(), runsBefore,
    "the dry run left an audit row, so a preview appears in the import history");
});

test("planImport reports what the import would do", async () => {
  const plan = await planImport(scope, SOURCE, fixture, { fileName: "fixture.csv" });

  assert.equal(plan.summary.inserted, 2, "both rows are new");
  assert.equal(plan.summary.existing, 0);
  assert.deepEqual(plan.range, { from: "2020-01-02", to: "2020-02-02" });
  assert.equal(plan.accounts.length, 1);
  assert.equal(plan.accounts[0]!.isNew, true);

  const h = plan.holdings.find((x) => x.isin === "IE00TEST0001");
  assert.ok(h, "the incoming holding appears in the plan");
  assert.equal(h!.status, "new");
  assert.equal(h!.after, 1);
  assert.equal(h!.before, undefined);

  // Adapter warnings must survive into the preview — they are often the
  // reason not to proceed.
  assert.ok(plan.summary.warnings.includes("a warning from the adapter"));
});

test("THE PLAN IS COMPUTED FROM INSIDE THE TRANSACTION, on both adapters", async () => {
  /* THE ASSERTION khipu-private#146 ADDED, AND IT IS THE ONE A TRANSLITERATION WOULD HAVE
     FAILED SILENTLY ON POSTGRES. `planImport` writes and then READS the depot
     back to work out what changed — `after` in that function. On SQLite the
     shared connection sees its own uncommitted rows, so any read works. On
     Postgres a read through a different pooled client cannot see them under
     read-committed, so the "after" snapshot would be identical to "before" and
     every position would report `unchanged`.

     So this asserts the holding is reported as NEW WITH ITS SHARE COUNT, on a
     store where the position does not exist yet. That is only possible if
     `tx.reports` ran on the transaction's own client, which is why
     `postgresReporting` takes one. */
  const before = await counts();
  const plan = await planImport(scope, SOURCE, fixture, {});

  const h = plan.holdings.find((x) => x.isin === "IE00TEST0001");
  assert.equal(h?.status, "new",
    "the plan read the depot from outside its own transaction, so the import "
    + "it had just performed was invisible to it");
  assert.equal(h?.after, 1, "the share count came back from the uncommitted row");
  assert.equal(plan.summary.inserted, 2);

  assert.deepEqual(await counts(), before, "and it still wrote nothing");
});

test("a trade is marked internal, so a purchase is never counted as spending", async () => {
  const plan = await planImport(scope, SOURCE, fixture, {});
  assert.ok(plan.summary.internal >= 1, "the BUY row should be internal");
});

test("planImport is repeatable — no state leaks between runs", async () => {
  const a = await planImport(scope, SOURCE, fixture, {});
  const b = await planImport(scope, SOURCE, fixture, {});
  assert.equal(a.summary.inserted, b.summary.inserted);
  assert.equal(a.summary.existing, b.summary.existing);
});

test("committing then previewing again reports the rows as already present", async (t) => {
  const before = await counts();
  try {
    await ingest(scope, SOURCE, fixture, { fileName: "fixture.csv" });
    const plan = await planImport(scope, SOURCE, fixture, {});
    assert.equal(plan.summary.inserted, 0, "a re-import must not duplicate");
    assert.equal(plan.summary.existing, 2);
    assert.equal(
      plan.holdings.find((x) => x.isin === "IE00TEST0001")?.status, "unchanged",
      "the same file must leave positions untouched",
    );
  } finally {
    await removeFixture();
    assert.deepEqual(await counts(), before, "cleanup left rows behind");
    t.diagnostic("cleaned up");
  }
});

test("A RE-IMPORT OF THE WHOLE STATEMENT PRODUCES NO NEW ROWS, on both adapters", async (t) => {
  /* khipu-private#146'S HEADLINE CRITERION, DRIVEN THROUGH THE IMPORTER RATHER THAN THROUGH
     THE UPSERT. `store-parity.test.ts` proves `transactions.upsert` answers
     `inserted` honestly on both adapters; this proves the property the app
     actually depends on — that importing the same file twice leaves the same
     number of rows — through the entry point a reader presses a button on.

     AGENTS.md § Non-negotiables: "Import is idempotent on
     `(account_id, external_id)`. Re-importing an overlapping export must never
     double-count." The index that enforces it is `tx_account_external`, unique
     on that pair and deliberately WITHOUT `user_id`. Drop that index and this
     assertion goes red on both adapters — which is how it was checked. */
  const before = await counts();
  try {
    const first = await ingest(scope, SOURCE, fixture, { fileName: "one.csv" });
    const afterFirst = await counts();
    assert.equal(first.inserted, 2, "the first import of a statement is two new rows");
    assert.equal(afterFirst.transactions, before.transactions + 2);

    const second = await ingest(scope, SOURCE, fixture, { fileName: "two.csv" });
    assert.equal(second.inserted, 0, "the second import claimed rows were new");
    assert.equal(second.existing, 2, "and it did not recognise them as repeats");

    const afterSecond = await counts();
    assert.equal(
      afterSecond.transactions, afterFirst.transactions,
      "re-importing the same statement added rows — the idempotency key is not holding",
    );
    assert.equal(
      afterSecond.holdings, afterFirst.holdings,
      "the depot grew on a re-import; holdings are a snapshot, not a log",
    );
    assert.equal(afterSecond.accounts, afterFirst.accounts,
      "a second import of one statement created a second account for it");

    /* THE THIRD IMPORT IS THE ONE THAT CATCHES A SNAPSHOT GONE STALE. The
       SQLite adapter answers `inserted` by reading the key BEFORE the write, so
       a bug that read it once and cached it would still report correctly on the
       second import and wrongly on the third. */
    const third = await ingest(scope, SOURCE, fixture, { fileName: "three.csv" });
    assert.equal(third.inserted, 0);
    assert.equal((await counts()).transactions, afterFirst.transactions);
  } finally {
    await removeFixture();
    assert.deepEqual(await counts(), before, "cleanup left rows behind");
    t.diagnostic("cleaned up");
  }
});

test("A RE-IMPORT REFRESHES THE FACTS THE IMPORTER OWNS, and only those", async (t) => {
  /* khipu-private#146: "A re-import still refreshes the facts the importer owns, rather than
     freezing rows under an earlier mapping." AGENTS.md § Traps → Persistence
     states the failure: "An import must refresh the facts it owns. Only
     updating one field on conflict freezes rows under an earlier, worse mapping
     forever." It is not hypothetical — Trading 212 dividends first landed
     labelled `VUSAl_EQ` and stayed that way even after the adapter learned the
     instrument's real name, splitting one payer into two in every downstream
     analysis.

     WHAT IS OWNED IS `IMPORTER_OWNS` IN BOTH ADAPTERS: date, amount, currency,
     description, counterparty and `is_internal`. Widen that list and the
     enrichment test below goes red; narrow it and this one does. */
  const before = await counts();
  try {
    await ingest(scope, SOURCE, fixture, {});

    const corrected: FetchResult = {
      ...fixture,
      transactions: [
        { ...fixture.transactions[0]! },
        { externalId: "t2", accountExternalId: "main", date: "2020-02-03", amount: 7.5,
          currency: "EUR", description: "Dividend, corrected", counterparty: "Example Fund plc" },
      ],
    };
    const again = await ingest(scope, SOURCE, corrected, {});
    assert.equal(again.inserted, 0, "the corrected row was treated as a new one");

    const rows = await scope.store.transactions.list();
    const dividend = rows.find((r) => r.externalId === "t2");
    assert.ok(dividend, "the dividend row is gone");
    assert.equal(dividend.amount, 7.5, "the importer owns the amount and did not refresh it");
    assert.equal(dividend.date, "2020-02-03", "the importer owns the date and did not refresh it");
    assert.equal(dividend.description, "Dividend, corrected");
    assert.equal(dividend.counterparty, "Example Fund plc",
      "the counterparty froze under the earlier mapping — this is the VUSAl_EQ failure");
  } finally {
    await removeFixture();
    assert.deepEqual(await counts(), before, "cleanup left rows behind");
    t.diagnostic("cleaned up");
  }
});

test("THE KIND OF SHARE MOVEMENT IS PERSISTED, AND A RE-IMPORT REFRESHES IT (khipu-private#99)", async (t) => {
  /* A row imported before the column existed has NULL. The adapter's next pass
     over the same row must fill it in (an import refreshes the facts it owns),
     and a source with no opinion (undefined) must not clear what is there. */
  const before = await counts();
  const row = (movement?: "trade" | "transfer") => ({
    accounts: fixture.accounts, holdings: [], warnings: [],
    transactions: [{
      externalId: "m1", accountExternalId: "main", date: "2020-03-03", amount: 0,
      currency: "EUR", description: "Delivery Example Fund", counterparty: "Example Fund",
      securityIsin: "IE00TEST0001", quantity: -1, pricePerShare: 100, movement,
    }],
  });
  const read = async () =>
    (await scope.store.transactions.list()).find((r) => r.externalId === "m1")?.movement;
  try {
    await ingest(scope, SOURCE, row(undefined), {});
    assert.equal(await read(), null, "a source with no opinion must leave it unknown");
    await ingest(scope, SOURCE, row("transfer"), {});
    assert.equal(await read(), "transfer", "a re-import did not refresh the kind");
    await ingest(scope, SOURCE, row(undefined), {});
    assert.equal(await read(), "transfer", "silence from the source cleared a recorded kind");
  } finally {
    await removeFixture();
    assert.deepEqual(await counts(), before, "cleanup left rows behind");
    t.diagnostic("cleaned up");
  }
});

test("AN ACCOUNT'S KIND IS THE ADAPTER'S FIRST GUESS, AND THEN IT IS THE READER'S", async (t) => {
  /* Found in testing: a bank's savings account named "Emergency Funds" arrived
     as `checking` — bunq's adapter guessed the kind from the account's NAME —
     and the health score's emergency-fund check, which counts savings accounts
     only, read it as nothing. Fixing it on the Accounts page lasted until the
     next sync, because the import wrote its guess back over the reader's
     choice on every run. A kind is a classification, not a fact the bank
     states, and a manual answer outranks a computed one (AGENTS.md). */
  const before = await counts();
  try {
    await ingest(scope, SOURCE, fixture, {});
    const [account] = (await scope.store.accounts.list()).filter((a) => a.institution === SOURCE);
    assert.equal(account!.kind, "brokerage", "a new account takes the adapter's kind");
    await scope.store.accounts.update(account!.id, { kind: "savings" });

    await ingest(scope, SOURCE, fixture, {});
    const after = (await scope.store.accounts.find(account!.id))!;
    assert.equal(after.kind, "savings", "the next import put its guess back over the reader's choice");
  } finally {
    await removeFixture();
    assert.deepEqual(await counts(), before, "cleanup left rows behind");
    t.diagnostic("cleaned up");
  }
});

test("PRICE ENRICHMENT SURVIVES A RE-IMPORT, on both adapters", async (t) => {
  /* khipu-private#146: "Price enrichment is not overwritten by a re-import." This is the
     TRANSACTION-level half of that claim; the holding-level half is
     `enrichment-survives-reimport.test.ts`.
   *
   * AND IT IS A DEFECT THE MIGRATION FIXED RATHER THAN A PROPERTY IT KEPT. The
   * conflict clause this importer used to carry set `security_id`, `quantity`
   * and `price_per_share` FROM THE INCOMING ROW — and for a bank adapter those
   * are all `null`, because a bank statement does not know what a payment
   * bought. So every re-import of a bunq statement silently wiped the coin,
   * quantity and price the crypto import had attached to the debit that bought
   * it. `IMPORTER_OWNS` excludes all three, which is what closes it.
   *
   * IT TAKES TWO MUTATIONS TO TURN THIS RED, and finding that out is the reason
   * the claim is stated this carefully. There are two independent guards and
   * either alone holds: `IMPORTER_OWNS` excludes the three keys, and
   * `importerFacts` drops any key the importer passed as `undefined` — which is
   * what it passes for a column a bank statement knows nothing about. Widening
   * `IMPORTER_OWNS` on its own leaves this green. Widening it AND restoring the
   * importer's pre-#146 `?? null` spelling turns exactly this test red, on both
   * adapters, with everything else in the file still passing. Checked, in that
   * order, rather than reasoned about — and recorded because the first attempt
   * at this comment claimed the single mutation was enough and it is not. */
  const before = await counts();
  try {
    await ingest(scope, SOURCE, fixture, {});

    const rows = await scope.store.transactions.list();
    const dividend = rows.find((r) => r.externalId === "t2")!;
    assert.equal(dividend.securityId, null,
      "the fixture's dividend row carries no instrument, which is the state this test needs");

    /* SOMETHING ELSE ENRICHES IT — the same three columns and the same method
       the crypto import uses on a bank debit. */
    await scope.store.transactions.enrich(dividend.id, {
      securityId: "coin:TEST", quantity: 0.25, pricePerShare: 30,
    });

    // And the bank statement is imported again, knowing nothing about any of it.
    const again = await ingest(scope, SOURCE, fixture, {});
    assert.equal(again.inserted, 0);

    const after = (await scope.store.transactions.list()).find((r) => r.externalId === "t2")!;
    assert.equal(after.id, dividend.id, "the re-import replaced the row rather than updating it");
    assert.equal(after.securityId, "coin:TEST",
      "the re-import cleared the instrument a later pass had attached");
    assert.equal(after.quantity, 0.25, "the re-import cleared the quantity");
    assert.equal(after.pricePerShare, 30, "the re-import cleared the price");
    // …while still refreshing what it does own.
    assert.equal(after.amount, 5, "the importer stopped owning the amount");
  } finally {
    await removeFixture();
    assert.deepEqual(await counts(), before, "cleanup left rows behind");
    t.diagnostic("cleaned up");
  }
});

/* ---------------------------------------------------------------------------
   A warning outlives the import that raised it.

   THE IMPORT THAT WENT WRONG WAS NOT SILENT. The Trade Republic adapter named
   the transaction types it could not classify, the app showed the sentence
   once, and nothing kept it — so two years later there was no record that the
   very first import had said anything at all, while the row counts beside it
   were still there to be read.

   These assertions are about durability rather than about wording: after the
   import returns, the sentence is a row in the database, and the one that
   matters is separable from the ones every run repeats.
--------------------------------------------------------------------------- */

/** Verbatim shape from `adapters/traderepublic.ts`; the counts are invented. */
const UNRECOGNISED =
  "Unrecognised types: TAX_EXCHANGE (2×), FREE_DELIVERY (3×) — imported but not classified.";

const noisy: FetchResult = {
  ...fixture,
  warnings: [
    "9 positions reconstructed from trade history. Their value is COST BASIS, not market value.",
    UNRECOGNISED,
    "412 rows read. Columns: id, timestamp, type, amount, shares, isin",
  ],
};

/**
 * The warnings on the run this scope committed most recently.
 *
 * READ THROUGH THE PORT, NEWEST FIRST, WHICH IS WHAT `imports.list` PROMISES —
 * and it tie-breaks on `id` because `ran_at` is a second and three imports of
 * one fixture finish within one. The raw query this replaced ordered on `id`
 * alone for the same reason.
 */
async function lastStoredWarnings() {
  const [latest] = await scope.store.imports.list({ source: SOURCE, limit: 1 });
  return readWarnings(latest?.warnings);
}

test("A WARNING SURVIVES THE IMPORT AND CAN BE READ BACK AFTERWARDS", async (t) => {
  const before = await counts();
  try {
    await ingest(scope, SOURCE, noisy, { fileName: "fixture.csv" });
    const stored = await lastStoredWarnings();

    assert.ok(stored.length > 0, "the import recorded nothing about what it complained of");
    assert.ok(stored.some((w) => w.grade === "routine"),
      "the routine ones are kept too — graded is not the same as filtered");
  } finally {
    await removeFixture();
    assert.deepEqual(await counts(), before, "cleanup left rows behind");
    t.diagnostic("cleaned up");
  }
});

test("THE UNRECOGNISED-TYPE WARNING IS RETRIEVABLE, and separable from the routine ones", async (t) => {
  const before = await counts();
  try {
    await ingest(scope, SOURCE, noisy, { fileName: "fixture.csv" });

    assert.deepEqual(toCheck(await lastStoredWarnings()).map((w) => w.text), [UNRECOGNISED],
      "the one sentence that meant the data was wrong is the one a reader is handed");
  } finally {
    await removeFixture();
    assert.deepEqual(await counts(), before, "cleanup left rows behind");
    t.diagnostic("cleaned up");
  }
});

/**
 * Everything the fixture wrote, removed.
 *
 * THROUGH THE PORT, AND THE ACCOUNTS ARE ENOUGH FOR THREE OF THE FOUR TABLES.
 * `transactions`, `balances` and `holdings` all reference `accounts.id` with
 * `ON DELETE CASCADE`, declared once in each schema file so the two cannot
 * drift — so removing the account takes them with it. `store-parity.test.ts`
 * relies on the same cascade and says so.
 *
 * THE `imports` ROWS ARE LEFT BEHIND, AND `counts()` LEAVES THEM OUT FOR THAT
 * REASON. An audit row deliberately does not cascade with the account it wrote
 * to, there is no `imports.remove` on the port, and the user id is unique to
 * this run — so nothing else in the suite can see them and nothing here needs
 * to. `counts()` says why at greater length.
 */
async function removeFixture(): Promise<void> {
  for (const account of await scope.store.accounts.list()) {
    await scope.store.accounts.remove(account.id);
  }
}

after(async () => {
  /* THE FIXTURE IS REMOVED BECAUSE THE STORE OUTLIVES THIS FILE: `.tmp/test.db`
     is one file for every test file and the Postgres schema is rebuilt once per
     run. The `users` row and the rules are left behind — they are counted by
     nothing, the user id is unique to this run, and there is deliberately no
     `users.remove` or `rules.remove` on the port. */
  await removeFixture();
});

test("A COIN'S TRADE KEEPS ITS KEY'S CASE, so it meets the coin's holding", async (t) => {
  /* THE SECURITY ID WAS UPPERCASED ON THE WAY IN, WHATEVER IT WAS. Right for an
     ISIN — uppercase by convention, and two brokers must not file one twice —
     and wrong for `coin:BTC`, which `prices/sync.ts` mints for the coin's
     HOLDING with its case intact. So a coin traded through this path would be
     filed as `COIN:BTC` against a holding on `coin:BTC`: two securities for one
     coin, and the trades that give it a cost basis and a return never meet the
     position they explain. `sync.ts` records that exact failure once already.

     No adapter reached it before Kraken, because bunq's crypto bypasses the
     generic importer. Both halves are asserted: the fix must not stop an ISIN
     arriving in lower case being normalised. */
  const before = await counts();
  try {
    await ingest(scope, SOURCE, {
      accounts: [{ externalId: "spot", name: "Exchange", kind: "brokerage", currency: "EUR", iban: null }],
      transactions: [
        { externalId: "c1", accountExternalId: "spot", date: "2026-01-02", amount: -100,
          currency: "EUR", description: "BUY BTC 0.001 @ 100000", securityIsin: "coin:BTC",
          quantity: 0.001, pricePerShare: 100_000 },
        { externalId: "s1", accountExternalId: "spot", date: "2026-01-03", amount: -50,
          currency: "EUR", description: "BUY Example Fund 1 @ 50", securityIsin: "ie00b4l5y983",
          quantity: 1, pricePerShare: 50 },
      ],
      holdings: [], warnings: [],
    }, {});

    const rows = await scope.store.transactions.list();
    assert.equal(rows.find((r) => r.externalId === "c1")?.securityId, "coin:BTC",
      "the coin's trade was filed under a second, upper-cased key");
    assert.equal(rows.find((r) => r.externalId === "s1")?.securityId, "IE00B4L5Y983",
      "an ISIN arriving in lower case is no longer normalised");
  } finally {
    await removeFixture();
    assert.deepEqual(await counts(), before, "cleanup left rows behind");
    t.diagnostic("cleaned up");
  }
});

test("AN API THAT SAYS ITS LIST IS COMPLETE CAN SAY 'NOTHING HELD', and a file still cannot", async (t) => {
  /* The replace is skipped for an empty list, deliberately: "an empty file is
     not the statement 'everything has been sold' — most statements simply
     carry no positions at all". True for a file, and wrong for Kraken, whose
     successful Balance call listing no coins IS that statement. Without a way
     to say so, selling the last coin left it in net worth for ever, at its
     last shares and value.

     So the source opts in, per result, with `holdingsComplete`. Both halves
     are asserted: an empty list WITHOUT the flag must still leave the depot
     alone, or every statement with no positions would wipe it. */
  const before = await counts();
  const withCoin: FetchResult = {
    accounts: [{ externalId: "spot", name: "Exchange", kind: "brokerage", currency: "EUR", iban: null }],
    transactions: [],
    holdings: [{ accountExternalId: "spot", name: "BTC", value: 100, shares: 0.001,
      assetClass: "crypto", symbolHint: "BTC" }],
    warnings: [],
  };
  const held = async () => (await scope.store.holdings.list()).filter((h) => h.name === "BTC").length;
  try {
    await ingest(scope, SOURCE, withCoin, {});
    assert.equal(await held(), 1);

    await ingest(scope, SOURCE, { ...withCoin, holdings: [] }, {});
    assert.equal(await held(), 1, "an empty list without the flag wiped the depot");

    await ingest(scope, SOURCE, { ...withCoin, holdings: [], holdingsComplete: true }, {});
    assert.equal(await held(), 0, "a complete, empty report left a coin that has been sold");
  } finally {
    await removeFixture();
    assert.deepEqual(await counts(), before, "cleanup left rows behind");
    t.diagnostic("cleaned up");
  }
});

test("THE IMPORTER SAYS WHO FLAGGED A ROW INTERNAL, AND A HAND-SET FLAG SURVIVES IT", async (t) => {
  /* `adapter` for a flag the statement's own structure gave, `rule` for one an
     approved Rule gave, NULL for a row that is not internal — written EXPLICITLY on
     every pass, so a re-import that stops flagging a row also stops naming an
     author. A `manual` flag is the one thing the conflict clause will not refresh. */
  const before = await counts();
  const at = (date: string) => ({
    accountExternalId: "main", date, currency: "EUR", counterparty: "Example",
  });
  const statement = (override: { adapterFlagsIt: boolean }): FetchResult => ({
    accounts: fixture.accounts, holdings: [], warnings: [],
    transactions: [
      // Structurally internal, and ALSO matched by the BUY rule: the adapter's word wins.
      { ...at("2020-04-01"), externalId: "r1", amount: -10, description: "BUY Example 1 @ 10", isInternal: override.adapterFlagsIt },
      // Only the rule flags it.
      { ...at("2020-04-02"), externalId: "r2", amount: -20, description: "BUY Example 2 @ 10" },
      // Nothing flags it.
      { ...at("2020-04-03"), externalId: "r3", amount: -30, description: "Coffee beans" },
    ],
  });
  const read = async (externalId: string) => {
    const r = (await scope.store.transactions.list()).find((x) => x.externalId === externalId)!;
    return [r.isInternal, r.internalReason];
  };
  try {
    await ingest(scope, SOURCE, statement({ adapterFlagsIt: true }), {});
    assert.deepEqual(await read("r1"), [true, "adapter"]);
    assert.deepEqual(await read("r2"), [true, "rule"]);
    assert.deepEqual(await read("r3"), [false, null]);

    // The adapter stops flagging r1: the rule still does, so the author changes with it.
    await ingest(scope, SOURCE, statement({ adapterFlagsIt: false }), {});
    assert.deepEqual(await read("r1"), [true, "rule"]);

    // A person marks r3 internal; the next import, which says it is not, leaves it.
    const r3 = (await scope.store.transactions.list()).find((x) => x.externalId === "r3")!;
    await scope.store.transactions.reclassify(r3.id, { isInternal: true, internalReason: "manual" });
    await ingest(scope, SOURCE, statement({ adapterFlagsIt: false }), {});
    assert.deepEqual(await read("r3"), [true, "manual"]);
  } finally {
    await removeFixture();
    assert.deepEqual(await counts(), before, "cleanup left rows behind");
    t.diagnostic("cleaned up");
  }
});
