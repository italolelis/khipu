import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { scopeFor } from "@/lib/scope";
import { setSplits, syncAllocationsView } from "@/db/allocations";

/* ---------------------------------------------------------------------------
   A Claimed transaction is a transaction a Property has taken as its own, and
   the SQLite VIEW that says so.

   WHY THE VIEW AND NOT A COLUMN. Two features have to agree about this: the
   spending run rate must stop averaging a transfer duty into a typical month,
   and the subscription detector must stop offering that same charge as a
   recurring commitment. Those are three separate queries today, and a rule
   spliced into three places is a rule that will be spliced into two of them
   next time. `transaction_allocations` is already the one thing every category
   aggregation reads, so the claim goes there and the consumers only have to
   remember a WHERE clause they already have to write.

   AND IT IS DERIVED, NEVER STORED. A stored flag has to be cleared when the
   cost that justified it is deleted, and the day somebody forgets, a charge is
   excluded from spending for a reason that no longer exists — invisible,
   because the money simply is not in a total that never named it. Deriving it
   means deleting the cost releases the transaction with no further code.

   PER ALLOCATION, NOT PER TRANSACTION, and that is the whole reason `split_id`
   exists. In Germany one notary invoice bills for the purchase deed and for
   registering the lender's charge on the same piece of paper: one Transaction
   carrying an Acquisition cost and a Financing cost whose purposes are
   opposite. Claiming the whole transaction forces one purpose onto both halves
   and misstates what the property cost, in whichever direction you picked.

   ---------------------------------------------------------------------------
   khipu-private#149 SPLIT THIS FILE IN TWO, AND BOTH HALVES OF THE OLD ARGUMENT LIVE HERE.

   `./property-claims.test.ts` used to hold everything below and stayed on
   `scripts/pg-pending.txt` for two DIFFERENT reasons braided together: the view
   SYNC machinery (`syncAllocationsView`, `PRAGMA table_info`, `sqlite_master`,
   two hand-built `better-sqlite3` databases) exists only because SQLite does
   not validate a view body at `CREATE VIEW` and Postgres does — ADR-0004 says
   that machinery "must not be reachable from the Postgres adapter" — so there
   is nothing to transliterate. That half was always going to end up here.

   THE OTHER HALF DID NOT MOVE EITHER, AND THAT IS THE FINDING THIS SPLIT
   PRODUCED RATHER THAN AVOIDED. Every test below that asserts a SPECIFIC
   claimant — `claims(allocations(id))` returning a property id, or `null` —
   reads `claimed_by_kind` and `claimed_by_id` off this view for one named
   transaction. `src/domain/reporting.ts` has no method that returns those two
   columns for a transaction the caller names: `claimCounts` returns a COUNT per
   claimant with no transaction identity in it, `unclaimedAllocations` and
   `spareCharges` are filtered to what NOTHING has claimed by construction, and
   `allocationsById` returns an allocation's date/amount/description "whatever
   has since claimed it" but never says who — by design, since its one caller
   re-describes a dismissed proposal and does not need to. None of the four can
   answer "who claims transaction 4711", which is the only question every test
   below asks. Inventing a fifth method whose only caller would be this file is
   exactly what `src/domain/store.ts` warns against for `users.remove`, so the
   derivation tests stayed with the machinery they depend on, rather than being
   weakened into counting claims instead of naming them.

   THE POSTGRES COPY OF THE VIEW BODY IS STILL EXERCISED, AND BY NAME. Two
   checkable places, not "elsewhere": `claimCounts` in
   `./property-proposals.test.ts` runs the real aggregate query — `select
   claimed_by_id, count(distinct transaction_id) … group by claimed_by_id` —
   against both adapters. And `listProperties` in `src/lib/property/index.ts`
   calls that SAME `scope.store.reports.claimCounts(PROPERTY_CLAIM)` inside its
   own `build()`, so every test that links a cost to a transaction and then
   calls `listProperties` runs the view's Postgres migration end to end;
   `./property-costs.test.ts` does exactly that and is not on
   `scripts/pg-pending.txt`.

   AND THAT IS COVERAGE OF THE VIEW'S EXISTENCE AND ITS AGGREGATE, NOT OF THE
   DERIVATION'S TIE-BREAKING RULE, AND THE DIFFERENCE IS THE COST OF THIS
   SPLIT, STATED PLAINLY RATHER THAN LEFT IMPLICIT. `claimCounts` cannot
   distinguish "a split-scoped cost beat a transaction-wide one on its own
   allocation" from "the whole transaction was claimed once": both produce a
   claimant count of one, because it counts DISTINCT TRANSACTIONS, never
   allocations. So the ORIGINAL file's own conclusion is still the true one:
   "the derivation itself would be worth running on Postgres and cannot be
   from here" — inventing a port method whose only caller is a test is what
   `src/domain/store.ts` warns against for `users.remove`, and that is still
   the trade being made. The tie-breaking rule — which allocation each kind of
   claimant takes, and in what priority — is asserted on SQLite only. What runs
   on both adapters is that the view exists, is queryable, and answers a
   claimant count correctly; what does NOT is the row-by-row rule that decides
   which allocation belongs to which claimant. A future port method naming a
   transaction and returning its allocations' claims — if one ever earns a
   second caller — is what would close this gap; it is not this batch's to add.

   ONE TEST LEFT FOR THE OTHER FILE: "a Committed cost is an unpaid one with a
   due date, and it claims nothing yet" asserted a `property_costs` ROW, never
   read the view, and is exactly as portable as `property-costs.test.ts`
   already is. It is in `./property-claims.test.ts` now.

   FIXTURES GO THROUGH `scope.store` WHERE khipu-private#144 THROUGH khipu-private#148 GAVE THEM A HOME —
   properties, costs, instalments, loans, loan events and splits are all
   Store methods now, so only the VIEW READ ITSELF, the PRAGMA and
   `sqlite_master` checks, and `syncAllocationsView` reach a raw connection.
   That connection is `new Database(process.env.KHIPU_DB!)`, opened by hand,
   because after khipu-private#149 there is no `scope.db` left to borrow — this file gets
   its own handle onto the same test database `scope.store` is writing
   through, exactly as `scripts/test-db.ts` and the app's own connection do.

   test-pg: sqlite-only because it drives `syncAllocationsView`,
   `sqlite_master` and `PRAGMA table_info` directly, which have no Postgres
   counterpart — Postgres validates a view body at creation and has no
   equivalent workaround to test. The claim-derivation RULE this file also
   holds is exercised on Postgres only at the aggregate level, by `claimCounts`
   in `./property-proposals.test.ts` and by `listProperties` as called from
   `./property-costs.test.ts` — see the paragraph above this one for what that
   coverage does and does not prove.
--------------------------------------------------------------------------- */

const USER = "c1a11ed0-7777-4777-8777-777777777777";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "claims@example.invalid" });

const account = (await scope.store.accounts.create({
  sourceKey: "cl-ing", name: "Girokonto", institution: "ing", kind: "checking",
})).id;

const groceries = (await scope.store.categories.create({
  name: "Groceries", slug: "cl-groceries", bucket: "variable", sortOrder: 2,
})).id;

const property = (await scope.store.properties.create({
  name: "A flat", countryCode: "DE", currency: "EUR", purchasePrice: 300_000,
})).id;

let seq = 0;
async function tx(amount: number, description = "Notariat", date = "2025-05-15"): Promise<number> {
  return (await scope.store.transactions.create({
    accountId: account, date, amount, currency: "EUR",
    description, counterparty: description, externalId: `cl-${seq++}`,
  })).id;
}

type Row = {
  allocation_id: number | null;
  amount: number;
  claimed_by_kind: string | null;
  claimed_by_id: number | null;
};

/**
 * The one raw connection this file needs, for the view and the sync machinery
 * only. Every fixture above and below is written through `scope.store`, which
 * — on SQLite — is the very same database file this opens; WAL mode, set once
 * by the app's own connection when the test database was built, is a property
 * of the file and not of any one handle onto it, so a second connection reads
 * every committed write without repeating the pragma.
 *
 * `KHIPU_DB` IS READ RATHER THAN DEFAULTED, AND THE MISSING CASE IS A THROW.
 * `src/db/index.ts` used to carry the guard that refuses to open
 * `data/khipu.db` from a test run — it is one person's real financial history,
 * and it has been written to twice by a test that reached the default path. A
 * file opening its own connection inherits that responsibility along with the
 * handle, and the honest version of it is to refuse to guess a path at all.
 */
const sqlite = new Database(
  process.env.KHIPU_DB
  ?? (() => { throw new Error("KHIPU_DB is unset — run `npm run test:unit`"); })(),
);

/** Every allocation of one transaction, oldest first. */
function allocations(transactionId: number): Row[] {
  return sqlite.prepare(
    `SELECT allocation_id, amount, claimed_by_kind, claimed_by_id
       FROM transaction_allocations
      WHERE transaction_id = ? AND user_id = ?
      ORDER BY allocation_id`,
  ).all(transactionId, USER) as Row[];
}

/**
 * Which property claimed each allocation, having first checked the kind agrees.
 *
 * WHICH PROPERTY, STILL — every case below was written against a claim that
 * could only be a property, and they say the same thing now that the claimer
 * carries a kind. The kind check is a loop rather than a line inside the `map`
 * because an assertion hidden in a transform is one nobody reads: the two
 * columns are one fact, and a row where they disagree is a broken view however
 * plausible its id looks.
 */
function claims(rows: Row[]): Array<number | null> {
  for (const r of rows) {
    assert.equal(
      r.claimed_by_kind, r.claimed_by_id === null ? null : "property",
      `kind and id disagree: ${r.claimed_by_kind} / ${r.claimed_by_id}`,
    );
  }
  return rows.map((r) => r.claimed_by_id);
}

test("a payment nobody has claimed is claimed by nobody", async () => {
  const id = await tx(-82.4, "Rewe");
  assert.deepEqual(claims(allocations(id)), [null]);
});

test("a cost against a whole transaction claims it for its property", async () => {
  const id = await tx(-18_000, "Finanzamt Grunderwerbsteuer");
  await scope.store.properties.addCost({
    propertyId: property, kind: "transfer-tax", amount: 18_000,
    paidOn: "2025-05-15", transactionId: id,
  });

  assert.deepEqual(claims(allocations(id)), [property]);
});

test("one notary invoice, two purposes: each half is claimed through its own split", async () => {
  /* THE CASE `split_id` EXISTS FOR. The same invoice bills the purchase deed
     (acquisition — capitalised into what the property cost) and registering the
     lender's charge (financing — bought no asset). Linking the whole transaction
     would force one purpose onto both. */
  const id = await tx(-3_000, "Notariat Kaufvertrag und Grundschuld");
  await setSplits(scope, id, [
    { categoryId: null, amount: -2_000, note: "Kaufvertrag" },
    { categoryId: null, amount: -1_000, note: "Grundschuld" },
  ]);
  const [deed, charge] = await scope.store.splits.list(id);

  await scope.store.properties.addCost({
    propertyId: property, kind: "notary", amount: 2_000,
    paidOn: "2025-05-15", transactionId: id, splitId: deed!.id,
  });
  await scope.store.properties.addCost({
    propertyId: property, kind: "loan-security", amount: 1_000,
    paidOn: "2025-05-15", transactionId: id, splitId: charge!.id,
  });

  const rows = allocations(id);
  assert.equal(rows.length, 2);
  assert.deepEqual(claims(rows), [property, property]);
});

test("a cost against ONE split leaves the other allocation alone", async () => {
  /* The remainder is ordinary spending and has to stay that way. If claiming
     half a charge removed all of it, the run rate would lose money the reader
     really did spend — and lose it silently, because a total never names what
     it left out. */
  const id = await tx(-500, "Baumarkt und Wocheneinkauf");
  await setSplits(scope, id, [
    { categoryId: null, amount: -300, note: "Survey" },
    { categoryId: groceries, amount: -200, note: "Groceries" },
  ]);
  const [survey] = await scope.store.splits.list(id);

  await scope.store.properties.addCost({
    propertyId: property, kind: "survey", amount: 300,
    paidOn: "2025-05-15", transactionId: id, splitId: survey!.id,
  });

  const rows = allocations(id);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => [r.amount, r.claimed_by_kind, r.claimed_by_id]), [
    [-300, "property", property],
    [-200, null, null],
  ]);
});

test("a cost naming this split beats one naming the whole transaction", async () => {
  /* The schema says `split_id` is authoritative and `transaction_id` is only
     the parent, kept for provenance. So when both could answer, the specific
     one does.

     Resolving by property id instead — which is what the tie-break did before —
     picks whichever property happens to have been created first. That is not a
     rule, it is an accident of insert order, and it would silently attribute
     one flat's acquisition cost to another. */
  const other = (await scope.store.properties.create({
    name: "Another flat", countryCode: "DE", currency: "EUR", purchasePrice: 150_000,
  })).id;

  const id = await tx(-900, "Sammelrechnung");
  await setSplits(scope, id, [
    { categoryId: null, amount: -600, note: "specific" },
    { categoryId: null, amount: -300, note: "rest" },
  ]);
  const [specific] = await scope.store.splits.list(id);

  // One cost claims the whole transaction for `property`…
  await scope.store.properties.addCost({
    propertyId: property, kind: "other", amount: 900,
    paidOn: "2025-05-15", transactionId: id,
  });
  // …and a second claims one split of it for the other property.
  await scope.store.properties.addCost({
    propertyId: other, kind: "notary", amount: 600,
    paidOn: "2025-05-15", transactionId: id, splitId: specific!.id,
  });

  const rows = allocations(id);
  assert.deepEqual(rows.map((r) => [r.amount, r.claimed_by_kind, r.claimed_by_id]), [
    [-600, "property", other],     // the split-scoped cost wins on its own allocation
    [-300, "property", property],  // the transaction-wide one still covers the rest
  ]);
});

test("an instalment claims the transaction that paid it", async () => {
  const id = await tx(-1_400, "Construtora parcela");
  await scope.store.properties.addInstalments([{
    propertyId: property, kind: "instalment",
    dueOn: "2025-05-10", baseAmount: 1_400, paidOn: "2025-05-15",
    paidAmount: 1_400, transactionId: id,
  }]);

  assert.deepEqual(claims(allocations(id)), [property]);
});

test("a loan repayment claims for the property behind the loan", async () => {
  const loan = (await scope.store.loans.create({
    propertyId: property, name: "Annuitätendarlehen",
    principal: 240_000, annualRate: 3.85, method: "annuity",
    termMonths: 360, firstPaymentOn: "2025-06-01",
  })).id;

  const id = await tx(-5_000, "Sondertilgung");
  await scope.store.loans.addEvent({
    loanId: loan, kind: "overpayment", date: "2025-05-15", amount: 5_000, transactionId: id,
  });

  assert.deepEqual(claims(allocations(id)), [property]);
});

test("a loan with no property claims nothing — a car loan is not a purchase", async () => {
  /* A Claimed transaction is defined against a PROPERTY. Whether repaying a car
     loan should also leave the run rate is a real question and a different one;
     answering it here by accident would quietly remove those repayments from
     spending without anybody deciding to. */
  const carLoan = (await scope.store.loans.create({
    propertyId: null, name: "Autokredit",
    principal: 18_000, annualRate: 5.9, method: "annuity",
    termMonths: 60, firstPaymentOn: "2025-06-01",
  })).id;

  const id = await tx(-350, "Autokredit Rate");
  await scope.store.loans.addEvent({
    loanId: carLoan, kind: "overpayment", date: "2025-05-15", amount: 350, transactionId: id,
  });

  assert.deepEqual(claims(allocations(id)), [null]);
});

test("one payment covering two loans is still claimed by the property behind one of them", async () => {
  /* WHAT THE `property_id IS NOT NULL` GUARD IS ACTUALLY FOR, and it took a
     mutation test to find out — removing it did not break the car-loan case
     above at all, because a null property id coalesces to null either way.

     It earns its place here. One transfer settling a mortgage overpayment and a
     car loan in the same movement is ordinary when both are with one bank. The
     subquery orders by `property_id` to stay deterministic, and SQLite sorts
     nulls FIRST — so without the guard the car loan wins the LIMIT 1, the
     property's own claim is discarded, and a genuine acquisition payment
     silently stays in the spending run rate. */
  const mortgage = (await scope.store.loans.create({
    propertyId: property, name: "Hypothek",
    principal: 100_000, annualRate: 3.1, method: "annuity",
    termMonths: 240, firstPaymentOn: "2025-06-01",
  })).id;
  const car = (await scope.store.loans.create({
    propertyId: null, name: "Autokredit II",
    principal: 9_000, annualRate: 6.4, method: "annuity",
    termMonths: 36, firstPaymentOn: "2025-06-01",
  })).id;

  const id = await tx(-2_150, "Sammelüberweisung Bank");
  await scope.store.loans.addEvent({
    loanId: car, kind: "overpayment", date: "2025-05-15", amount: 350, transactionId: id,
  });
  await scope.store.loans.addEvent({
    loanId: mortgage, kind: "overpayment", date: "2025-05-15", amount: 1_800, transactionId: id,
  });

  assert.deepEqual(claims(allocations(id)), [property]);
});

test("deleting the cost releases the transaction, because the claim is derived", async () => {
  const id = await tx(-1_200, "Gutachter");
  const cost = await scope.store.properties.addCost({
    propertyId: property, kind: "survey", amount: 1_200,
    paidOn: "2025-05-15", transactionId: id,
  });

  assert.deepEqual(claims(allocations(id)), [property], "claimed while the cost exists");

  await scope.store.properties.removeCost(cost.id);

  assert.deepEqual(claims(allocations(id)), [null], "released with no further work");
});

test("the view carries security_id, which the eligibility query needs in ticket 07", () => {
  const cols = (sqlite.prepare("PRAGMA table_info(transaction_allocations)")
    .all() as Array<{ name: string }>).map((c) => c.name);
  assert.ok(cols.includes("security_id"), `security_id missing from: ${cols.join(", ")}`);
  assert.ok(cols.includes("claimed_by_kind"));
  assert.ok(cols.includes("claimed_by_id"));
});

test("the claimer is a kind and an id, and there is no property-shaped column left", async () => {
  /* THE PREFACTOR, AND THE WHOLE OF IT. An equity Liquidation needs exactly the
     claim a property cost has — a payout already sitting in a bank account must
     leave ordinary spending once, not be reported again as an asset. It could
     not have it while the column named one claimer.

     A SECOND COLUMN BESIDE THE FIRST WOULD HAVE BEEN THE EASY VERSION AND THE
     WRONG ONE: a third claimer then means a third column and a third branch in
     every one of the consumers, which is the growing `if` the architecture
     section exists to prevent. So the column is asserted GONE rather than
     merely joined by a sibling — a compatibility shim would let a consumer keep
     reading the property-shaped answer and never be found. */
  const cols = (sqlite.prepare("PRAGMA table_info(transaction_allocations)")
    .all() as Array<{ name: string }>).map((c) => c.name);
  assert.ok(!cols.includes("claimed_by_property_id"), "no shim: every reader moved over");

  const spare = await tx(-64.2, "Rewe");
  assert.deepEqual(allocations(spare).map((r) => [r.claimed_by_kind, r.claimed_by_id]),
    [[null, null]], "unclaimed is null in BOTH — a kind with no id claims nothing");

  const taken = await tx(-7_400, "Finanzamt");
  await scope.store.properties.addCost({
    propertyId: property, kind: "transfer-tax", amount: 7_400,
    paidOn: "2025-05-15", transactionId: taken,
  });
  assert.deepEqual(allocations(taken).map((r) => [r.claimed_by_kind, r.claimed_by_id]),
    [["property", property]], "and a property says which kind it is");
});

test("a view left over from the previous version is replaced, not left alone", () => {
  /* THE GUARD THIS TICKET TURNS ON, and the one a fresh test database can never
     exercise by itself — it only ever sees the current view created from
     nothing. Every real database has the old one.

     `CREATE VIEW IF NOT EXISTS` is idempotent in the useless direction: it
     succeeds, changes nothing, and leaves a view with no claim on it. The
     consumers in ticket 07 would then filter on a column that is not there.
     Nothing would warn; the app would simply fail at query time, or worse, an
     earlier version of this file would have gone on reporting a run rate that
     silently included every transfer duty. */
  const current = (sqlite.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'transaction_allocations'",
  ).get() as { sql: string }).sql;

  assert.equal(syncAllocationsView(sqlite), "current", "starts up to date");

  try {
    /* Stand up the shape every real database is on right now: the claim exists
       and it is property-shaped. That is the upgrade this ticket performs, and
       it is the one that has to be automatic — the consumers ship in the same
       commit already reading `claimed_by_kind`, so a database left on the old
       view would fail with "no such column" on every page that reports
       spending. The marker is derived from the body, so changing one character
       of SQL is what triggers the rebuild; nothing is hand-bumped. */
    sqlite.exec("DROP VIEW transaction_allocations");
    sqlite.exec(`
      CREATE VIEW transaction_allocations AS
        SELECT t.id AS transaction_id, NULL AS allocation_id, t.user_id AS user_id,
               t.account_id AS account_id, t.date AS date, t.amount AS amount,
               t.category_id AS category_id, t.is_internal AS is_internal,
               t.transfer_peer_account_id AS transfer_peer_account_id,
               t.description AS description, t.counterparty AS counterparty,
               t.security_id AS security_id, 0 AS is_split,
               NULL AS claimed_by_property_id
          FROM transactions t
    `);
    const stale = (sqlite.prepare("PRAGMA table_info(transaction_allocations)")
      .all() as Array<{ name: string }>).map((c) => c.name);
    assert.ok(!stale.includes("claimed_by_kind"), "the stale view really is stale");

    assert.equal(syncAllocationsView(sqlite), "rebuilt");

    const cols = (sqlite.prepare("PRAGMA table_info(transaction_allocations)")
      .all() as Array<{ name: string }>).map((c) => c.name);
    /* The v2 fixture above already carries `security_id`, so asserting it is
       present after the rebuild would pass without the rebuild happening — it
       used to be a real check against a v1 fixture and is now vacuous. What is
       load-bearing here is the pair that v2 does NOT have, and the absence of
       the one it does; the byte-identity check below covers the rest. */
    assert.ok(cols.includes("claimed_by_kind"), "rebuilt with the claim");
    assert.ok(cols.includes("claimed_by_id"));
    assert.ok(!cols.includes("claimed_by_property_id"), "and the old column is gone");
    assert.equal(syncAllocationsView(sqlite), "current", "and settles — a second call is a no-op");

    const rebuilt = (sqlite.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'transaction_allocations'",
    ).get() as { sql: string }).sql;
    assert.equal(rebuilt, current, "byte-identical to what the connection creates");
  } finally {
    /* The test database is shared with every other file in the run. A failed
       assertion between the DROP and the rebuild would leave the next file
       querying a view with no claim on it, and that failure would look like a
       bug in whatever ran next. */
    syncAllocationsView(sqlite);
  }
});

test("a database whose columns are not migrated yet keeps the view it already has", () => {
  /* THIS ONE IS WRITTEN FROM A REAL FAILURE, and it took down every page that
     reports spending.

     The guard used to check only that the tables existed. They all did — the
     property migration created them long ago — so the new body was created
     against a `property_costs` with no `split_id`, because the column migration
     had not been run. SQLite is no stricter about a missing column in a view
     body than about a missing table: it was created without complaint, and then
     every single query against it failed with "no such column".

     Nothing was lost, because a view holds no rows. It was still an outage, and
     the shape of it is nasty: deploying code and running its migration are two
     steps, and between them the app must keep working. */
  const bare = new Database(":memory:");
  try {
    bare.exec(`
      CREATE TABLE transactions (
        id integer PRIMARY KEY, user_id text, account_id text, date text,
        amount real, currency text, category_id text, is_internal integer,
        transfer_peer_account_id text, description text, counterparty text,
        security_id integer);
      CREATE TABLE transaction_splits (
        id integer PRIMARY KEY, user_id text, transaction_id integer,
        category_id text, amount real, note text);
      -- the pre-migration shape: no split_id
      CREATE TABLE property_costs (
        id integer PRIMARY KEY, user_id text, property_id integer,
        kind text, amount real, transaction_id integer);
      CREATE TABLE property_instalments (
        id integer PRIMARY KEY, user_id text, property_id integer, transaction_id integer);
      CREATE TABLE loans (id integer PRIMARY KEY, user_id text, property_id integer);
      CREATE TABLE loan_events (
        id integer PRIMARY KEY, user_id text, loan_id integer, transaction_id integer);
      -- The equity claimer's table, added to the view in khipu-private#51. It is here because
      -- REQUIRED_TABLES gates on it: a fixture missing it would leave the sync
      -- permanently "waiting" and this case would stop testing the COLUMN guard
      -- it was written for, while still passing its first assertion.
      CREATE TABLE liquidations (
        id integer PRIMARY KEY, user_id text, grant_id integer, transaction_id integer);
      CREATE VIEW transaction_allocations AS
        SELECT t.id AS transaction_id, t.amount AS amount FROM transactions t;
    `);
    bare.prepare("INSERT INTO transactions (id, amount) VALUES (1, -10)").run();

    assert.equal(syncAllocationsView(bare), "waiting", "not ready, so it does not rebuild");

    const sql = (bare.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'transaction_allocations'",
    ).get() as { sql: string }).sql;
    assert.ok(!sql.includes("claimed_by_kind"), "the old view was left in place");
    assert.equal(
      (bare.prepare("SELECT COUNT(*) n FROM transaction_allocations").get() as { n: number }).n,
      1,
      "and it still answers — a working old view beats a broken new one",
    );

    // Run the migration's half of the bargain, and it upgrades on the next call.
    bare.exec("ALTER TABLE property_costs ADD COLUMN split_id integer");
    assert.equal(syncAllocationsView(bare), "rebuilt");
    assert.equal(
      (bare.prepare(
        "SELECT COUNT(*) n FROM transaction_allocations WHERE claimed_by_kind IS NULL",
      ).get() as { n: number }).n,
      1,
      "and the rebuilt view is queryable, which the outage version was not",
    );
  } finally {
    bare.close();
  }
});

test("the view waits rather than half-building on a database that predates the tables", () => {
  /* SQLite does not validate a view's body at creation. A view over a missing
     table is created happily and fails only when queried — and `drizzle-kit
     push` then hangs on introspection, because reading the schema means reading
     every object including the broken one. That hang has happened here before,
     when the splits view was created on a database that predated its table. */
  const bare = new Database(":memory:");
  try {
    assert.equal(syncAllocationsView(bare), "waiting");
    const views = (bare.prepare(
      "SELECT COUNT(*) n FROM sqlite_master WHERE type = 'view'",
    ).get() as { n: number }).n;
    assert.equal(views, 0, "nothing was created over the missing tables");
  } finally {
    bare.close();
  }
});
