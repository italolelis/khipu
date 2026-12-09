import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor, type Scope } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";
import { ingest, planImport } from "../importer";
import { ownerOf, spansFrom, type RouteSpan } from "../spans";
import type { FetchResult, RawTransaction } from "../types";

/* ---------------------------------------------------------------------------
   ADR-0015, built (#84): an account belongs to its Source and is keyed on its
   IBAN, and each Route owns the days it delivered.

   Asserted at the importer's seam, `ingest` and `planImport`, against the real
   store, so `npm run test:pg` re-runs it on Postgres. What is checked is what
   the store holds afterwards and what the preview says, never how.

   A FRESH USER PER TEST, because the store is shared across the whole run, and
   the Source ids below are real ones (`bunq`, `ing`): which adapter a Source has
   decides how a row from before `transactions.route` is read, and that is part
   of what is under test. Every IBAN is an invented test value.
--------------------------------------------------------------------------- */

const IBAN = "NL00TEST0000000001";
const IBAN_ING = "DE00TEST0000000000000001";

async function fresh(): Promise<Scope> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `spans-${scope.userId}@example.invalid` });
  return scope;
}

const row = (account: string, date: string, id: string, amount = -10): RawTransaction => ({
  externalId: id, accountExternalId: account, date, amount, currency: "EUR", description: `Payment ${id}`,
});

/** Days `from`..`to` inclusive, one row each, ids `<prefix>-<day>`. */
function days(account: string, from: string, to: string, prefix: string): RawTransaction[] {
  const out: RawTransaction[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    out.push(row(account, day, `${prefix}-${day}`));
  }
  return out;
}

const fetched = (accounts: FetchResult["accounts"], transactions: RawTransaction[]): FetchResult =>
  ({ accounts, transactions, holdings: [], warnings: [] });

async function datesIn(scope: Scope, accountId: string): Promise<string[]> {
  return (await scope.store.transactions.list({ accountId })).map((t) => t.date).sort();
}

test(`route spans run on the ${adapter} adapter`, () => {
  assert.ok(["sqlite", "postgres"].includes(adapter));
});

/* ------------------------------- identity -------------------------------- */

test("THE SAME IBAN THROUGH A SECOND ROUTE IS ONE ACCOUNT, not two", async () => {
  const scope = await fresh();
  // bunq's own API keys an account on its monetary-account id and states the IBAN.
  await ingest(scope, "bunq", fetched(
    [{ externalId: "1001", name: "Main", kind: "checking", currency: "EUR", iban: IBAN, balance: 100 }],
    [row("1001", "2026-10-01", "p-1")],
  ), { route: "api" });
  // The Aggregator keys the same account on its IBAN.
  await ingest(scope, "bunq", fetched(
    [{ externalId: IBAN, name: "Main", kind: "checking", currency: "EUR", iban: IBAN }],
    [row(IBAN, "2026-09-01", "ref:a-1")],
  ), { route: "aggregator" });

  const accounts = (await scope.store.accounts.list()).filter((a) => a.institution === "bunq");
  assert.equal(accounts.length, 1, "the second Route made a second account");
  assert.equal(accounts[0]!.sourceKey, `bunq-${IBAN}`, "keyed on the IBAN, whichever Route came first");
});

test("AN ACCOUNT KEYED BEFORE THE RULE IS FOUND BY ITS IBAN, so nothing duplicates before the re-key", async () => {
  const scope = await fresh();
  /* What every bunq account looks like today: keyed on bunq's own id, with the
     IBAN in `external_id`. The one-off re-key script moves the key; until it
     runs, both Routes must still land on this row. */
  const legacy = await scope.store.accounts.upsertBySourceKey("bunq-1001", {
    name: "Main", institution: "bunq", kind: "checking", currency: "EUR", externalId: IBAN,
  });
  await ingest(scope, "bunq", fetched(
    [{ externalId: "1001", name: "Main", kind: "checking", currency: "EUR", iban: IBAN }],
    [row("1001", "2026-10-01", "p-1")],
  ), { route: "api" });
  await ingest(scope, "bunq", fetched(
    [{ externalId: IBAN.replace(/(.{4})/g, "$1 ").trim().toLowerCase(), name: "Main", kind: "checking",
      currency: "EUR", iban: IBAN.replace(/(.{4})/g, "$1 ").trim().toLowerCase() }],
    [row(IBAN.replace(/(.{4})/g, "$1 ").trim().toLowerCase(), "2026-09-01", "ref:a-1")],
  ), { route: "aggregator" });

  const accounts = (await scope.store.accounts.list()).filter((a) => a.institution === "bunq");
  assert.deepEqual(accounts.map((a) => a.id), [legacy.id], "a Route made a second account beside the legacy one");
  assert.equal((await datesIn(scope, legacy.id)).length, 2, "both Routes' rows sit on the one account");
});

test("AN ACCOUNT WITH NO IBAN KEEPS ITS ROUTE'S ID", async () => {
  const scope = await fresh();
  await ingest(scope, "bunq", fetched(
    [{ externalId: "2002", name: "Pot", kind: "savings", currency: "EUR", iban: null }],
    [row("2002", "2026-10-01", "p-1")],
  ), { route: "api" });
  const [account] = (await scope.store.accounts.list()).filter((a) => a.institution === "bunq");
  assert.equal(account!.sourceKey, "bunq-2002");
});

/* --------------------------------- spans --------------------------------- */

test("A STATEMENT IMPORTED AFTER AN AGGREGATOR CONNECTION FILLS ONLY THE DAYS BEFORE ITS FIRST ROW", async () => {
  const scope = await fresh();
  await scope.store.connections.save("ing", { status: "connected" }, "aggregator");
  const account = { externalId: IBAN_ING, name: "Girokonto", kind: "checking" as const, currency: "EUR", iban: IBAN_ING };
  await ingest(scope, "ing", fetched([account], days(IBAN_ING, "2026-11-10", "2026-11-20", "ref")), { route: "aggregator" });

  // The statement reaches before the Connection's first row AND past its last.
  const statement = fetched([account], days(IBAN_ING, "2026-11-01", "2026-11-25", "csv"));
  const plan = await planImport(scope, "ing", statement, { route: "statement" });
  assert.equal(plan.summary.inserted, 9, "only 1–9 November are outside the Connection's days");
  assert.equal(plan.summary.coveredRows, 16, "10–25 November belong to the live Connection");
  assert.deepEqual(
    plan.covered.map((c) => ({ from: c.from, to: c.to, rows: c.rows, route: c.route })),
    [{ from: "2026-11-10", to: "2026-11-25", rows: 16, route: "aggregator" }],
    "the preview lists the days already covered, and by whom",
  );

  const sum = await ingest(scope, "ing", statement, { route: "statement" });
  assert.equal(sum.inserted, 9, "the commit is the preview");
  const [stored] = (await scope.store.accounts.list()).filter((a) => a.institution === "ing");
  const dates = await datesIn(scope, stored!.id);
  assert.equal(dates.length, 9 + 11, "no day carries rows from two Routes");
  assert.equal(new Set(dates).size, dates.length);
});

test("A ROUTE WITH NO CONNECTION ENDS AT ITS LAST ROW, and keeps its rows", async () => {
  const scope = await fresh();
  const account = { externalId: IBAN_ING, name: "Girokonto", kind: "checking" as const, currency: "EUR", iban: IBAN_ING };
  await scope.store.connections.save("ing", { status: "connected" }, "aggregator");
  await ingest(scope, "ing", fetched([account], days(IBAN_ING, "2026-11-10", "2026-11-20", "ref")), { route: "aggregator" });
  await scope.store.connections.remove("ing", "aggregator");

  const plan = await planImport(scope, "ing", fetched([account], days(IBAN_ING, "2026-11-15", "2026-11-25", "csv")), { route: "statement" });
  assert.equal(plan.summary.inserted, 5, "21–25 November are after a disconnected Route's last row");
  assert.equal(plan.summary.coveredRows, 6);
  const [stored] = (await scope.store.accounts.list()).filter((a) => a.institution === "ing");
  assert.equal((await datesIn(scope, stored!.id)).length, 11, "disconnecting removed nothing");
});

test("THE ROUTE THAT ARRIVED FIRST KEEPS ITS DAYS, and its own file can be imported again", async () => {
  const scope = await fresh();
  const account = { externalId: IBAN_ING, name: "Girokonto", kind: "checking" as const, currency: "EUR", iban: IBAN_ING };
  const statement = fetched([account], days(IBAN_ING, "2026-11-10", "2026-11-12", "csv"));
  await ingest(scope, "ing", statement, { route: "statement" });

  // The Aggregator arrives later and reaches on both sides of the statement.
  await scope.store.connections.save("ing", { status: "connected" }, "aggregator");
  const sum = await ingest(scope, "ing", fetched([account], days(IBAN_ING, "2026-11-08", "2026-11-14", "ref")), { route: "aggregator" });
  assert.equal(sum.inserted, 4, "the newcomer fills 8, 9, 13 and 14 November only");
  assert.equal(sum.coveredRows, 3);

  // The statement again: its days are still its own, so nothing is refused.
  const again = await planImport(scope, "ing", statement, { route: "statement" });
  assert.equal(again.summary.coveredRows, 0, "the span around the statement refused the statement's own rows");
  assert.equal(again.summary.existing, 3);
});

test("A LIVE API ROUTE OWNS EVERY DAY FROM ITS FIRST ROW: the Aggregator fills only before it", async () => {
  const scope = await fresh();
  await scope.store.connections.save("bunq", { status: "connected" }, "api");
  await scope.store.connections.save("bunq", { status: "connected" }, "aggregator");
  await ingest(scope, "bunq", fetched(
    [{ externalId: "1001", name: "Main", kind: "checking", currency: "EUR", iban: IBAN, balance: 100, balanceAsOf: "2026-11-20" }],
    days("1001", "2026-11-10", "2026-11-20", "p"),
  ), { route: "api" });

  const sum = await ingest(scope, "bunq", fetched(
    [{ externalId: IBAN, name: "Main", kind: "checking", currency: "EUR", iban: IBAN, balance: 999, balanceAsOf: "2026-11-25" }],
    days(IBAN, "2026-11-05", "2026-11-25", "ref"),
  ), { route: "aggregator" });
  assert.equal(sum.inserted, 5, "only 5–9 November are before the API's first row");
  assert.equal(sum.coveredRows, 16);

  const [main] = (await scope.store.accounts.list()).filter((a) => a.institution === "bunq");
  const latest = (await scope.store.reports.latestBalances()).find((b) => b.accountId === main!.id);
  assert.equal(latest?.balance, 100, "a balance from a Route that does not own its day was recorded");
});

test("A MANUAL ROW OWNS NO DAY", async () => {
  const scope = await fresh();
  const account = { externalId: IBAN_ING, name: "Girokonto", kind: "checking" as const, currency: "EUR", iban: IBAN_ING };
  await ingest(scope, "ing", fetched([account], [row(IBAN_ING, "2026-11-01", "csv-1")]), { route: "statement" });
  const [stored] = (await scope.store.accounts.list()).filter((a) => a.institution === "ing");
  await scope.store.transactions.create({
    accountId: stored!.id, date: "2026-11-20", amount: -5, description: "Cash", externalId: "manual-1", isManual: true,
  });
  await scope.store.connections.save("ing", { status: "connected" }, "aggregator");
  const sum = await ingest(scope, "ing", fetched([account], [row(IBAN_ING, "2026-11-20", "ref-1")]), { route: "aggregator" });
  assert.equal(sum.inserted, 1);
});

/* ------------------------------ coversSources ---------------------------- */

test("coversSources STILL SHADOWS a bank's rows that arrived through the Aggregator", async () => {
  const scope = await fresh();
  await ingest(scope, "bunq", fetched(
    [{ externalId: IBAN, name: "Main", kind: "checking", currency: "EUR", iban: IBAN }],
    [row(IBAN, "2023-06-15", "ref:salary", 5000)],
  ), { route: "aggregator" });
  const [main] = (await scope.store.accounts.list());
  assert.equal(main!.institution, "bunq", "the institution is the bank, whichever Route delivered the row");

  /* A month reconstructed by hand that already accounts for bunq (and for ING,
     which has no rows, so the aggregate is not yet superseded). */
  await scope.store.periods.create(
    { key: "2023-06", label: "June 2023", netIncome: 1000, source: "manual", isDerived: false, coversSources: "bunq,ing" },
    [{ category: "Rent", bucket: "fixed", amount: 500 }],
  );
  const june = (await mergedPeriods(scope)).find((p) => p.id === "2023-06");
  assert.equal(june?.netIncome, 1000, "the Aggregator's row was counted on top of a month that covers bunq");
});

/* -------------------------------- pure fold ------------------------------ */

test("A DAY TWO SPANS CLAIM GOES TO THE ROUTE THAT ARRIVED FIRST", () => {
  const spans: RouteSpan[] = [
    { route: "aggregator", from: "2026-01-01", to: null, arrived: 200, rows: 9 },
    { route: "statement", from: "2026-02-01", to: "2026-02-28", arrived: 100, rows: 9 },
  ];
  assert.equal(ownerOf(spans, "2026-02-10")?.route, "statement");
  assert.equal(ownerOf(spans, "2026-03-10")?.route, "aggregator");
  assert.equal(ownerOf(spans, "2025-12-31"), undefined);
});

test("A RETIRED ROUTE'S SPAN ENDS AT ITS LAST DAY, and a NULL route reads as the adapter's", () => {
  const rows = [
    { accountId: "a", institution: "bunq", route: null, first: "2026-01-01", last: "2026-03-01", arrived: 1, rows: 3 },
    { accountId: "a", institution: "bunq", route: "api" as const, first: "2026-03-02", last: "2026-03-05", arrived: 5, rows: 2 },
  ];
  const live = spansFrom(rows, [{ sourceId: "bunq", route: "api" }]).get("a")!;
  assert.deepEqual(live, [{ route: "api", from: "2026-01-01", to: null, arrived: 1, rows: 5 }]);
  const retired = spansFrom(rows, [{ sourceId: "bunq", route: "api", lastDay: "2026-02-15" }]).get("a")!;
  assert.equal(retired[0]!.to, "2026-02-15");
  assert.equal(ownerOf(retired, "2026-02-16"), undefined, "the day after the switch belongs to no one yet");
});
