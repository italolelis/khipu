import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { adapter } from "@/storage";
import { globalScope, scopeFor } from "@/lib/scope";
import { valueHoldings } from "@/lib/prices/sync";

/* ---------------------------------------------------------------------------
   `valueHoldings` READS THE RATE TABLE WHEN IT RUNS, NOT BEFORE.

   THE ORDERING IS THE POINT AND IT HAS NO OTHER GUARD. Once `convert` is handed
   its rates instead of fetching them, somebody has to load the table — and in
   `syncPrices` the load has to happen AFTER `fetchFx` has written, because that
   run has just gone and fetched today's rates. A table loaded a few lines
   earlier values tonight's holdings at yesterday's rate for the whole of the
   run that corrected it, and every figure downstream inherits that.

   WHAT MAKES IT WORTH A TEST RATHER THAN A COMMENT is that hoisting the load is
   the obvious tidy-up. It reads as a pure win — one read instead of one per
   call — and nothing about the result looks wrong afterwards: the holdings are
   valued, the figures are plausible, and they are stale by exactly one fetch.
   `src/lib/prices/sync.ts` carries a comment saying so, and a comment is not a
   mechanism.

   SO THE PROPERTY ASSERTED IS THE ONE A HOIST WOULD BREAK: call it twice with a
   new rate written in between, and the second answer must use the new rate. A
   table captured in a parameter, a module-level constant or a memo would hand
   back the first answer twice and fail here. This says nothing about `fetchFx`
   itself — it pins the only half that can silently regress.

   BHD, WHICH NO OTHER SUITE TOUCHES. `fx_rates`, `prices` and `securities` are
   global to the shared test database, so a currency another file also writes
   would make the rate in force whichever sibling ran last.
--------------------------------------------------------------------------- */

const QUOTE = "BHD";
const SYMBOL = "BHTEST";
/* UNIQUE PER RUN, so no earlier run of this file can leave a second holding
   behind and double the figure the whole file is about. The shared tables below
   are still keyed on fixed names — they have to be, because they carry no user
   id — which is why `BHD` and `BHTEST` are codes no other suite touches. */
const USER = randomUUID();
const HOLDING = "Bahrain test fund";

/* `securityKeyFor` derives `name:<lowercased name>` for a holding with no ISIN,
   and `resolvedSymbols` keys on `securities.id` — so the security's id has to
   BE that key for the price to be found at all. */
const SECURITY_ID = `name:${HOLDING.toLowerCase()}`;

const PRICED_ON = "2024-06-01";
const CLOSE = 100;          // BHD
const SHARES = 10;          // so the gross is a round 1,000 BHD

/** Units of the quote per 1 EUR, both on or before `PRICED_ON`. */
const RATE_FIRST = 4;       // written at 2024-01-01
const RATE_SECOND = 5;      // written at 2024-05-01, so it supersedes the first

const scope = scopeFor(USER);
const shared = globalScope().shared;

await scope.store.users.ensure({ name: "Holdings FX", email: "holdingsfx@example.invalid" });

const account = await scope.store.accounts.create({
  sourceKey: "holdingsfx-broker", name: "Broker", kind: "brokerage", currency: "EUR",
});

/* THE SECURITY AND THE CLOSE GO ON THE SHARED STORE, WHICH IS WHAT THEY ARE.
   `securities` and `prices` carry no `user_id` — `src/domain/market.ts` argues
   why they must not — so these are reachable only through the port with no
   identity, and the fixture's `BHD`/`BHTEST` codes are the isolation. */
await shared.securities.upsert({
  id: SECURITY_ID, isin: null, name: HOLDING, assetClass: null,
});
await shared.securities.resolve(SECURITY_ID, {
  symbol: SYMBOL, currency: QUOTE, exchange: null, provider: "test", resolvedAt: PRICED_ON,
});
await shared.prices.record(SYMBOL, [{ date: PRICED_ON, close: CLOSE }], QUOTE);

/* THE POSITION IS WRITTEN THROUGH `holdings.replace`, WHICH IS THE ONLY WAY TO
   WRITE ONE. `src/domain/holdings.ts` has one write method on purpose —
   AGENTS.md: "Appending them triplicates the portfolio, which happened" — and
   because it replaces per account, it is also the reset this fixture used to do
   by hand with two DELETEs. */
await scope.store.holdings.replace([account.id], [{
  accountId: account.id, name: HOLDING, value: 0, shares: SHARES,
}]);
const holdingId = (await scope.store.holdings.list())[0]!.id;

/* `fx.record` REPLACES A RATE ALREADY HELD FOR THE SAME `(quote, date)`, which
   is exactly what `INSERT OR REPLACE` meant here — and it is the production
   semantics rather than the convenient one, because a published rate can be
   revised. `src/domain/global.ts` § record argues it. */
const rateAt = (date: string, rate: number) =>
  shared.fx.record([{ quote: QUOTE, date, rate }]);

const marketValue = async () =>
  (await scope.store.holdings.list()).find((h) => h.id === holdingId)?.marketValue ?? null;

test(`the valuation answers, and it is the ${adapter} adapter answering`, () => {
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

test("A RATE WRITTEN BETWEEN TWO VALUATIONS CHANGES THE SECOND ONE", async () => {
  /* The whole of the ordering guarantee, in two calls. 1,000 BHD of stock at
     4 to the euro is 250; at 5 it is 200. If the table were loaded once and
     handed in, the second call would answer 250 again — which is precisely
     what `syncPrices` would report for every holding if the load moved above
     `fetchFx`. */
  await rateAt("2024-01-01", RATE_FIRST);
  assert.equal((await valueHoldings(scope)).valued, 1, "the fixture priced no holding at all");
  assert.equal(await marketValue(), 250);

  await rateAt("2024-05-01", RATE_SECOND);
  assert.equal((await valueHoldings(scope)).valued, 1);
  assert.equal(await marketValue(), 200,
    "the second valuation reused the first run's rate table — the load has been "
    + "hoisted out of valueHoldings, so a sync that fetches today's rates values "
    + "holdings at yesterday's");
});

test("and a rate published after the valuation date does not reach back for it", async () => {
  /* The other way the same load can be wrong. `rateOn` takes the last rate on
     or before the date, so a rate written after `PRICED_ON` must leave the
     figure alone — reading forward would value a June holding at September's
     rate, which is the "years of currency movement filed as investment
     performance" failure this module was built against. */
  await rateAt("2024-12-01", 50);

  assert.equal((await valueHoldings(scope)).valued, 1);
  assert.equal(await marketValue(), 200,
    "a rate published after the valuation date was used for it");
});

after(async () => {
  /* THE ACCOUNT GOES AND TAKES THE POSITION WITH IT, through the
     `ON DELETE CASCADE` declared once in each schema file. The FX rates and the
     close stay: they are shared rows keyed on codes nothing else in the suite
     uses, there is no delete for either on the port, and leaving them is what
     makes a second run of this file idempotent rather than order-dependent. */
  for (const a of await scope.store.accounts.list()) {
    await scope.store.accounts.remove(a.id);
  }
});
