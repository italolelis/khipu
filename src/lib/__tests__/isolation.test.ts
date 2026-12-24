import assert from "node:assert/strict";
import { test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { getDbStats, getFinanceData } from "@/db/queries";
import { hasTransactions, mergedPeriods } from "@/db/rollup";
import { computeOverview, computeSignals } from "@/lib/signals";
import { analysePerformance, reconcilePositions } from "@/lib/performance";
import { analyseDividends } from "@/lib/dividends";
import { getProfile, saveProfile } from "@/lib/profile";
import {
  createEmployer, createGrant, listEmployers, listGrants, recordNewsCheck,
} from "@/lib/equity-records";
import { summariseGrants } from "@/lib/equity";
import { ingest } from "@/lib/sources/importer";

/* ---------------------------------------------------------------------------
   THE GATE.

   Two users, deliberately lopsided: ALICE has a full financial life, BOB has
   almost nothing. Every read path is then run as Bob and asserted to see only
   Bob's data.

   Bob is the one who is checked because his numbers are small and knowable. If
   any query loses its scope, Alice's four-figure amounts appear in Bob's
   totals and the assertion fails on a specific number rather than on a vague
   "something differs". A leak in the other direction — Alice seeing Bob's
   rounding error — could hide inside her totals unnoticed, which is exactly
   why the small account is the probe.

   Every one of these failures is silent in production. There is no error, no
   log line, no visual difference: just a larger, entirely believable number.

   khipu-private#149. EVERY FIXTURE BELOW NOW GOES THROUGH `scope.store` (or `scope.shared`
   for the market-data tables), and not one assertion changed: the same figures
   are still read back through `getFinanceData`, `mergedPeriods`, `computeOverview`
   and the rest, exactly as before. `src/lib/__tests__/property-claiming.test.ts`
   is the pattern this copies.

   TWO CONSTRUCTS HELD THIS FILE BACK LONGEST AND BOTH ARE WORTH KNOWING ABOUT,
   because neither was resolved by migrating this file. `OneOffStore` was
   read-only, and the argument against declaring a write was that its only
   exerciser would be a test — so it waited until `scripts/seed.ts`, the real
   writer, came onto the port in this same ticket, and `oneOffs.replace` is that
   write rather than one invented here.

   AND THE USER DELETE IS THE ONE THIS REPOSITORY ARGUED AGAINST AND THEN ADDED.
   `src/domain/store.ts` says a method whose only caller is a test is a method
   somebody eventually calls in anger, and that still holds for
   `store.users.remove`, which does not exist: a live `Scope` whose user row is
   gone fails every subsequent write on a foreign key.
   `GlobalStore.identities.remove` is a different thing on a different store, and
   `src/domain/identity.ts` argues it at length — the short version is that the
   cascade is the invariant multi-tenancy rests on, this is the only place it is
   asserted end to end, and it could not be asserted on Postgres at all without
   it. A missing `ON DELETE CASCADE` in one of two schema declarations is exactly
   the kind of difference the DDL comparison can see and behaviour otherwise
   cannot.
--------------------------------------------------------------------------- */

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

const alice = scopeFor(ALICE);
const bob = scopeFor(BOB);

async function makeUser(id: string, email: string, name?: string) {
  await scopeFor(id).store.users.ensure({ email, name });
}

/** A complete little financial life, so every read path has something to find. */
async function seed(userId: string, opts: {
  accountName: string; balance: number; salary: number;
  spend: number; holdingValue: number; shares: number; month: string;
}) {
  const scope = scopeFor(userId);

  const account = await scope.store.accounts.create({
    sourceKey: `iso-${userId}`, name: opts.accountName,
    institution: "isolation", kind: "checking", currency: "EUR",
  });
  const accountId = account.id;

  await scope.store.balances.record({ accountId, date: `${opts.month}-28`, balance: opts.balance });

  const category = await scope.store.categories.create({
    slug: "groceries", name: "Groceries", bucket: "variable",
  });
  const categoryId = category.id;

  /* THE SHARED SECURITIES TABLE, THROUGH `scope.shared` — `Scope` widens to a
     `GlobalScope` structurally, so this is the same repository set
     `globalScope()` would hand back. `currency` is not on `Securities.upsert`:
     it is written only by `resolve()`, once a listing is found, and nothing
     this test reads depends on it. */
  const securityId = `ISO${userId.slice(0, 4)}`;
  await scope.shared.securities.upsert({
    id: securityId, isin: securityId, name: "Isolation Fund", assetClass: null,
  });

  await scope.store.transactions.create({
    accountId, date: `${opts.month}-01`, amount: opts.salary, currency: "EUR",
    description: "Salary", externalId: `${userId}-salary`,
  });
  await scope.store.transactions.create({
    accountId, date: `${opts.month}-05`, amount: -opts.spend, currency: "EUR",
    description: "Supermarket", categoryId, externalId: `${userId}-spend`,
  });
  await scope.store.transactions.create({
    accountId, date: `${opts.month}-10`, amount: 25, currency: "EUR",
    description: "Dividend Isolation Fund", securityId, externalId: `${userId}-div`,
  });

  await scope.store.holdings.replace([accountId], [{
    accountId, name: "Isolation Fund", isin: securityId,
    value: opts.holdingValue, shares: opts.shares, costBasis: opts.holdingValue,
  }]);

  const period = await scope.store.periods.create(
    { key: opts.month, label: opts.month, netIncome: opts.salary, source: "manual" },
    [{ category: "Groceries", bucket: "variable", amount: opts.spend }],
  );
  const periodId = period.id;

  /* WHOLESALE, BECAUSE THAT IS THE ONLY WRITE THE TABLE HAS. A one-off has no
     id of its own to upsert against, so `OneOffStore.replace` is the port's
     single write — khipu-private#149 added it for `scripts/seed.ts`, which is the real
     writer. Each user here is minted fresh, so replacing this scope's set is
     the same thing as inserting one. */
  await scope.store.oneOffs.replace([
    { periodId, label: "Bonus", amount: opts.salary, date: `${opts.month}-15` },
  ]);

  await scope.store.budgets.set(categoryId, opts.spend);
  /* FUNDED FROM THIS USER'S OWN ACCOUNT, so the isolation claim covers the link
     and not only the Goal. Progress is read through `goal_funding`, which is a
     second table a leak could cross. */
  const goal = await scope.store.goals.create({ name: "Buffer", target: 1000 });
  await scope.store.goals.setFunding(goal.id, [accountId]);
}

await makeUser(ALICE, "alice@example.invalid", "Alice");
await makeUser(BOB, "bob@example.invalid", "Bob");

// Wildly different magnitudes, so a leak shows up as a wrong NUMBER.
await seed(ALICE, { accountName: "Alice current", balance: 500_000, salary: 9_000,
  spend: 4_000, holdingValue: 250_000, shares: 1_000, month: "2024-03" });
await seed(BOB, { accountName: "Bob current", balance: 7, salary: 11,
  spend: 3, holdingValue: 13, shares: 1, month: "2024-03" });

(await saveProfile(alice, { currency: "EUR" }));
(await saveProfile(bob, { currency: "EUR" }));

/* --------------------------------- reads --------------------------------- */

test("getFinanceData returns only the caller's rows", async () => {
  const d = await getFinanceData(bob);
  assert.equal(d.meta.owner, "Bob", "the profile came from the wrong user");
  assert.equal(d.accounts.length, 1);
  assert.equal(d.accounts[0]!.name, "Bob current");
  assert.equal(d.accounts[0]!.balance, 7);
  assert.equal(d.holdings.length, 1);
  assert.equal(d.holdings[0]!.value, 13);
  assert.equal(d.budgets.length, 1);
  assert.equal(d.budgets[0]!.category, "Groceries");
  assert.equal(d.budgets[0]!.monthly, 3);
  assert.equal(d.oneOffs.length, 1);
  assert.equal(d.oneOffs[0]!.amount, 11);
  assert.equal(d.goals.length, 1);
});

test("getDbStats counts only the caller's rows", async () => {
  const stats = await getDbStats(bob);
  const values = Object.values(stats).filter((v) => typeof v === "number") as number[];
  for (const v of values) {
    assert.ok(v < 100, `a count of ${v} is far too large for Bob — Alice's rows are included`);
  }
});

test("mergedPeriods does not merge across users", async () => {
  const mine = await mergedPeriods(bob);
  assert.ok(mine.length >= 1);
  for (const p of mine) {
    assert.ok(
      Math.abs(p.netIncome) < 100,
      `period ${p.id} has netIncome ${p.netIncome} — that is Alice's salary`,
    );
    for (const l of p.lines) {
      assert.ok(Math.abs(l.amount) < 100, `line ${l.category} is ${l.amount}, not Bob's`);
    }
  }
});

test("the cashflow rollup does not sum another user's spending", async () => {
  // rollup.ts is the single highest-consequence query in the codebase: it
  // feeds netIncome, savingsRate, emergencyRunway and the AI prompt. Unscoped
  // it produces a larger, entirely believable number.
  const mine = await mergedPeriods(bob);
  const total = mine.flatMap((p) => p.lines).reduce((a, l) => a + Math.abs(l.amount), 0);
  assert.ok(total < 100, `Bob's categorised spend totals ${total}; Alice spent 4000`);
});

test("hasTransactions is per user", async () => {
  assert.equal(await hasTransactions(bob), true);
  const empty = scopeFor("33333333-3333-4333-8333-333333333333");
  await empty.store.users.ensure({ email: "nobody@example.invalid" });
  assert.equal(await hasTransactions(empty), false, "a user with no data sees someone else's");
});

test("signals and the overview are computed from one user's data only", async () => {
  const overview = await computeOverview(bob);
  assert.ok(
    overview.portfolioValue === undefined || overview.portfolioValue < 100,
    `portfolio value ${overview.portfolioValue} includes Alice's 250000`,
  );
  assert.ok(
    Math.abs(overview.netWorth.net) < 1000,
    `net worth ${overview.netWorth.net} includes Alice`,
  );

  const report = await computeSignals(bob);
  assert.ok(
    Math.abs(report.totalOnTheTable) < 1000,
    `signals total ${report.totalOnTheTable} is Alice-sized`,
  );
  for (const sig of [...report.worthMoney, ...report.worthAttention]) {
    assert.ok(
      !/\b(9,?000|4,?000|250,?000|500,?000)\b/.test(JSON.stringify(sig)),
      `a signal quotes one of Alice's amounts: ${JSON.stringify(sig)}`,
    );
  }
});

test("performance and reconciliation stay within one user", async () => {
  const perf = (await analysePerformance(bob, {}));
  const last = perf?.points.at(-1);
  if (last) {
    assert.ok(last.value < 1000, `end value ${last.value} includes Alice's portfolio`);
  }
  // The reconciliation compares recorded shares against those implied by
  // transactions. Compared across users it once reported a 2,754% discrepancy.
  for (const r of (await reconcilePositions(bob))) {
    assert.ok(Math.abs(r.actual) <= 1, `${r.name}: ${r.actual} shares — Alice holds 1000`);
  }
});

test("dividends are not pooled across users", async () => {
  const d = await analyseDividends(bob);
  assert.ok(
    d.trailing12 < 100 && d.totalReceived < 100,
    `Bob received ${d.totalReceived} (trailing ${d.trailing12}); each user has one 25 dividend`,
  );
});

test("the profile is per user", async () => {
  // The name now comes from `users`, so this also checks the join that
  // replaced meta.owner does not read the wrong row.
  assert.equal((await getProfile(alice)).owner, "Alice");
  assert.equal((await getProfile(bob)).owner, "Bob");
  (await saveProfile(bob, { currency: "USD" }));
  assert.equal((await getProfile(alice)).currency, "EUR", "saving Bob's profile changed Alice's");
  assert.equal((await getProfile(alice)).owner, "Alice");
});

/* --------------------------------- writes -------------------------------- */

test("the same natural keys coexist for two users", async () => {
  // Both users have a "Groceries" slug, a "2024-03" period and a Groceries
  // budget. A global unique index would have collided on the second insert
  // and quietly rewritten the first user's row.
  //
  // khipu-private#149: EACH SCOPE'S OWN READ, RATHER THAN ONE QUERY FILTERED TO ALICE OR
  // BOB. `categoriesWithSlug` and `periods.list()` are both already scoped to
  // the caller, so "restricted to Alice and Bob" is now structural rather than
  // a filter this test has to apply — and the same collision this test
  // guards against would surface here too: a global unique index would make
  // one of the two reads below come back empty instead of with the other
  // user's row, because that row would have been overwritten out from under it.
  const aliceCats = await alice.store.reports.categoriesWithSlug("groceries");
  const bobCats = await bob.store.reports.categoriesWithSlug("groceries");
  assert.equal(aliceCats.length, 1, "Alice should see exactly her own Groceries category");
  assert.equal(bobCats.length, 1, "Bob should see exactly his own Groceries category");
  assert.notEqual(aliceCats[0]!.id, bobCats[0]!.id, "the surrogate ids collided");

  const alicePeriods = (await alice.store.periods.list()).filter((p) => p.key === "2024-03");
  const bobPeriods = (await bob.store.periods.list()).filter((p) => p.key === "2024-03");
  assert.equal(alicePeriods.length, 1);
  assert.equal(bobPeriods.length, 1);
});

test("equity is per user, and one reader's grants are invisible to another", async () => {
  /* THE GATE HAS TO GROW WITH THE SCHEMA, which is the point of it being a test
     rather than a review habit — `employers` and `grants` are two new tables of
     one person's employment history, and a leak here is somebody else's
     compensation showing up in your own record.

     BOTH USERS TAKE THE SAME EMPLOYER NAME, deliberately. The unique index is
     `(user_id, name)`, and a global one would have collided on the second insert
     and quietly handed Bob's grants to Alice's company — the same failure the
     Groceries category above exists to catch, on a table added long afterwards. */
  const acme = { name: "Acme GmbH" };
  const aliceEmployer = (await createEmployer(alice, acme));
  const bobEmployer = (await createEmployer(bob, acme));
  assert.notEqual(aliceEmployer, bobEmployer, "the surrogate ids collided");

  (await createGrant(alice, {
    employerId: aliceEmployer, kind: "vsop", units: 400_000,
    grantedOn: "2024-03-01", currency: "EUR",
  }));
  (await createGrant(bob, {
    employerId: bobEmployer, kind: "rsu", units: 6,
    grantedOn: "2024-03-01", currency: "EUR",
  }));

  // Bob is the probe, because his figures are small and knowable: a leak shows
  // up as Alice's six-figure unit count rather than as a vague difference.
  const mine = (await listGrants(bob));
  assert.equal(mine.length, 1);
  assert.equal(mine[0]!.units, 6, "that is Alice's grant");
  assert.equal(summariseGrants(mine).units, 6);

  const theirs = (await listEmployers(bob));
  assert.equal(theirs.length, 1, "Alice's employer is in Bob's list");
  assert.equal(theirs[0]!.grants, 1, "the per-employer count crossed the boundary");

  // And a write against the other's row is refused, not silently applied.
  await assert.rejects(async () => (await createGrant(bob, {
    employerId: aliceEmployer, kind: "vsop", units: 1,
    grantedOn: "2024-03-01", currency: "EUR",
  })), /No such employer/);

  /* FINANCING NEWS TOO, AND THIS IS WHY THE GATE IS A TEST. `financing_events`
     is a third table of one person's employment history, and its rows are joined
     into the employer list by a separate query — the exact shape that gets a
     `user_id` predicate everywhere except the one place added last.

     A LEAK HERE NAMES A COMPANY, which is worse than a number: it tells one
     reader which employer another reader is watching for funding rounds. */
  (await recordNewsCheck(alice, aliceEmployer, [{
    event: "Series C", on: "2026-03-12", url: "https://example.invalid/alice",
    source: "Acme announced a Series C.", valuation: null, valuationCurrency: null,
  }], "2026-06-01"));

  const after = (await listEmployers(bob));
  assert.deepEqual(after[0]!.news.events, [], "Alice's article is on Bob's employer");
  assert.equal(after[0]!.news.checkedAt, null, "and her check is dated on his row");

  // And the write refuses another user's employer rather than writing to it.
  await assert.rejects(async () => (await recordNewsCheck(bob, aliceEmployer, [], "2026-06-01")),
    /No such employer/);
});

test("a delete scoped to one user leaves the other intact", async () => {
  const victim = "44444444-4444-4444-8444-444444444444";
  const doomed = scopeFor(victim);
  await doomed.store.users.ensure({ email: "victim@example.invalid" });
  await seed(victim, { accountName: "Doomed", balance: 1, salary: 1, spend: 1,
    holdingValue: 1, shares: 1, month: "2024-04" });

  const bobBefore = await getDbStats(bob);
  /* THROUGH THE STORE WITH NO IDENTITY, WHICH IS WHERE khipu-private#149 PUT IT. `UserWrites`
     has `ensure`, `current` and `touch` and deliberately nothing that removes
     the row a scope IS — a live `Scope` whose user is gone fails every
     subsequent write on a foreign key. `GlobalStore.identities.remove` is the
     honest home for an operation about a user that is about to stop existing,
     and `src/domain/identity.ts` argues at length why it earns its place here
     when `store.users.remove` does not. */
  await globalScope().shared.identities.remove(victim);

  assert.equal(await hasTransactions(doomed), false, "the cascade did not remove the user's rows");
  assert.deepEqual(await getDbStats(bob), bobBefore, "deleting one user changed another's data");
});

/* ------------------------- regressions, one per bug ------------------------ */

test("the per-user upsert targets that actually exist in the DDL", async () => {
  // Both `connections` and `app_settings` were converted to the three-argument
  // sqliteTable form and the index array was never added, so the DDL shipped
  // with no unique constraint. SQLite rejects an ON CONFLICT naming one that
  // does not exist, which meant connecting ANY source and saving the AI model
  // or the benchmark all threw. Nothing typechecked it: drizzle happily
  // compiles a conflict target the database has never heard of.
  //
  // khipu-private#149: THROUGH `scope.store.connections.save`, WHICH ISSUES THE SAME
  // `onConflictDoUpdate` THE RAW VERSION OF THIS TEST DID BY HAND — so a
  // regressed DDL still throws here, from the port rather than around it.
  // `statusDetail` carries the marker `label` used to, because `label` is not
  // on `ConnectionPatch`: it is written once at connect time and the port
  // never refreshes it, the same way `./connections.ts` argues a status write
  // must not be allowed to mint a row nobody configured.
  await bob.store.connections.save("bunq", { status: "connected", statusDetail: "first" });
  await bob.store.connections.save("bunq", { status: "connected", statusDetail: "second" });

  const bobs = (await bob.store.connections.list()).filter((c) => c.sourceId === "bunq");
  assert.equal(bobs.length, 1, "the upsert duplicated instead of replacing");

  // And the same source for a DIFFERENT user must be a SECOND row. A global
  // unique on sourceId would have let Alice's connect overwrite Bob's
  // encrypted API key — and then read it.
  await alice.store.connections.save("bunq", { status: "connected", statusDetail: "alice" });
  const alices = (await alice.store.connections.list()).filter((c) => c.sourceId === "bunq");
  const bobsAfterAlice = (await bob.store.connections.list()).filter((c) => c.sourceId === "bunq");
  assert.equal(alices.length + bobsAfterAlice.length, 2, "two users cannot both connect the same bank");
  assert.equal(
    bobsAfterAlice[0]!.statusDetail,
    "second", "Alice's connect overwrote Bob's row",
  );

  for (const scope of [alice, bob]) {
    await scope.store.settings.set("portfolio.benchmark", `v:${scope.userId}`);
  }
  assert.equal(
    await bob.store.settings.get("portfolio.benchmark"),
    `v:${BOB}`, "one user's setting overwrote another's",
  );
});

test("the uncategorised-spend signal counts only the caller's rows", async () => {
  // This query had no user_id predicate and no bound parameter at all, so the
  // overview showed a signal card carrying every user's uncategorised total.
  const report = await computeSignals(bob);
  const card = [...report.worthMoney, ...report.worthAttention]
    .find((x) => x.id === "uncategorised");
  if (card) {
    assert.ok(
      !/\b4,?000\b|\b9,?000\b/.test(JSON.stringify(card)),
      `the card quotes Alice's spending: ${card.detail}`,
    );
  }
});

test("a manual aggregate is matched to its month, and reads as full coverage", async () => {
  /* periods.id used to BE "2026-05" and is now a surrogate UUID, with the
     month on `key`. Two comparisons in rollup.ts were left on `id`, so a UUID
     was tested against a month string, `agg` was never found, and the
     reconstructed aggregate silently vanished from the rollup — every month
     rendering "partial" beside an average card still calling those same months
     complete. No error, and the totals were wrong rather than missing. */
  const owner = "55555555-5555-4555-8555-555555555555";
  const scope = scopeFor(owner);
  await scope.store.users.ensure({ email: "aggregate@example.invalid" });

  await scope.store.periods.create(
    { key: "2023-01", label: "January 2023", netIncome: 5000, source: "manual", isDerived: false },
    [{ category: "Rent", bucket: "fixed", amount: 1200 }],
  );

  const jan = (await mergedPeriods(scope)).find((p) => p.id === "2023-01");
  assert.ok(jan, "the manual period did not appear at all — the month key did not match");
  assert.equal(jan!.coverage, "full", "a reconstructed month must not read as partial");
  assert.equal(jan!.netIncome, 5000, "the aggregate's income was dropped");
  assert.ok(
    jan!.lines.some((l) => l.category === "Rent" && l.amount === 1200),
    "the aggregate's lines were dropped from the rollup",
  );
});

test("a hand-built aggregate is retired once its sources are imported", async () => {
  /* THIS ONE COST TRUST, so it gets a test.

     `periods.coversSources` exists so live transactions from a source the
     aggregate already accounts for are not added on top. Correct while the
     aggregate is the better record — and wrong the moment every source it
     covers is imported. An aggregate month claimed a modest income and
     shadowed a single large payment sitting in the imported data. Nothing
     was missing and nothing errored; the screen preferred a worse number. */
  const owner = "66666666-6666-4666-8666-666666666666";
  const scope = scopeFor(owner);
  await scope.store.users.ensure({ email: "agg@example.invalid" });

  const account = await scope.store.accounts.create({
    sourceKey: "agg-ing", name: "Girokonto", institution: "ing", kind: "checking",
  });
  const accountId = account.id;

  // An aggregate that claims to cover ING, and understates the month.
  await scope.store.periods.create(
    { key: "2023-06", label: "June 2023", netIncome: 1000,
      source: "manual", isDerived: false, coversSources: "ing" },
    [{ category: "Rent", bucket: "fixed", amount: 500 }],
  );

  // Before any transactions, the aggregate is the only record and must be used.
  let june = (await mergedPeriods(scope)).find((p) => p.id === "2023-06")!;
  assert.equal(june.netIncome, 1000, "the aggregate should be used while nothing supersedes it");

  // Now import the real thing, including a large payment the aggregate missed.
  await scope.store.transactions.create({
    accountId, date: "2023-06-15", amount: 1000, currency: "EUR",
    description: "Salary", externalId: "agg-1",
  });
  await scope.store.transactions.create({
    accountId, date: "2023-06-20", amount: 56306.87, currency: "EUR",
    description: "Acme GmbH", externalId: "agg-2",
  });
  await scope.store.transactions.create({
    accountId, date: "2023-06-02", amount: -700, currency: "EUR",
    description: "Landlord", externalId: "agg-3",
  });

  june = (await mergedPeriods(scope)).find((p) => p.id === "2023-06")!;
  assert.ok(
    june.netIncome > 57_000,
    `income is ${june.netIncome} — the aggregate is still shadowing the imported payment`,
  );
  assert.equal(june.coverage, "full", "a month built from complete transactions is not partial");
  assert.match(june.coverageNote ?? "", /now imported/);
});

test("a credit card cannot pay you", async () => {
  // A €600 ticket refund on the Amex account was counted as income because
  // it cleared the €500 income floor. Nothing on a card is earnings: every
  // positive is a refund or a settlement.
  const owner = "88888888-8888-4888-8888-888888888888";
  const scope = scopeFor(owner);
  await scope.store.users.ensure({ email: "card@example.invalid" });

  const cardAccount = await scope.store.accounts.create({
    sourceKey: "card-amex", name: "Amex", institution: "amex", kind: "credit",
  });
  const card = cardAccount.id;

  await scope.store.transactions.create({
    accountId: card, date: "2023-09-04", amount: -900, currency: "EUR",
    description: "Flights", externalId: "card-1",
  });
  await scope.store.transactions.create({
    accountId: card, date: "2023-09-08", amount: 600.00, currency: "EUR",
    description: "Refund", externalId: "card-2",
  });

  const sep = (await mergedPeriods(scope)).find((p) => p.id === "2023-09")!;
  assert.equal(sep.netIncome, 0, "a card refund was counted as income");
  const spend = sep.lines.reduce((a, l) => a + l.amount, 0);
  assert.equal(
    Math.round(spend), 300,
    `spend is ${spend} — the refund should reduce the 900 of spending, not sit elsewhere`,
  );
});

test("REBUILDING ONE USER'S DEPOT DOES NOT READ OR DELETE ANOTHER'S", async () => {
  /* A derived source rebuilds its positions from stored history rather than
     from the file it was handed, which put three new cross-table reads on the
     exact holdings path AGENTS.md records as having once crossed a user
     boundary — matched on an account-id prefix, which is not a user boundary.

     Both users import from the SAME source id with the SAME instrument, which
     is the shape that makes an unscoped rebuild silently plausible: the query
     returns rows, the arithmetic works, and the depot is simply somebody
     else's. A prefix match on `source_key` would pass every other assertion in
     this file and fail this one. */
  const SOURCE = "traderepublic";
  const ISIN = "IE0000000099";
  const accounts = [{
    externalId: "depot", name: "Shared-source depot",
    kind: "brokerage" as const, currency: "EUR", iban: null,
  }];
  const buy = (id: string, shares: number, price: number) => ({
    accounts,
    transactions: [{
      externalId: id, accountExternalId: "depot", date: "2024-05-01",
      amount: -(shares * price), currency: "EUR", description: `BUY ${ISIN}`,
      counterparty: ISIN, counterpartyIban: null,
      securityIsin: ISIN, quantity: shares, pricePerShare: price,
    }],
    holdings: [{
      accountExternalId: "depot", name: "Shared fund", isin: ISIN,
      value: shares * price, shares, costBasis: shares * price, assetClass: "equity-etf",
    }],
    warnings: [],
  });

  await ingest(alice, SOURCE, buy("iso-a1", 100, 10));
  await ingest(bob, SOURCE, buy("iso-b1", 3, 10));

  const sharesFor = async (scope: typeof alice) => (await scope.store.holdings.list())
    .filter((h) => h.isin === ISIN)
    .reduce((n, h) => n + (h.shares ?? 0), 0);

  assert.equal(await sharesFor(bob), 3, "Bob's depot was rebuilt from somebody else's history");
  assert.equal(await sharesFor(alice), 100, "Alice's depot was destroyed by Bob's import");

  // And Bob importing again must not disturb Alice, since the rebuild both
  // reads history and deletes the rows it replaces.
  await ingest(bob, SOURCE, buy("iso-b1", 3, 10));
  assert.equal(await sharesFor(alice), 100, "a second import for one user changed another's holdings");
  assert.equal(await sharesFor(bob), 3);
});

test("the Needs review queue and its settlement are one reader's (khipu-private#414)", async () => {
  /* Both users have an uncategorised "Salary" row, so the merchant key collides on
     purpose: a settle that reached across users would file Alice's by naming it. */
  const { getNeedsReview, settleReviewGroup } = await import("@/services/review");
  const { sessionContext } = await import("@/services/operation");
  const a = sessionContext(alice);
  const b = sessionContext(bob);
  const aliceQueue = await getNeedsReview(a, {});
  const bobQueue = await getNeedsReview(b, {});
  assert.ok(aliceQueue.groups.some((g) => g.merchantKey === "salary"));
  assert.equal(aliceQueue.rowCount, (await alice.store.reports.transactionViewCounts()).uncategorised);
  assert.equal(bobQueue.rowCount, (await bob.store.reports.transactionViewCounts()).uncategorised);

  const bobsCategory = (await bob.store.reports.categoriesWithSlug("groceries"))[0]!;
  const before = (await alice.store.reports.reviewGroupTransactionIds("salary", "EUR")).length;
  await settleReviewGroup(b, {
    merchantKey: "salary", currency: "EUR", categoryId: bobsCategory.id, future: false,
  });
  assert.equal(
    (await alice.store.reports.reviewGroupTransactionIds("salary", "EUR")).length, before,
    "settling Bob's group filed Alice's rows",
  );
  // And Alice cannot file under Bob's category.
  await assert.rejects(settleReviewGroup(a, {
    merchantKey: "salary", currency: "EUR", categoryId: bobsCategory.id, future: false,
  }));
});

test("one user's model Rules never appear in another's Needs review, and cannot be confirmed by them (khipu-private#418)", async () => {
  const { getNeedsReview } = await import("@/services/review");
  const { confirmRule, createRule, deleteRule } = await import("@/services/rules");
  const { sessionContext } = await import("@/services/operation");
  const a = sessionContext(alice);
  const b = sessionContext(bob);
  const alicesCategory = (await alice.store.reports.categoriesWithSlug("groceries"))[0]!;
  const saved = await createRule(a, {
    pattern: "isolation-model-rule", categoryId: alicesCategory.id, priority: 60, marksInternal: false,
    author: "model", confirmed: false,
  });
  const bobs = await getNeedsReview(b, {});
  assert.ok(!bobs.modelRules.some((m) => m.ruleId === saved.rule.id), "Alice's model Rule is in Bob's Review");
  assert.ok((await getNeedsReview(a, {})).modelRules.some((m) => m.ruleId === saved.rule.id));
  assert.equal(
    (await getNeedsReview(b, { countOnly: true })).reviewCount,
    (await bob.store.reports.transactionViewCounts()).uncategorised
      + (await bob.store.rules.list()).filter((r) => r.author === "model" && !r.confirmed).length,
  );
  // Bob can neither confirm nor delete it.
  await assert.rejects(confirmRule(b, { id: saved.rule.id }), /No such rule/);
  await assert.rejects(deleteRule(b, { id: saved.rule.id }), /No such rule/);
  assert.equal((await alice.store.rules.find(saved.rule.id))!.confirmed, false);
});

test("one reader's Work expenses are invisible to another, and a Transaction that is not yours cannot carry one (#58)", async () => {
  const { markWorkExpense, undoWorkExpense, listWorkExpenses } = await import("@/services/work-expenses");
  const { listTransactions } = await import("@/services/transactions");
  const { sessionContext } = await import("@/services/operation");
  const a = sessionContext(alice);
  const b = sessionContext(bob);
  const alicesPurchase = (await listTransactions(a, { filter: { direction: "out" }, limit: 1 })).rows[0]!;
  /* A purchase can only be marked in a year that has a pack, so Alice's year is recorded as a German one. */
  const { setTaxResidence } = await import("@/services/tax");
  await setTaxResidence(a, { year: Number(alicesPurchase.date.slice(0, 4)), country: "DE", changedResidence: false });
  await markWorkExpense(a, { transactionId: alicesPurchase.id, itemKind: "computer-hardware", workShare: 0.5 });

  /* Bob cannot list it, see its marker, undo it, or mark Alice's payment himself. */
  assert.equal((await listWorkExpenses(b, { year: 2024 })).total, 0, "Alice's Work expense is in Bob's year");
  assert.ok((await listTransactions(b, { filter: {} })).rows.every((r) => r.workExpenseYear === null));
  await assert.rejects(undoWorkExpense(b, { transactionId: alicesPurchase.id }), /not a Work expense/);
  await assert.rejects(
    markWorkExpense(b, { transactionId: alicesPurchase.id, itemKind: "furniture", workShare: 1 }), /No such transaction/,
  );
  /* THE STORE REFUSES TOO, not only the Service: `transaction_id` is a key into a table every reader shares. */
  await assert.rejects(
    bob.store.workExpenses.save({
      transactionId: alicesPurchase.id, year: 2024, state: "confirmed", itemKind: "x", formLine: null, workShare: 1,
      usefulLifeYears: null, author: "READER", basis: null, runId: null, setAt: "2024-04-01T00:00:00.000Z",
    }),
    /not yours/,
  );
  assert.equal((await listWorkExpenses(a, { year: 2024 })).total, 1, "Alice's own is untouched");
  await undoWorkExpense(a, { transactionId: alicesPurchase.id });
});

test("one reader's Aggregator application, Consents and consent states are invisible to another (#79)", async () => {
  /* ALICE has the whole arrangement; BOB has nothing. Every read is then run as Bob. The same shape
     as the Work expense case above, through `scope.store` because the Operations that use these
     arrive in #80 to #82. `aggregator-store.test.ts` covers the dialect; this is the gate. */
  const NOW = 1_800_000_000;
  const aliceState = `alice-state-${ALICE}-${Date.now()}`;
  await alice.store.aggregator.saveApplication({ appId: "alice-app", secret: "alice.sealed.key", keyAlgorithm: "RS256", keyType: "RSA-3072", keyCreatedAt: NOW });
  await alice.store.connections.save("iso-bank", { status: "configured" }, "aggregator");
  await alice.store.aggregator.replaceConsent("iso-bank", { sessionId: "alice-session", validUntil: NOW + 86400, accounts: ["ALICE-IBAN"] });
  await alice.store.aggregator.issueConsentState(aliceState, "iso-bank", NOW);

  assert.equal(await bob.store.aggregator.application(), undefined, "Alice's application is Bob's");
  assert.equal(await bob.store.aggregator.applicationSummary(), undefined);
  assert.deepEqual(await bob.store.aggregator.consents(), [], "Alice's Consent is in Bob's list");
  assert.equal(await bob.store.aggregator.consent("iso-bank"), undefined);
  assert.equal(await bob.store.connections.find("iso-bank", "aggregator"), undefined);
  assert.ok(!(await bob.store.connections.listAll()).some((c) => c.sourceId === "iso-bank"), "Alice's bank is in Bob's Connections");
  assert.equal(await bob.store.aggregator.consumeConsentState(aliceState, NOW), undefined, "Bob spent Alice's state");

  /* Nothing of Bob's reaches Alice either: removing his (absent) application and Consent is a no-op on hers. */
  await bob.store.aggregator.removeApplication();
  await bob.store.aggregator.removeConsent("iso-bank");
  assert.equal((await alice.store.aggregator.application())?.appId, "alice-app");
  assert.equal((await alice.store.aggregator.consent("iso-bank"))?.sessionId, "alice-session");
  assert.deepEqual(await alice.store.aggregator.consumeConsentState(aliceState, NOW), { sourceId: "iso-bank" });
});

test("one reader's Wrapped year is invisible to another, and the same year coexists for both (#152)", async () => {
  /* THE STORE, NOT THE SERVICE: `src/api/__tests__/wrapped.test.ts` proves the Service end to end,
     and this is the gate every table passes. Two readers wrap the same year with figures of
     wildly different size, so a leak shows as a wrong number rather than a missing row. */
  const row = (year: number, moneyIn: number) => ({
    year, cutoff: "12-22", generatedAt: 1_800_000_000, factsVersion: 1, designVersion: "2026",
    benchmarks: [], inputsHash: "h", facts: { moneyIn }, syncFailures: [],
  });
  assert.equal(await alice.store.wrapped.insert(row(2026, 500_000)), true);
  assert.equal(await bob.store.wrapped.insert(row(2026, 7)), true, "the same year is Bob's to wrap too");
  assert.deepEqual((await alice.store.wrapped.snapshot(2026))?.facts, { moneyIn: 500_000 });
  assert.deepEqual((await bob.store.wrapped.snapshot(2026))?.facts, { moneyIn: 7 });
  assert.deepEqual(await bob.store.wrapped.years(), [2026]);
  assert.equal(await alice.store.wrapped.insert(row(2026, 1)), false, "a wrapped year is never written again");
  assert.deepEqual((await alice.store.wrapped.snapshot(2026))?.facts, { moneyIn: 500_000 });
  assert.equal(await bob.store.wrapped.snapshot(2025), null);
});
