import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { useAggregator as installAggregator } from "@/lib/aggregators/registry";
import { fakeAggregator, type FakeAggregator, type FakeRow } from "@/lib/aggregators/__tests__/fake-aggregator";
import { bunqAdapter } from "@/lib/sources/adapters/bunq";
import { saveCredentials, setStatus } from "@/lib/sources/credentials";
import { sessionContext } from "@/services/operation";
import { completeBankConsent, listBankConnections, startBankConsent } from "@/services/bank-connections";
import { requestSync } from "@/services/sources";
import type { FetchResult } from "@/lib/sources/types";
import type { RouteComparison } from "@/domain/aggregator";

/* ---------------------------------------------------------------------------
   THE bunq COMPARISON, DRIVEN AT SEAM 1 (spec #73 § Testing Decisions, #85): a
   stored API-Route history and a fake bank connection whose feed matches, is off
   by one row on one day, or is off in balance. The bunq adapter's `fetch` is
   replaced by a closure this file controls (no network); the Aggregator is the
   in-process fake.

   WHAT IS ASSERTED, in the order the ticket asks: the verdict's records, THAT
   COMPARING NEVER IMPORTS ANYTHING (the rows and balances of the real tables are
   counted before and after), and the verdict computed in TypeScript and shown
   with its counts on the bank connection's row.
--------------------------------------------------------------------------- */

process.env.APP_BASE_URL = "https://khipu.example.invalid";

const SOURCE = "bunq";
const IBAN_A = "DE00000000000000000001";
const IBAN_B = "DE00000000000000000002";
const DAY = 86_400_000;
const day = (back: number) => new Date(Date.now() - back * DAY).toISOString().slice(0, 10);
const today = day(0);

type Row = { date: string; amount: number; id: string };
/** What the API Route's feed holds, per IBAN: the same movements the fake bank connection is scripted with. */
let apiFeed: Array<{ iban: string; name: string; balance: number; rows: Row[] }> = [];
const realFetch = bunqAdapter.fetch;
bunqAdapter.fetch = async (): Promise<FetchResult> => ({
  accounts: apiFeed.map((a, i) => ({
    externalId: `acc-${i}`, name: a.name, kind: "checking", currency: "EUR", balance: a.balance, iban: a.iban,
  })),
  transactions: apiFeed.flatMap((a, i) => a.rows.map((r) => ({
    externalId: r.id, accountExternalId: `acc-${i}`, date: r.date, amount: r.amount, currency: "EUR",
    description: "Payment", counterparty: "Shop",
  }))),
  holdings: [], warnings: [],
});
after(() => { bunqAdapter.fetch = realFetch; });

const rowsOf = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({
  date: day(i + 1), amount: -(10 + i), id: `api-${i}`,
}));
const fakeRows = (rows: Row[]): FakeRow[] =>
  rows.map((r) => ({ date: r.date, amount: r.amount, description: "Payment", counterparty: "Shop", ref: r.id }));

async function user(): Promise<Scope> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `cmp-${scope.userId}@example.invalid` });
  await scope.store.aggregator.saveApplication({ secret: "sealed", appId: "app-1", keyAlgorithm: "RS256", status: "connected" });
  /* The API Connection, with a stored key: bunq as the reader has it today. */
  await saveCredentials(scope, SOURCE, { apiKey: "secret-key-1234" });
  await setStatus(scope, SOURCE, "connected", "ok", true);
  return scope;
}

async function settle(scope: Scope, id: string) {
  for (let i = 0; i < 400; i++) {
    const j = await scope.store.jobs.find(Number(id));
    if (j && j.status !== "running") return j;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the job never finished");
}

const ctxOf = (scope: Scope) => sessionContext(scope);
const sync = async (scope: Scope) => {
  const job = await requestSync(ctxOf(scope), { sourceId: SOURCE, range: "recent" });
  return settle(scope, job.id);
};

/** The bank connection, as bunq's Source has it: the vendor lists the bank as "bunq". */
function bunqFake(accounts: Array<{ iban: string; name?: string; balance: number | null; rows: Row[] }>): FakeAggregator {
  return fakeAggregator({
    banks: [{
      name: "bunq", country: "NL",
      accounts: accounts.map((a) => ({
        iban: a.iban, name: a.name ?? "Current", balance: a.balance, rows: fakeRows(a.rows),
      })),
    }],
  });
}

async function withFake<T>(fake: FakeAggregator, fn: () => Promise<T>): Promise<T> {
  const restore = installAggregator(() => fake);
  try { return await fn(); } finally { restore(); }
}

/** Consent for bunq, as the Settings flow does it; its first pull is held back so the test chooses when to sync. */
async function connectBunq(scope: Scope, fake: FakeAggregator) {
  const ctx = ctxOf(scope);
  const started = await startBankConsent(ctx, { bank: { name: "bunq", country: "NL" } });
  const state = new URL(started.url ?? "about:blank").searchParams.get("state")!;
  const out = await completeBankConsent(ctx, { state, code: fake.codeFor(state) });
  if (out.job) await settle(scope, out.job.id);
}

async function counts(scope: Scope) {
  const accounts = (await scope.store.accounts.list()).filter((a) => a.institution === SOURCE);
  const rows = (await Promise.all(accounts.map((a) => scope.store.transactions.list({ accountId: a.id })))).flat();
  const balances = (await scope.store.reports.balancesOn(accounts.map((a) => a.id), today)).length;
  return { accounts: accounts.length, rows: rows.length, balances };
}

const linesOf = (scope: Scope) => scope.store.aggregator.comparisons(SOURCE);
const bad = (lines: RouteComparison[]) => lines.filter((l) =>
  l.apiRows !== l.aggregatorRows || l.apiSum !== l.aggregatorSum
  || (l.apiBalance !== null && l.apiBalance !== l.aggregatorBalance));

async function rowOnScreen(scope: Scope) {
  const r = (await listBankConnections(ctxOf(scope), undefined)).connections.find((c) => c.sourceId === SOURCE);
  assert.ok(r, "bunq has a bank connection row");
  return r;
}

test("A FEED THAT MATCHES IS RECORDED PER ACCOUNT AND DAY, AND NOTHING IS IMPORTED BY IT", async () => {
  const scope = await user();
  const rows = rowsOf(4);
  apiFeed = [{ iban: IBAN_A, name: "Current", balance: 250, rows }];
  await sync(scope); // the API Route alone: the history that exists before the trial
  const before = await counts(scope);
  assert.equal(before.rows, 4);

  const fake = bunqFake([{ iban: IBAN_A, balance: 250, rows }]);
  await withFake(fake, async () => {
    await connectBunq(scope, fake); // its first pull compares
    const after = await counts(scope);
    assert.deepEqual(after, before, "rows, accounts and balances are exactly what the API Route stored");

    const lines = await linesOf(scope);
    assert.equal(lines.length, 5, "four days with rows and the balance's day");
    assert.deepEqual(lines.map((l) => l.comparedOn), Array(5).fill(today));
    assert.deepEqual(bad(lines), []);
    const first = lines.find((l) => l.day === day(1))!;
    assert.deepEqual([first.apiRows, first.apiSum, first.aggregatorRows, first.aggregatorSum], [1, -10, 1, -10]);
    const balanceLine = lines.find((l) => l.day === today)!;
    assert.deepEqual([balanceLine.apiBalance, balanceLine.aggregatorBalance], [250, 250]);

    /* And the bank's own row says so, with the verdict's counts. */
    const row = await rowOnScreen(scope);
    assert.equal(row.comparison?.matching, 1);
    assert.equal(row.comparison?.passed, false);
    assert.equal(row.comparison?.differences, 0);
    assert.match(row.stateDetail ?? "", /Compared with the bank connection: 5 days across 1 account match\./);
  });
});

test("PRESSING SYNC AGAIN THE SAME DAY IS THE SAME COMPARISON, NOT A SECOND", async () => {
  const scope = await user();
  const rows = rowsOf(3);
  apiFeed = [{ iban: IBAN_A, name: "Current", balance: 250, rows }];
  const fake = bunqFake([{ iban: IBAN_A, balance: 250, rows }]);
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    const first = (await linesOf(scope)).length;
    const job = await sync(scope);
    assert.equal(job.status, "done", String(job.message));
    assert.match(String(job.message), /Compared with the bank connection/);
    assert.equal((await linesOf(scope)).length, first);
    assert.equal((await rowOnScreen(scope)).comparison?.comparisons, 1);
  });
});

test("ONE ROW MORE ON ONE DAY IS A DIFFERENCE, NAMED, AND STILL NOTHING IS IMPORTED", async () => {
  const scope = await user();
  const rows = rowsOf(4);
  apiFeed = [{ iban: IBAN_A, name: "Current", balance: 250, rows }];
  await sync(scope);
  const before = await counts(scope);

  const extra: Row = { date: day(2), amount: -3.5, id: "only-at-the-bank-connection" };
  const fake = bunqFake([{ iban: IBAN_A, balance: 250, rows: [...rows, extra] }]);
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    assert.deepEqual(await counts(scope), before, "the extra row was not filed");

    const lines = bad(await linesOf(scope));
    assert.equal(lines.length, 1);
    assert.equal(lines[0]?.day, day(2));
    assert.deepEqual([lines[0]?.apiRows, lines[0]?.aggregatorRows], [1, 2]);

    const row = await rowOnScreen(scope);
    assert.equal(row.comparison?.matching, 0, "a difference ends the clean streak");
    assert.equal(row.comparison?.differences, 1);
    assert.equal(row.comparison?.lastDifference?.sentence,
      `Current on ${day(2)}: 1 row through the API and 2 through the bank connection.`);
    assert.match(row.stateDetail ?? "", /1 of 5 days differ\. Current on /);
  });
});

test("A ROW ON A DAY THE API ROUTE HAS NO ROWS FOR IS A DIFFERENCE, NOT AN IMPORT", async () => {
  /* The one case where the importer WOULD file it: no Route owns that day, so a sync through the Aggregator
     would have kept the row. Comparing must leave it at the bank. */
  const scope = await user();
  const rows = rowsOf(3);
  apiFeed = [{ iban: IBAN_A, name: "Current", balance: 250, rows }];
  await sync(scope);
  const before = await counts(scope);
  const older: Row = { date: day(12), amount: -40, id: "older-at-the-bank-connection" };
  const fake = bunqFake([{ iban: IBAN_A, balance: 250, rows: [...rows, older] }]);
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    assert.deepEqual(await counts(scope), before, "nothing was filed");
    const lines = bad(await linesOf(scope));
    assert.deepEqual(lines.map((l) => [l.day, l.apiRows, l.aggregatorRows]), [[day(12), 0, 1]]);
  });
});

test("A BALANCE THAT DIFFERS IS A DIFFERENCE, AND THE SUMS CAN STILL MATCH", async () => {
  const scope = await user();
  const rows = rowsOf(3);
  apiFeed = [{ iban: IBAN_A, name: "Current", balance: 250, rows }];
  await sync(scope);
  const before = await counts(scope);

  const fake = bunqFake([{ iban: IBAN_A, balance: 251.25, rows }]);
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    assert.deepEqual(await counts(scope), before);
    const lines = bad(await linesOf(scope));
    assert.equal(lines.length, 1);
    assert.equal(lines[0]?.day, today);
    assert.deepEqual([lines[0]?.apiBalance, lines[0]?.aggregatorBalance], [250, 251.25]);
    assert.equal((await rowOnScreen(scope)).comparison?.lastDifference?.sentence,
      `Current on ${today}: the balance is 250.00 through the API and 251.25 through the bank connection.`);
  });
});

test("AN ACCOUNT THE BANK CONNECTION NO LONGER RETURNS IS A DIFFERENCE: THE SWITCH WOULD LOSE IT", async () => {
  const scope = await user();
  const rowsA = rowsOf(2);
  const rowsB: Row[] = [{ date: day(1), amount: -7, id: "b-1" }];
  apiFeed = [
    { iban: IBAN_A, name: "Current", balance: 250, rows: rowsA },
    { iban: IBAN_B, name: "Savings", balance: 900, rows: rowsB },
  ];
  await sync(scope);
  const fake = bunqFake([
    { iban: IBAN_A, balance: 250, rows: rowsA }, { iban: IBAN_B, name: "Savings", balance: 900, rows: rowsB },
  ]);
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    assert.deepEqual(bad(await linesOf(scope)), [], "both accounts match while both are returned");

    const consent = await scope.store.aggregator.consent(SOURCE);
    fake.dropAccount(consent!.sessionId, IBAN_B);
    await sync(scope);
    const row = await rowOnScreen(scope);
    assert.equal(row.comparison?.comparisons, 1, "the same day's earlier reading was replaced, not added to");
    assert.equal(row.comparison?.differences, 1, "and the replacement is the one that counts");
    const lines = bad(await linesOf(scope));
    assert.ok(lines.some((l) => l.day === day(1) && l.apiRows === 1 && l.aggregatorRows === 0), "its row has no counterpart");
    assert.ok(lines.some((l) => l.day === today && l.apiBalance === 900 && l.aggregatorBalance === null), "nor does its balance");
    assert.match(row.comparison?.lastDifference?.sentence ?? "", /^Savings on /);
  });
});

test("A REFUSED COMPARISON DOES NOT FAIL THE SYNC: THE API ROUTE STILL IMPORTED, AND NOTHING IS STORED", async () => {
  const scope = await user();
  const rows = rowsOf(3);
  apiFeed = [{ iban: IBAN_A, name: "Current", balance: 250, rows }];
  const fake = bunqFake([{ iban: IBAN_A, balance: 250, rows }]);
  await withFake(fake, async () => {
    fake.failNext("fetch", "rate-limited");
    await connectBunq(scope, fake);
    const { rows: imported } = await counts(scope);
    assert.equal(imported, 3, "the API Route imported before the comparison was tried");
    assert.deepEqual(await linesOf(scope), []);
    const row = await rowOnScreen(scope);
    assert.match(row.stateDetail ?? "", /refused another fetch/, "reported, never retried");
    assert.equal(row.comparison?.comparisons, 0);
  });
});

test("A BANK WITH NO API CONNECTION IS NOT BEING COMPARED, AND ITS ROW CARRIES NO VERDICT", async () => {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `cmp-${scope.userId}@example.invalid` });
  await scope.store.aggregator.saveApplication({ secret: "sealed", appId: "app-1", keyAlgorithm: "RS256", status: "connected" });
  const fake = fakeAggregator({ banks: [{ name: "Example Bank", country: "DE", accounts: [{ iban: IBAN_B, name: "Current", balance: 5, rows: [] }] }] });
  await withFake(fake, async () => {
    const ctx = ctxOf(scope);
    const started = await startBankConsent(ctx, { bank: { name: "Example Bank", country: "DE" } });
    const state = new URL(started.url ?? "about:blank").searchParams.get("state")!;
    await completeBankConsent(ctx, { state, code: fake.codeFor(state) });
    const rows = (await listBankConnections(ctx, undefined)).connections;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.comparison, null);
  });
});

test("THE VERDICT PASSES FROM THE STORED LINES: TEN DAYS, FOURTEEN, A MONTH-END, ALL MATCHING", async () => {
  const scope = await user();
  apiFeed = [{ iban: IBAN_A, name: "Current", balance: 250, rows: rowsOf(1) }];
  await sync(scope);
  const fake = bunqFake([{ iban: IBAN_A, balance: 250, rows: rowsOf(1) }]);
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    const account = (await scope.store.accounts.list()).find((a) => a.institution === SOURCE)!;
    /* Ten trial days around the last month-end before today, fourteen days from first to last. */
    const monthEnd = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 0);
    const days = [-9, -7, -5, -3, -1, 0, 1, 2, 3, 4].map((k) => new Date(monthEnd + k * DAY).toISOString().slice(0, 10));
    /* Earlier trial days, as past syncs would have stored them. */
    await scope.store.aggregator.recordComparisons(SOURCE, days.map((d) => ({
      accountId: account.id, day: d, comparedOn: d, apiRows: 1, apiSum: -5, aggregatorRows: 1, aggregatorSum: -5,
      apiBalance: null, aggregatorBalance: null,
    })), 1);
    const v = (await rowOnScreen(scope)).comparison!;
    /* Today's own comparison matched too: a comparison like the rest, and the same one if today is a seeded day. */
    assert.ok(v.comparisons === 10 || v.comparisons === 11, String(v.comparisons));
    assert.equal(v.matching, v.comparisons);
    assert.equal(v.spansMonthEnd, true);
    assert.equal(v.passed, true);
    assert.match(v.summary, /^Passed: 1[01] matching comparisons on distinct days over \d+ days, spanning a month-end\.$/);
  });
});
