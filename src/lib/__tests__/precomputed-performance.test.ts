import { inspect } from "node:util";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import { globalScope, scopeFor, type Scope } from "@/lib/scope";
import { analysePerformance, PERFORMANCE_VERSION, performanceKey } from "@/lib/performance";

/* ---------------------------------------------------------------------------
   PORTFOLIO PERFORMANCE, SAVED AS A PRECOMPUTED RESULT IN SHADOW MODE. #130.

   Every page still shows the freshly worked-out result; it is ALSO saved,
   keyed by reader, parameters, valuation day and calculation version, with the
   counters it was built from. Nothing reads it back for display yet (#133), so
   the store is the only place the save can be seen — which is why these tests
   read it through the port, and only through the port.

   THE VERSION PIN AT THE BOTTOM is ADR-0050's "the calculation's own version is
   an input too": a stored result is only as current as the code that built it,
   so a change to performance's output without a new version would let #133
   serve results from the old code. The pin is what makes that fail in CI.
--------------------------------------------------------------------------- */

/* Unique per run: securities and prices are shared tables in the test store,
   and every sibling file writes to them (`converted-performance.test.ts`). */
const RUN = randomUUID().slice(0, 8);

async function reader(): Promise<Scope> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `shadow-${randomUUID()}@example.invalid` });
  return scope;
}

/** One purchase of a priced security, enough for a curve. Returns the account it sits in. */
async function holdsOneFund(scope: Scope, security: string, symbol: string): Promise<string> {
  const shared = globalScope().shared;
  await shared.securities.upsert({ id: security, isin: null, name: "Shadow test fund", assetClass: null });
  await shared.securities.resolve(security, {
    symbol, currency: "EUR", exchange: null, provider: "test", resolvedAt: "2024-01-02",
  });
  await shared.prices.record(symbol, [
    { date: "2024-01-02", close: 100 },
    { date: "2024-03-01", close: 110 },
    { date: "2024-06-03", close: 104 },
  ], "EUR");
  const { id: accountId } = await scope.store.accounts.create({
    sourceKey: `shadow-${RUN}`, name: "Broker", kind: "brokerage", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId, date: "2024-01-02", amount: -1_000, currency: "EUR",
    description: `Buy ${security}`, externalId: `${security}-buy`, securityId: security, quantity: 10,
  });
  await scope.store.transactions.create({
    accountId, date: "2024-04-02", amount: 500, currency: "EUR",
    description: `Sell ${security}`, externalId: `${security}-sell`, securityId: security, quantity: -4,
  });
  await scope.store.transactions.create({
    accountId, date: "2024-05-02", amount: 12, currency: "EUR",
    description: "Dividend from the shadow test fund", externalId: `${security}-div`,
  });
  return accountId;
}

/** What the store holds for this reader and these options, parsed; undefined when nothing. */
async function stored(scope: Scope, opts: Parameters<typeof performanceKey>[0] = {}) {
  const row = await scope.store.precomputed.read("performance", performanceKey(opts));
  return row ? JSON.parse(row.result) as unknown : undefined;
}

/** JSON drops `undefined` fields, so the fresh result is compared in the shape that was saved. */
const asSaved = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;

test("THE PAGE GETS THE FRESH RESULT, AND THE SAME RESULT IS SAVED", async () => {
  const scope = await reader();
  await holdsOneFund(scope, `SHADOW-A-${RUN}`, `SHA.${RUN}`);

  const shown = await analysePerformance(scope);
  assert.ok(shown, "the fixture produced no performance");
  assert.deepEqual(await stored(scope), asSaved(shown));
});

test("THE PARAMETERS ARE PART OF THE KEY: a window is saved apart from the whole history", async () => {
  const scope = await reader();
  await holdsOneFund(scope, `SHADOW-B-${RUN}`, `SHB.${RUN}`);

  const plain = await analysePerformance(scope);
  const windowed = await analysePerformance(scope, { from: "2024-03-01" });
  assert.deepEqual(await stored(scope), asSaved(plain));
  assert.deepEqual(await stored(scope, { from: "2024-03-01" }), asSaved(windowed));
});

test("THE END OF THE WINDOW IS PART OF THE KEY: a wrapped year is saved apart from a walk ending today", async () => {
  /* #156: Wrapped passes `to`. Same start, same day, two different curves. */
  const scope = await reader();
  await holdsOneFund(scope, `SHADOW-T-${RUN}`, `SHT.${RUN}`);
  const year = { from: "2024-03-01", to: "2024-05-31" };

  const today = await analysePerformance(scope, { from: year.from });
  const wrapped = await analysePerformance(scope, year);
  assert.equal(wrapped?.points.at(-1)?.date, year.to);
  assert.deepEqual(await stored(scope, { from: year.from }), asSaved(today));
  assert.deepEqual(await stored(scope, year), asSaved(wrapped));
});

test("A READER WITH NO TRADES IS SHOWN NOTHING, as before, and that is what is saved", async () => {
  const scope = await reader();
  assert.equal(await analysePerformance(scope), null);
  assert.equal(await stored(scope), null);
});

test("A READING THROUGH A GRANT NEVER WRITES TO THE STORE", async () => {
  /* ADR-0050 § 2 and ADR-0003: a Grant reading is always worked out on read, so
     revoking the Grant needs no cleanup. The Member being read must find
     nothing in their own store that another Member's reading put there. */
  const owner = await reader();
  await holdsOneFund(owner, `SHADOW-G-${RUN}`, `SHG.${RUN}`);
  const viewer = randomUUID();

  const shown = await analysePerformance({ ...owner, grantedTo: viewer });
  assert.ok(shown, "a Grant reading still gets the figure");
  assert.equal(await stored(owner), undefined, "a Grant reading wrote to the store");
});

/* ---------------------------------------------------------------------------
   THE VERSION PIN.

   Performance's output on a fixed fixture, on a fixed day, hashed. When the
   hash changes, the output changed — and every result already stored was
   built by the old code. Bump `PERFORMANCE_VERSION` in `lib/performance.ts`
   (which makes every stored result a miss) and re-pin both values here.
   Re-pinning the hash WITHOUT the bump is the one wrong fix.

   THE CLOCK IS FIXED because the curve runs to today: without it the output,
   and the hash, would change every night.

   THE FIXTURE HOLDS A POSITION NO TRADE REBUILDS, because the pin sees only
   what its fixture reaches: `uncoveredAccounts` joined the output (#156) and a
   fixture without one hashed the same. The account's id is a fresh uuid, so it
   is replaced by a word before hashing.
--------------------------------------------------------------------------- */
const PINNED = { version: 2, sha256: "9d234726e1e1d4825916a207c57156099535cceb9f2e9ccbddf0683f9da43706" };

test("PERFORMANCE'S OUTPUT IS PINNED TO ITS CALCULATION VERSION", async (t) => {
  const scope = await reader();
  /* Fixed ids, not per-run ones: account names and security ids reach the
     output. The prices are rewritten each run, to the same values. */
  const accountId = await holdsOneFund(scope, "SHADOW-PIN", "SHPIN.TEST");
  await scope.store.holdings.replaceAll([{ accountId, name: "Untraded pin fund", value: 500, shares: 5 }]);

  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2024-07-01T12:00:00Z") });
  const output = await analysePerformance(scope);
  mock.timers.reset();
  assert.ok(output?.points.length, "the pinned fixture produced no curve, so the pin would pin nothing");
  assert.ok(output.uncoveredAccounts?.length, "the pinned fixture no longer reaches the uncovered accounts");

  const sha256 = createHash("sha256").update(JSON.stringify(output).replaceAll(accountId, "ACCOUNT")).digest("hex");
  assert.equal(PINNED.version, PERFORMANCE_VERSION,
    "PERFORMANCE_VERSION moved: re-pin `sha256` below to the new output, and `version` to match");
  assert.equal(sha256, PINNED.sha256,
    "performance's output changed: bump PERFORMANCE_VERSION in lib/performance.ts, then re-pin");
});

/* ---------------------------------------------------------------------------
   THE SHADOW COPY CAN NEVER COST THE PAGE ITS FIGURE. Review of #129.

   Nothing reads the saved copy back yet, so a store that cannot read its
   counters or cannot save must leave the page exactly as it was without one.
   The store is wrapped rather than broken for real: the failures that matter —
   a lock timeout, a dropped connection — are not ones a fixture can provoke.
--------------------------------------------------------------------------- */

type Precomputed = Scope["store"]["precomputed"];

/** This reader's scope, with some of the precomputed store's methods replaced. */
function withPrecomputed(scope: Scope, replace: Partial<Precomputed>): Scope {
  const real = scope.store.precomputed;
  const precomputed = new Proxy(real, {
    get: (target, name) => (name in replace ? replace[name as keyof Precomputed] : Reflect.get(target, name)),
  });
  const store = new Proxy(scope.store, {
    get: (target, name) => (name === "precomputed" ? precomputed : Reflect.get(target, name)),
  });
  return { ...scope, store };
}

test("A SAVE THAT THROWS STILL LEAVES THE PAGE ITS FIGURE", async (t) => {
  const scope = await reader();
  await holdsOneFund(scope, `SHADOW-F-${RUN}`, `SHF.${RUN}`);
  const expected = await analysePerformance(scope);

  const log = t.mock.method(console, "error", () => {});
  const marker = "private-result";
  // A database's code, and the one a dropped connection carries.
  for (const code of ["23505", "ECONNREFUSED"]) {
    const cause = Object.assign(new Error(marker), { code });
    const failure = Object.assign(new Error(marker, { cause }), { params: [marker] });
    const failing = withPrecomputed(scope, {
      read: async () => null,
      saveIfUnchanged: () => Promise.reject(failure),
    });
    log.mock.resetCalls();
    assert.deepEqual(await analysePerformance(failing), expected);
    assert.equal(log.mock.callCount(), 1);
    const output = inspect(log.mock.calls[0].arguments);
    assert.ok(!output.includes(marker));
    assert.match(output, new RegExp(code));
  }
});

test("A COUNTER READ THAT THROWS STILL LEAVES THE PAGE ITS FIGURE", async () => {
  const scope = await reader();
  await holdsOneFund(scope, `SHADOW-C-${RUN}`, `SHC.${RUN}`);
  const expected = await analysePerformance(scope);

  const failing = withPrecomputed(scope, {
    counters: () => Promise.reject(new Error("the store is down")),
  });
  assert.deepEqual(await analysePerformance(failing), expected);
});

test("A RESULT ALREADY SAVED FROM THE SAME COUNTERS IS NOT SAVED AGAIN", async () => {
  /* Two thousand points stringified and written on every render, to store what
     is already there. */
  const scope = await reader();
  await holdsOneFund(scope, `SHADOW-S-${RUN}`, `SHS.${RUN}`);
  await analysePerformance(scope);

  let saves = 0;
  const counting = withPrecomputed(scope, {
    saveIfUnchanged: (...args) => { saves++; return scope.store.precomputed.saveIfUnchanged(...args); },
  });
  await analysePerformance(counting);
  assert.equal(saves, 0, "an unchanged result was written again");

  /* And a moved counter still saves: the skip is only for an identical row. */
  await scope.store.precomputed.advance(["settings"]);
  await analysePerformance(counting);
  assert.equal(saves, 1, "a result built from moved counters was not saved");
});

test("THE CURVE ENDS ON THE DAY IT IS SAVED UNDER, even across midnight", async (t) => {
  /* The key's day and the curve's last day were two reads of the clock. A
     calculation straddling midnight saved tomorrow's curve under today's key. */
  const scope = await reader();
  await holdsOneFund(scope, `SHADOW-M-${RUN}`, `SHM.${RUN}`);

  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2024-07-01T23:59:59Z") });
  const ticking = withPrecomputed(scope, {
    counters: async (names) => {
      const out = await scope.store.precomputed.counters(names);
      t.mock.timers.tick(2_000);
      return out;
    },
  });
  const shown = await analysePerformance(ticking);
  mock.timers.reset();

  const row = await scope.store.precomputed.read("performance", {
    ...performanceKey({}), day: "2024-07-01",
  });
  assert.ok(row, "nothing was saved under the day the calculation started");
  assert.equal(shown?.points.at(-1)?.date, "2024-07-01");
});
