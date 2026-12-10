import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor, type Scope } from "@/lib/scope";
import { lotsFor } from "@/lib/performance";
import { ISIN_CHANGE_IN, ISIN_CHANGE_OUT } from "@/lib/sources/positions";

/* ---------------------------------------------------------------------------
   Rebuilding lots from the trade history that is actually in the database.

   `lots.test.ts` pins the arithmetic against literal arrays. Three claims it
   cannot reach live here, because each is about what the DATABASE hands the
   pure function rather than about what the function does with it:

     THE ORDER. `buildLots` breaks same-day ties by the order it is given, which
     is only a rule if the caller gives a defined one. `ORDER BY t.date` is not
     a total order and this database holds 265 instrument-days with more than
     one fill, so the tie-break was the query planner's business until the row
     id was added to it.

     THE SPLIT. Quantities are restated for splits before they ever reach a lot.
     Getting that wrong prices a lot ten times too high after a 10-for-1 and
     hands the next disposal a tenth of the units it should consume.

     THE TOTAL. The reconstructed lots have to agree with the cost basis the app
     already shows for the position, or there are two answers to what it cost.
--------------------------------------------------------------------------- */

/* A FRESH USER ID PER TEST, RATHER THAN A DELETE LOOP BEFORE EACH ONE. khipu-private#149
   moved this file off `scope.db`, and the reset it carried was defensive
   against reuse that the counter below already rules out — the same fixture
   change `property-claiming.test.ts` made first. The account, transactions and
   holdings all cascade from the user row, so a fresh id needs no cleanup of its
   own. */
let users = 0;
async function freshScope(): Promise<{ scope: Scope; userId: string; accountId: string }> {
  const id = `00000000-0000-4000-8003-${String(++users).padStart(12, "0")}`;
  const scope = scopeFor(id);
  await scope.store.users.ensure({ email: `lots-${users}@example.invalid` });
  const accountId = (await scope.store.accounts.create({
    sourceKey: `lots-${users}`, name: "Broker", kind: "brokerage", currency: "EUR",
  })).id;
  return { scope, userId: id, accountId };
}

let seq = 0;
async function trade(
  scope: Scope, accountId: string,
  securityId: string, date: string, quantity: number, amount: number,
  currency = "EUR",
): Promise<void> {
  await scope.store.transactions.create({
    accountId, date, amount, currency,
    description: `${quantity > 0 ? "Buy" : "Sell"} ${securityId}`,
    externalId: `lots-${++seq}`, securityId, quantity,
  });
}

/**
 * Units of the quote per 1 EUR, which is how the FX table is stored.
 *
 * ON THE SHARED STORE, THROUGH `scope.shared` RATHER THAN `globalScope()`.
 * `fx_rates` carries no `user_id` — `src/domain/global.ts` argues why it must
 * not — and a `Scope` already widens to a `GlobalScope` structurally, so a
 * caller holding one reaches for it rather than building a second.
 */
async function fxRate(scope: Scope, quote: string, date: string, rate: number): Promise<void> {
  await scope.shared.fx.record([{ quote, date, rate }]);
}

/**
 * A currency no other test file touches.
 *
 * `fx_rates` IS GLOBAL AND SIBLING FILES WRITE TO IT. The first version of the
 * conversion test below used USD and passed alone, then failed the moment it ran
 * beside `crypto-pricing.test.ts`, which publishes its own USD rate at a date
 * closer to the trade — so the rate in force was a sibling's rather than this
 * file's. `accounts.test.ts` already records the lesson in as many words: a test
 * that depends on another file's side effects is a test that will eventually
 * lie. Owning a quote nobody else uses is the cheap version of that fix.
 */
const QUOTE = "SGD";

test("SAME-DAY FILLS ARE CONSUMED IN A DEFINED ORDER, not the planner's", async () => {
  /* Two buys on one day at different prices, then a sale of one unit. FIFO can
     only mean something here if "first" is decided by something — and with
     `ORDER BY t.date` alone, which row came back first was SQLite's choice.
     Insert order is the honest tie-break, so the cheap lot goes and the
     expensive one stays. */
  const { scope, accountId } = await freshScope();
  await trade(scope, accountId, "TEST-ORDER", "2024-01-01", 1, -100);
  await trade(scope, accountId, "TEST-ORDER", "2024-01-01", 1, -300);
  await trade(scope, accountId, "TEST-ORDER", "2024-02-01", -1, 400);

  const ledger = (await lotsFor(scope)).get("TEST-ORDER")!;
  assert.equal(ledger.lots.length, 1);
  assert.equal(ledger.lots[0]!.unitCost, 300, "the disposal consumed the wrong same-day fill");
  assert.equal(ledger.disposals[0]!.cost, 100);
});

test("A LOT IS RESTATED BY A SPLIT, and the money it cost does not move", async () => {
  /* A fill records the share count as it stood. After a 10-for-1 those shares
     are ten of today's — so a lot built from the raw quantity holds a tenth of
     the units at ten times the unit cost, and the next disposal eats ten times
     what it should. The total cost is the invariant: a split changes how many
     things you own, never what you paid. */
  const { scope, accountId } = await freshScope();
  /* THE SECURITY AND THE SPLIT ARE ON THE SHARED STORE, through `scope.shared`
     rather than a second `globalScope()` — `src/lib/performance.ts` reaches
     both the same way. `upsert` files the security and `resolve` is what gives
     it the symbol `priceSplits.record` is keyed on, exactly as `value-holdings-
     rates.test.ts` establishes the pattern. */
  await scope.shared.securities.upsert({
    id: "TEST-SPLIT", isin: null, name: "Splitter", assetClass: null,
  });
  await scope.shared.securities.resolve("TEST-SPLIT", {
    symbol: "SPLIT.TEST", currency: null, exchange: null,
    provider: "test", resolvedAt: "2024-01-01",
  });
  await scope.shared.priceSplits.record("SPLIT.TEST", [{ date: "2024-06-01", ratio: 10 }]);
  await trade(scope, accountId, "TEST-SPLIT", "2024-01-01", 1.5, -1500);

  const ledger = (await lotsFor(scope)).get("TEST-SPLIT")!;
  const lot = ledger.lots[0]!;
  assert.equal(lot.quantity, 15, "the pre-split lot was not restated in today's shares");
  assert.equal(lot.unitCost, 100);
  assert.equal(lot.quantity * lot.unitCost, 1500, "a split changed what the position cost");
});

test("THE LOTS AGREE WITH THE COST BASIS THE APP ALREADY SHOWS", async () => {
  /* The detail must reconcile to the total or the app has two answers for what
     a position cost — and this is the one place both exist at once. A coin's
     holding is written by the crypto import as the sum of what left the
     account, and the lots are rebuilt from the same transactions, so the two
     are independent computations of one figure. */
  const { scope, accountId } = await freshScope();
  await trade(scope, accountId, "coin:TESTC", "2024-01-01", 0.5, -800);
  await trade(scope, accountId, "coin:TESTC", "2024-03-01", 0.25, -500);
  await trade(scope, accountId, "coin:TESTC", "2024-05-01", -0.3, 700);

  // What the holdings row would carry: everything paid, less nothing — the
  // import derives cost from the transactions exactly this way.
  const spent = 800 + 500;
  const ledger = (await lotsFor(scope)).get("coin:TESTC")!;
  const held = ledger.lots.reduce((s, l) => s + l.quantity * l.unitCost, 0);
  const disposed = ledger.disposals.reduce((s, d) => s + d.cost, 0);

  assert.ok(Math.abs(held + disposed - spent) < 1e-9,
    `lots account for ${held + disposed}, the transactions say ${spent}`);
  assert.deepEqual(ledger.refusals, []);
});

test("A FOREIGN TRADE IS CONVERTED AT THE RATE ON ITS OWN DATE, never at today's", async () => {
  /* THE REAL DATABASE HOLDS ONE OF THESE — a single dollar-denominated purchase
     against two and a half thousand euro ones — and until this was written its
     cost basis went into a euro ledger as a dollar number. That is the 1:1
     assumption `money/currency.ts` exists to kill, arriving where nothing on
     screen would betray it: the lot looks entirely ordinary and the gain of any
     sale that consumes it is wrong by whatever the dollar did.

     THE RATE'S DATE IS THE CLAIM, not merely that a conversion happened. Two
     rates are recorded here, far apart, and only the one in force on the trade
     date gives the expected figure — so converting at today's rate, which is
     what an `asOf` parameter or a default argument would quietly do, fails this
     test rather than passing it with a plausible number. Five years of currency
     movement smeared into a cost basis reads as trading skill.

     In a quote of this file's own, for the reason recorded at `QUOTE`. */
  const { scope, accountId } = await freshScope();
  await fxRate(scope, QUOTE, "2024-01-01", 2);   // 2 per EUR on the day it was bought
  await fxRate(scope, QUOTE, "2026-01-01", 10);  // and a wildly different rate since
  await trade(scope, accountId, "TEST-FX", "2024-02-01", 4, -800, QUOTE);
  await trade(scope, accountId, "TEST-FX", "2026-02-01", -1, 500);

  const ledger = (await lotsFor(scope)).get("TEST-FX")!;
  assert.equal(ledger.lots[0]!.unitCost, 100, "800 at 2/EUR is 400 EUR over 4 units");
  assert.equal(ledger.disposals[0]!.cost, 100);
  assert.equal(ledger.disposals[0]!.proceeds, 500, "a euro trade must pass through untouched");
  assert.deepEqual(ledger.refusals, []);
});

test("a trade in a currency with no rate is REFUSED, not added in as though the rate were 1", async () => {
  /* The alternative is a total that mixes two currencies and looks like one, and
     `convert` returns null rather than the input precisely so a caller has to
     decide. The decision here is to refuse the trade and say so: a lot the app
     cannot price in the reporting currency is a gap in the data, and every
     figure derived from it would inherit the gap silently. */
  const { scope, accountId } = await freshScope();
  await trade(scope, accountId, "TEST-NORATE", "2024-02-01", 4, -800, "ZWL");
  /* A SALE IN THE SAME CURRENCY, because the sign is the part that reached the
     screen wrong. A feed's sell quantity is NEGATIVE, and passing it through put
     "−4" on screen under a noun; the purchase above cannot catch that, since its
     quantity is positive either way. */
  await trade(scope, accountId, "TEST-NORATE", "2024-03-01", -3, 600, "ZWL");

  const ledger = (await lotsFor(scope)).get("TEST-NORATE")!;
  assert.deepEqual(ledger.lots, [], "an unconvertible purchase became a lot");
  assert.equal(ledger.refusals.length, 2);
  for (const f of ledger.refusals) {
    assert.match(f.reason, /ZWL/);
    assert.match(f.reason, /no rate/i);
    assert.equal(f.kind, "unpriced", "an unpriceable trade is not an unmatched sale");
    assert.ok(f.quantity > 0, `a refusal carried ${f.quantity}, which prints as a minus sign`);
  }
  assert.deepEqual(ledger.refusals.map((f) => f.quantity), [4, 3]);
});

test("an instrument with no trades has no ledger, rather than an empty one", async () => {
  // A position that arrived as a holding with no history is not a position with
  // zero lots — the difference is a gap in the data, and the caller must be
  // able to tell them apart.
  const { scope } = await freshScope();
  assert.equal((await lotsFor(scope)).get("NEVER-TRADED"), undefined);
});

test("A STORED REWARD IS A LOT AT ITS ARRIVAL VALUE, in the base currency (khipu-private#31)", async () => {
  /* What the Kraken mapper writes, read back out of the database: amount 0,
     the units, and the day's close as the price. The Realised screen builds
     its lots from here, so a reward that only the mapper understood would be
     refused as uncosted here — and its sale reported against nothing.

     IN A FOREIGN QUOTE, because the basis is money too and is converted at
     the reward's own date exactly as a purchase's cost is. And beside it a
     row with the SAME shape that is not a reward — a transfer in some broker
     stamped with the day's price — which must stay refused: nothing has said
     what that cost. */
  const { scope, accountId } = await freshScope();
  await fxRate(scope, QUOTE, "2024-01-01", 2);
  await scope.store.transactions.create({
    accountId, date: "2024-03-01", amount: 0, currency: QUOTE,
    description: "REWARD TEST-RW 0.5 @ 240.00 · staking", isInternal: true,
    externalId: `lots-${++seq}`, securityId: "TEST-RW", quantity: 0.5, pricePerShare: 240,
  });
  await scope.store.transactions.create({
    accountId, date: "2024-03-01", amount: 0, currency: "EUR",
    description: "Transfer in TEST-TI", externalId: `lots-${++seq}`,
    securityId: "TEST-TI", quantity: 2, pricePerShare: 50,
  });

  const lots = await lotsFor(scope);
  const rw = lots.get("TEST-RW")!;
  assert.deepEqual(rw.refusals, [], "the stored reward was refused as uncosted");
  assert.equal(rw.lots[0]!.unitCost, 120, "0.5 × 240 at 2/EUR is 60 EUR over 0.5 units");
  assert.equal(lots.get("TEST-TI")!.refusals[0]?.kind, "uncosted",
    "a priced transfer in was costed as though it were a reward");
});

/** The two legs of an ISIN change as the importer stores them: a label on each. */
async function isinLegs(
  scope: Scope, accountId: string, day: string, from: string, to: string, quantity: number,
): Promise<void> {
  for (const [securityId, signed, label] of [
    [from, -quantity, ISIN_CHANGE_OUT], [to, quantity, ISIN_CHANGE_IN],
  ] as const) {
    await scope.store.transactions.create({
      accountId, date: day, amount: 0, currency: "EUR", description: `${label} — ${securityId}`,
      externalId: `lots-${++seq}`, securityId, quantity: signed, movement: "transfer",
    });
  }
}

test("AN ISIN CHANGE'S LOTS FOLLOW THE POSITION INTO ITS NEW IDENTIFIER", async () => {
  /* 30 shares out of the old ISIN and 30 into the new one, the same day, both
     transfers — as the broker books a re-listing. Read alone the out-leg was
     "transferred out, not sold" and the in-leg "an acquisition with no cost",
     for shares that were never gone and had a perfectly good basis. */
  const { scope, accountId } = await freshScope();
  const day = "2026-08-19";
  await trade(scope, accountId, "TEST-ISIN-OLD", "2020-03-01", 20, -400);
  await trade(scope, accountId, "TEST-ISIN-OLD", "2021-03-01", 10, -300);
  await isinLegs(scope, accountId, day, "TEST-ISIN-OLD", "TEST-ISIN-NEW", 30);
  const ledgers = await lotsFor(scope);
  const old = ledgers.get("TEST-ISIN-OLD")!, next = ledgers.get("TEST-ISIN-NEW")!;

  assert.deepEqual(old.lots, []);
  assert.deepEqual(old.refusals, []);
  assert.deepEqual(next.refusals, []);
  assert.deepEqual(next.lots.map((l) => [l.date, l.quantity, l.unitCost]), [
    ["2020-03-01", 20, 20], ["2021-03-01", 10, 30],
  ]);
});

test("A SPLIT AFTER THE ISIN CHANGE KEEPS THE LOTS, restated in the new identifier's shares", async () => {
  /* Trades are restated for splits before lots are built, and only the new identifier
     has the split: 10 out of the old one met 20 into the new one, the pair was refused,
     and the shares kept neither their cost nor their dates. */
  const { scope, accountId } = await freshScope();
  await scope.shared.securities.upsert({
    id: "TEST-RENAMED-SPLIT", isin: null, name: "Renamed Splitter", assetClass: null,
  });
  await scope.shared.securities.resolve("TEST-RENAMED-SPLIT", {
    symbol: "RENAMED.TEST", currency: null, exchange: null,
    provider: "test", resolvedAt: "2024-01-01",
  });
  await scope.shared.priceSplits.record("RENAMED.TEST", [{ date: "2025-06-01", ratio: 2 }]);
  await trade(scope, accountId, "TEST-BEFORE-SPLIT", "2023-03-01", 10, -500);
  await isinLegs(scope, accountId, "2024-08-19", "TEST-BEFORE-SPLIT", "TEST-RENAMED-SPLIT", 10);

  const next = (await lotsFor(scope)).get("TEST-RENAMED-SPLIT")!;
  assert.deepEqual(next.refusals, []);
  assert.deepEqual(next.lots.map((l) => [l.date, l.quantity, l.unitCost]), [["2023-03-01", 20, 25]]);
});

test("AN EQUAL QUANTITY OUT AND IN ON ONE DAY IS NOT AN ISIN CHANGE WITHOUT SAYING SO", async () => {
  /* FOUND IN REVIEW. Two unrelated transfers, 10 shares out of one instrument and
     10 into another, same account and day, were read as a corporate action: the
     first instrument's lots became the second's cost. Nothing on either row says
     they are one event, and a cost put on the wrong security is worse than a cost
     left unknown. */
  const { scope, accountId } = await freshScope();
  await trade(scope, accountId, "TEST-COINCIDE-A", "2020-03-01", 10, -100);
  for (const [securityId, quantity, description] of [
    ["TEST-COINCIDE-A", -10, "Transfer out"], ["TEST-COINCIDE-B", 10, "Spin-off — Coincide B"],
  ] as const) {
    await scope.store.transactions.create({
      accountId, date: "2026-08-19", amount: 0, currency: "EUR", description,
      externalId: `lots-${++seq}`, securityId, quantity, movement: "transfer",
    });
  }
  const ledgers = await lotsFor(scope);

  assert.deepEqual(ledgers.get("TEST-COINCIDE-A")!.refusals.map((r) => r.kind), ["transferred"],
    "the out-leg was handed on as a continuation");
  assert.deepEqual(ledgers.get("TEST-COINCIDE-B")!.lots, [], "a cost followed shares nobody said it belonged to");
  assert.deepEqual(ledgers.get("TEST-COINCIDE-B")!.refusals.map((r) => r.kind), ["uncosted"]);
});

test("A SPIN-OFF BESIDE A TRANSFER OUT OF A PARENT THAT STAYS HELD CARRIES NO BASIS", async () => {
  /* FOUND IN VALIDATION. Both rows carry the change label the adapter wrote from date
     and quantity alone. The parent still holds 90, so nothing was renamed: the child
     is shares nobody paid for, and the parent's lots stay where they were. */
  const { scope, accountId } = await freshScope();
  await trade(scope, accountId, "TEST-SPIN-PARENT", "2020-03-01", 100, -1000);
  await isinLegs(scope, accountId, "2026-08-19", "TEST-SPIN-PARENT", "TEST-SPIN-CHILD", 10);
  const ledgers = await lotsFor(scope);

  assert.deepEqual(ledgers.get("TEST-SPIN-CHILD")!.lots, [], "the child took the parent's basis");
  assert.deepEqual(ledgers.get("TEST-SPIN-CHILD")!.refusals.map((r) => r.kind), ["uncosted"]);
  assert.deepEqual(ledgers.get("TEST-SPIN-PARENT")!.refusals.map((r) => r.kind), ["transferred"],
    "the parent's out-leg was handed on as a continuation");
});

test("A SALE OF THE OLD ISIN ON THE DAY OF ITS CHANGE IS STILL A SALE", async () => {
  /* FOUND IN REVIEW. The ledger matched an outgoing row by account, day and
     instrument, so a genuine sale on the day of the change was marked as a
     continuation too: its lots were handed to the new instrument and it vanished
     from Realised. Only the two rows that were paired may continue. */
  const { scope, accountId } = await freshScope();
  await trade(scope, accountId, "TEST-SAMEDAY-OLD", "2020-03-01", 15, -150);
  await trade(scope, accountId, "TEST-SAMEDAY-OLD", "2026-08-19", -5, 60);
  await isinLegs(scope, accountId, "2026-08-19", "TEST-SAMEDAY-OLD", "TEST-SAMEDAY-NEW", 10);
  const ledgers = await lotsFor(scope);
  const old = ledgers.get("TEST-SAMEDAY-OLD")!, next = ledgers.get("TEST-SAMEDAY-NEW")!;

  assert.deepEqual(old.disposals.map((d) => [d.quantity, d.proceeds]), [[5, 60]], "the sale left Realised");
  assert.deepEqual(old.lots, [], "the change closed the old position");
  assert.deepEqual(next.lots.map((l) => [l.date, l.quantity, l.unitCost]), [["2020-03-01", 10, 10]],
    "the new instrument took more, or less, than the change's own quantity");
  assert.deepEqual(next.refusals, []);
});

test("A TRANSFER TO ANOTHER BROKER IS STILL A TRANSFER OUT, NOT A CONTINUATION", async () => {
  const { scope, accountId } = await freshScope();
  const other = (await scope.store.accounts.create({
    sourceKey: `lots-other-${users}`, name: "Other broker", kind: "brokerage", currency: "EUR",
  })).id;
  await trade(scope, accountId, "TEST-MOVE", "2020-03-01", 30, -400);
  for (const [account, quantity] of [[accountId, -30], [other, 30]] as const) {
    await scope.store.transactions.create({
      accountId: account, date: "2026-08-19", amount: 0, currency: "EUR", description: "Transfer",
      externalId: `lots-${++seq}`, securityId: "TEST-MOVE", quantity, movement: "transfer",
    });
  }
  const ledger = (await lotsFor(scope)).get("TEST-MOVE")!;
  assert.deepEqual(ledger.refusals.map((r) => r.kind), ["transferred", "uncosted"]);
});
