import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { getFinanceData } from "@/db/queries";
import { mergedPeriods, monthIndex, periodFor, recentPeriods } from "@/db/rollup";

/* ---------------------------------------------------------------------------
   HOW MANY MONTHS CROSS THE WIRE.

   Cashflow shipped all 57 months to render one. Measured on the real database
   that was 81.2 kB of a 90.3 kB read model — ninety per cent of it — and no
   consumer wanted more than six. Unlike the transactions bug nothing was
   unreachable, so nothing looked broken; it was pure payload, growing by twelve
   months a year.

   These tests are about SIZE AND SHAPE, which is why they assert on counts and
   on the absence of `lines` rather than on figures. The arithmetic of a month
   is covered in categories.test.ts; what is easy to regress here is someone
   widening a window back to "all of them" because it is one character shorter.

   khipu-private#149 MOVED THE FIXTURE ONTO THE PORT. It wrote through `scope.db` for no
   SQLite-specific reason — an account and twenty transactions, nothing this
   file's own subject touches — so the only change below is `scope.store.accounts
   .create` and `scope.store.transactions.create` in place of two `db.insert`s,
   awaited like every other port call already in this file.
--------------------------------------------------------------------------- */

const u = "beefbeef-1111-4111-8111-111111111111";

/* Built once and reused. Seeding per test inserted the same account again and
   every test after the first died on the way in — which is why this is a lazy
   singleton rather than a fixture function that looks stateless and is not.

   A PROMISE RATHER THAN A SCOPE, because the seed is now itself asynchronous
   — the port has no synchronous write — and every caller already awaits
   `seed()`, so the singleton is the pending write, cached before a second
   caller in the same tick can start a second one. */
let seeded: Promise<ReturnType<typeof scopeFor>> | undefined;

async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const sc = scopeFor(u);
    await sc.store.users.ensure({ email: "periods@example.invalid" });
    const acct = (await sc.store.accounts.create({
      sourceKey: "pd-a", name: "Current", institution: "b", kind: "checking",
    })).id;

    // Twenty months, so a twelve-month window has something to leave out.
    let n = 0;
    for (let i = 0; i < 20; i++) {
      const month = `${2023 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
      await sc.store.transactions.create({
        accountId: acct, date: `${month}-14`, amount: -100, currency: "EUR",
        description: "spend", externalId: `pd-${n++}`,
      });
    }
    return sc;
  })();
  return seeded;
}

test("the month index carries no lines — it exists so a picker costs bytes, not kilobytes", async () => {
  const sc = await seed();
  const [index, full] = await Promise.all([monthIndex(sc), mergedPeriods(sc)]);

  assert.equal(index.length, full.length, "the picker must offer every month, not a window");
  for (const m of index) {
    assert.ok(!("lines" in m), `${m.id} carries its category lines into the picker`);
    assert.ok(!("income" in m), `${m.id} carries its income breakdown into the picker`);
  }
  /* NO SIZE-RATIO ASSERTION HERE. The saving is real — 81.2 kB to 4.4 kB on the
     live database — but these months carry one line each, so a ratio measured
     against this fixture would be asserting something about the fixture. The
     structural claim above is the one that holds at any size. */
});

test("recentPeriods is a window, and getFinanceData does not hand out the whole history", async () => {
  const sc = await seed();
  assert.equal((await recentPeriods(sc, 3)).length, 3);
  assert.ok((await mergedPeriods(sc)).length > 12, "seed too small to prove a window is a window");

  const d = await getFinanceData(sc);
  assert.ok(
    d.periods.length <= 12,
    `getFinanceData returned ${d.periods.length} months — it is a window, not the archive`,
  );
});

test("periods: 0 means none, for the page that gets its months elsewhere", async () => {
  // Cashflow reads budgets and meta from here and its months from monthIndex /
  // periodFor. Without this the default window rode along unread and the page
  // shipped 69 months to render one.
  assert.equal((await getFinanceData(await seed(), { periods: 0 })).periods.length, 0);
});

/* THERE IS NO TEST HERE FOR THE MEMO KEY, and there was one until it was
   mutation-tested. `getFinanceData` folds the window into its cache key so two
   callers in one request cannot get each other's answer — but `memo` is a
   deliberate no-op outside a React request scope (see lib/cache.ts, which says
   so), meaning a unit test exercises the uncached path and passes whether the
   key is right or wrong. Removing `:${periods}` from the key left all 236 tests
   green. A test that cannot fail is worse than no test: it is a claim of
   coverage that is not there. The key stays, defensively; nothing calls
   `getFinanceData` twice with different windows in one request today. */

test("an unknown, malformed or absent month falls back to a real one", async () => {
  const sc = await seed();
  const newest = (await mergedPeriods(sc))[0]!;

  for (const asked of [undefined, "", "1999-99", "nonsense", "2025-03'; DROP TABLE"]) {
    const p = await periodFor(sc, asked);
    assert.ok(p, `?month=${asked} produced no period at all`);
    assert.equal(p.id, newest.id, `?month=${asked} should fall back to the newest month`);
  }
});

test("a month that exists is the month you get", async () => {
  const sc = await seed();
  const target = (await mergedPeriods(sc))[4]!;
  assert.equal((await periodFor(sc, target.id))?.id, target.id);
});
