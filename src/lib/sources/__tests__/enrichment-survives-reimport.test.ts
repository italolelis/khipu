import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor } from "@/lib/scope";
import { ingest } from "../importer";
import type { FetchResult, RawTransaction } from "../types";

/* ---------------------------------------------------------------------------
   A re-import must not throw away the price feed's work.

   THE FAILURE, on real money. Holdings are deleted and rewritten on every
   import. A DERIVED source reconstructs them from transaction history, which
   carries no prices — so every re-import wrote market_value back to NULL, and
   `coalesce(market_value, value)` then showed COST BASIS as a valuation with
   nothing marking it. A depot reading well above its cost reported only its cost, all nine
   positions silently priced at what they had been bought for.

   It took a re-import to see it and a price sync to undo it, which is the
   worst possible shape for a bug: invisible, and repaired by the very command
   whose output it destroyed.

   These tests use the Trade Republic source id because the behaviour is keyed
   on the adapter's declared capability, and a made-up id has none.
--------------------------------------------------------------------------- */

const SOURCE = "traderepublic";
/* UNIQUE PER RUN, because the store is shared across the whole run on both
   adapters — one `.tmp/test.db` for fifty files, one Postgres schema rebuilt
   once per run. A fixed id would make these assertions depend on whatever the
   previous run of this file left behind. */
const TEST_USER = randomUUID();

const scope = scopeFor(TEST_USER);
await scope.store.users.ensure({
  name: "Enrichment", email: "enrichment-reimport@example.invalid",
});

/**
 * Back to nothing, through the port.
 *
 * REMOVING THE ACCOUNTS IS ENOUGH, and that is the schema's design rather than
 * a shortcut: `transactions` and `holdings` both reference `accounts.id` with
 * `ON DELETE CASCADE`, declared once in each schema file so the two cannot
 * drift. The version this replaced deleted the two tables by hand and left the
 * accounts, which is why every test had to tolerate an account that already
 * existed.
 */
async function reset() {
  for (const account of await scope.store.accounts.list()) {
    await scope.store.accounts.remove(account.id);
  }
}

const ACCOUNTS = [
  { externalId: "cash", name: "Test cash", kind: "checking" as const, currency: "EUR", iban: null },
  { externalId: "depot", name: "Test depot", kind: "brokerage" as const, currency: "EUR", iban: null },
];

const ISIN = "IE0000000101";

const buy = (id: string, date: string, shares: number, price: number): RawTransaction => ({
  externalId: id, accountExternalId: "depot", date, amount: -(shares * price),
  currency: "EUR", description: `BUY ${ISIN}`, counterparty: ISIN, counterpartyIban: null,
  securityIsin: ISIN, quantity: shares, pricePerShare: price,
});

/** Ten shares at 100, and no price anywhere — the shape a CSV arrives in. */
const first = (): FetchResult => ({
  accounts: ACCOUNTS,
  transactions: [buy("e1", "2026-01-15", 10, 100)],
  holdings: [{
    accountExternalId: "depot", name: "Fund 101", isin: ISIN,
    value: 1_000, shares: 10, costBasis: 1_000, assetClass: "equity-etf",
  }],
  warnings: [],
});

/** The same file again: every row already stored, nothing to insert. */
const again = first;

/** Five more shares, so the rebuild has to land on fifteen. */
const addsFive = (): FetchResult => ({
  accounts: ACCOUNTS,
  transactions: [buy("e1", "2026-01-15", 10, 100), buy("e2", "2026-02-15", 5, 120)],
  holdings: [{
    accountExternalId: "depot", name: "Fund 101", isin: ISIN,
    value: 1_600, shares: 15, costBasis: 1_600, assetClass: "equity-etf",
  }],
  warnings: [],
});

const held = async () =>
  (await scope.store.holdings.list()).find((h) => h.isin === ISIN);

/**
 * What `npm run prices` does: a provider price against the stored shares.
 *
 * THROUGH `holdings.value`, WHICH IS THE SAME METHOD `valueHoldings` USES. The
 * version this replaced wrote the three columns with its own UPDATE, so it
 * could have set a combination the price sync never produces — and a fixture
 * that can write a state the app cannot is a fixture that proves something
 * about the fixture. `marketValueAsOf` is the CLOSE's date and never today's,
 * exactly as the sync writes it.
 */
async function enrich(marketValue: number, source = "provider") {
  const row = await held();
  assert.ok(row, "there is no position to enrich — the fixture did not import");
  await scope.store.holdings.value(row.id, {
    marketValue, marketValueAsOf: "2026-09-10", marketValueSource: source,
  });
}

test(`the enrichment survives, and it is the ${adapter} adapter answering`, () => {
  /* NAMED BECAUSE A PARITY SUITE THAT RAN TWICE ON THE SAME DATABASE WOULD PASS
     TWICE AND PROVE HALF AS MUCH. `npm run test:pg` sets
     `DATABASE_ADAPTER=postgres`; drop that from the command and every file in
     the suite goes green against SQLite while reporting Postgres. */
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

test("A RE-IMPORT LEAVES THE MARKET VALUE STANDING", async () => {
  /* The bug, in one assertion. Nothing in the second file is new — every row
     dedupes away — and the enriched value used to be deleted regardless. */
  await reset();
  await ingest(scope, SOURCE, first());
  await enrich(1_500);
  assert.equal((await held())?.marketValue, 1_500, "the fixture did not enrich");

  await ingest(scope, SOURCE, again());

  assert.equal((await held())?.marketValue, 1_500,
    "a redundant re-upload wiped the price feed's value back to unpriced");
});

test("and cost basis is never left masquerading as market value", async () => {
  /* The consequence that reached the screen. With market_value gone, the
     portfolio falls back to `value` — the cost basis — and reports it as a
     valuation. The number looks entirely plausible, which is the problem. */
  await reset();
  await ingest(scope, SOURCE, first());
  await enrich(1_500);
  await ingest(scope, SOURCE, again());

  const h = await held();
  assert.notEqual(h?.marketValue, null, "market value came back NULL");
  assert.notEqual(h?.marketValue, h?.value, "market value fell back to cost basis");
});

test("THE PRICE SURVIVES, NOT THE TOTAL, WHEN THE REBUILD CHANGES THE SHARES", async () => {
  /* The sharp edge. Ten shares worth €1,500 is €150 each; the rebuild finds
     fifteen, so the depot is worth €2,250. Carrying the stored total across
     would price fifteen shares at the value of ten. */
  await reset();
  await ingest(scope, SOURCE, first());
  await enrich(1_500);

  await ingest(scope, SOURCE, addsFive());

  const h = await held();
  assert.equal(h?.shares, 15, "the rebuild did not pick up the extra shares");
  assert.equal(h?.marketValue, 2_250,
    `fifteen shares at the stored €150 is €2,250, got ${h?.marketValue}`);
});

test("THE OBSERVATION DATE IS NOT RESTAMPED AS TODAY", async () => {
  /* A carried value is a stored price re-applied, so it has to keep saying
     when that price was observed. Freshness checks read this field. */
  await reset();
  await ingest(scope, SOURCE, first());
  await enrich(1_500);
  await ingest(scope, SOURCE, again());

  assert.equal((await held())?.marketValueAsOf, "2026-09-10");
  assert.equal((await held())?.marketValueSource, "provider");
});

test("A HAND-TYPED FIGURE SURVIVES A RE-IMPORT THAT CHANGES NOTHING", async () => {
  /* `marketValueSource` ranks a manual figure above a computed one, and a
     redundant re-upload used to wipe it — losing data the user typed. */
  await reset();
  await ingest(scope, SOURCE, first());
  await enrich(1_500, "manual");

  await ingest(scope, SOURCE, again());

  assert.equal((await held())?.marketValue, 1_500);
  assert.equal((await held())?.marketValueSource, "manual");
});

test("BUT IT IS DROPPED RATHER THAN STRUCK AGAINST A NEW SHARE COUNT", async () => {
  /* A manual figure states a total, not a price, so it cannot be rescaled —
     and once the rebuild moves the shares that total is about a position which
     no longer exists. Carrying it whole is how a hand-typed value for 20.63
     shares comes to be reported against the 0.63 that remained. */
  await reset();
  await ingest(scope, SOURCE, first());
  await enrich(1_500, "manual");

  await ingest(scope, SOURCE, addsFive());

  assert.equal((await held())?.shares, 15);
  assert.equal((await held())?.marketValue, null,
    "a manual total for 10 shares was reported against 15");
});

test("A POSITION THAT WAS NEVER PRICED STAYS UNPRICED", async () => {
  /* No invention. An import that has no price and finds none stored must
     leave the field empty so the app can say so. */
  await reset();
  await ingest(scope, SOURCE, first());

  await ingest(scope, SOURCE, again());

  assert.equal((await held())?.marketValue, null);
});

after(async () => {
  /* THE FIXTURE IS REMOVED BECAUSE THE STORE OUTLIVES THIS FILE — one
     `.tmp/test.db` for every test file, one Postgres schema per run. The
     `users` row is left behind: its id is unique to this run, nothing counts
     it, and there is deliberately no `users.remove` on the port. */
  await reset();
});
