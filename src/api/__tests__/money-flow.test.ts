import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { MAX_RANGE_MONTHS } from "@/lib/month-range";
import { scopeFor } from "@/lib/scope";
import { netTransfers } from "@/lib/transfers";
import { getCashflowMonths } from "@/services/cashflow";
import { sessionContext } from "@/services/operation";
import { getMoneyFlow } from "@/services/overview";
import { createToken } from "@/services/tokens";
import { assertNoHoles } from "./figure-guard";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   WHAT THE MONEY FLOW SAYS WHEN IT CANNOT MEASURE, on small invented ledgers:

     - a sum over no month is withheld with the reason, never a zero;
     - a transfer with no exchange rate is counted beside the sum it is not in;
     - a range too long is refused, and one that starts before what is read says so;
     - the typical month is in whole units, all of it.

   Months are counted back from today, because what is closed is.
--------------------------------------------------------------------------- */

const monthsAgo = (n: number) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - n, 1)).toISOString().slice(0, 7);
};

type Row = { month: string; amount: number; counterparty: string; currency?: string };

async function reader(rows: Row[]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `mf-${scope.userId}@example.invalid`, name: "Ada Lovelace" });
  const account = await scope.store.accounts.create({
    sourceKey: `mf-${scope.userId}`, name: "Current", institution: "ing", kind: "checking", currency: "EUR",
  });
  for (const [i, r] of rows.entries()) {
    await scope.store.transactions.create({
      accountId: account.id, date: `${r.month}-10`, amount: r.amount, currency: r.currency ?? "EUR",
      description: r.counterparty, counterparty: r.counterparty, externalId: `mf-${i}`,
    });
  }
  await netTransfers(scope);
  const { secret } = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "app", permissions: ["khipu.read"] });
  const get = async <T>(path: string, status = 200): Promise<T> => {
    const r = await callApi("GET", path, { headers: { authorization: `Bearer ${secret}` } });
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body as T;
  };
  return { ctx: sessionContext(scope), get };
}

type Fig = { status: string; reason?: string; value?: { amount: number } };
type Own<T> = { in: T; out: T; unconverted: number; unconverted_reason?: string };
type Flow = {
  window: { status: string; reason?: string; months: string[]; out_of_reach_months: string[] };
  typical_month: Record<string, Fig>;
  totals: Record<"income" | "fixed" | "variable" | "invest" | "net_sales", Fig>
    & { own_transfers: Own<Fig>; months_counted: number; months_left_out: number };
};
const SUMS = ["income", "fixed", "variable", "invest"] as const;
const PAY = { counterparty: "Example Employer", amount: 1_000 };
const OWN = "Ada Lovelace";

test("A WINDOW OF NO MONTH HAS NO TOTALS: each is withheld with the window's own reason", async () => {
  const { get } = await reader([{ month: monthsAgo(1), ...PAY }]);
  const f = await get<Flow>("/api/money-flow?from=1990-01&to=1990-03");
  assertNoHoles(f.totals);
  assert.equal(f.window.status, "WITHHELD");
  for (const v of [...SUMS.map((k) => f.totals[k]), f.totals.net_sales, f.totals.own_transfers.in, f.totals.own_transfers.out]) {
    assert.deepEqual(v, { status: "WITHHELD", reason: f.window.reason });
  }
  assert.equal(f.totals.months_counted, 0);
});

test("A WINDOW WHOSE EVERY MONTH IS LEFT OUT withholds what was not summed and keeps what was", async () => {
  const { get } = await reader([
    { month: monthsAgo(1), ...PAY }, { month: monthsAgo(1), amount: -900, counterparty: OWN },
  ]);
  const f = await get<Flow>("/api/money-flow?period=LAST_MONTH");
  assertNoHoles(f.totals);
  assert.equal(f.window.status, "KNOWN");
  assert.deepEqual([f.totals.months_counted, f.totals.months_left_out], [0, 1]);
  for (const k of SUMS) {
    assert.deepEqual(f.totals[k], { status: "WITHHELD", reason: f.typical_month.income!.reason }, k);
  }
  assert.equal(f.totals.own_transfers.out.value!.amount, 900, "the transfers are what was measured");
});

test("A MEASURED ZERO STAYS A ZERO", async () => {
  const { get } = await reader([{ month: monthsAgo(1), ...PAY }]);
  const f = await get<Flow>("/api/money-flow?period=LAST_MONTH");
  assert.equal(f.totals.income.value!.amount, 1_000);
  assert.equal(f.totals.invest.value!.amount, 0);
  assert.deepEqual([f.totals.own_transfers.out.value!.amount, f.totals.own_transfers.unconverted], [0, 0]);
  assert.ok(!("unconverted_reason" in f.totals.own_transfers));
});

test("A TRANSFER WITH NO EXCHANGE RATE IS COUNTED BESIDE THE SUM IT IS NOT IN, in a window and in a month", async () => {
  const { get } = await reader([
    { month: monthsAgo(1), ...PAY },
    { month: monthsAgo(1), amount: -100, counterparty: OWN },
    { month: monthsAgo(1), amount: -10, counterparty: OWN, currency: "XXX" },
  ]);
  const f = await get<Flow>("/api/money-flow?period=LAST_MONTH");
  const month = await get<{ own_transfers: Own<{ amount: number }> }>(`/api/cashflow-months/${monthsAgo(1)}`);
  assertNoHoles(f.totals);
  assert.equal(f.totals.own_transfers.out.value!.amount, 100);
  assert.equal(month.own_transfers.out.amount, 100);
  for (const own of [f.totals.own_transfers, month.own_transfers]) {
    assert.equal(own.unconverted, 1);
    assert.match(own.unconverted_reason!, /1 transfer has no exchange rate/);
  }
});

test("A RANGE LONGER THAN THE CAP IS REFUSED BY THE OPERATION, whoever calls it", async () => {
  const { ctx, get } = await reader([{ month: monthsAgo(1), ...PAY }]);
  const [from, to] = [monthsAgo(MAX_RANGE_MONTHS), monthsAgo(0)];
  for (const path of ["money-flow", "cashflow-months"]) {
    const p = await get<{ type: string; detail: string }>(`/api/${path}?from=${from}&to=${to}`, 400);
    assert.match(p.type, /invalid-request$/);
    assert.match(p.detail, /at most 36 months/);
    await get(`/api/${path}?from=${monthsAgo(MAX_RANGE_MONTHS - 1)}&to=${to}`);
  }
  await assert.rejects(getMoneyFlow(ctx, { from, to }), /at most 36 months/);
  await assert.rejects(getCashflowMonths(ctx, { from, to }), /at most 36 months/);
  /* The Overview's own link is the exception it always was: a page, never an error. */
  const page = await getMoneyFlow(ctx, { query: { from, to } });
  assert.deepEqual("ids" in page.resolved && page.resolved.ids, [monthsAgo(1)]);
});

test("A RANGE BEFORE WHAT IS READ IS OUT OF REACH, never 'nothing is recorded'", async () => {
  const every = Array.from({ length: 40 }, (_, i) => ({ month: monthsAgo(i + 1), ...PAY }));
  const { get } = await reader(every);
  const gone = await get<Flow>(`/api/money-flow?from=${monthsAgo(40)}&to=${monthsAgo(38)}`);
  assert.equal(gone.window.status, "WITHHELD");
  assert.match(gone.window.reason!, /out of reach/);
  assert.doesNotMatch(gone.window.reason!, /recorded for/);
  assert.deepEqual(gone.window.out_of_reach_months, [monthsAgo(40), monthsAgo(39), monthsAgo(38)]);
  /* Some of it is read: those months are the window, and the rest are named. */
  const part = await get<Flow>(`/api/money-flow?from=${monthsAgo(38)}&to=${monthsAgo(35)}`);
  assert.equal(part.window.status, "KNOWN");
  assert.deepEqual(part.window.months, [monthsAgo(35), monthsAgo(36)]);
  assert.deepEqual(part.window.out_of_reach_months, [monthsAgo(38), monthsAgo(37)]);
  /* With nothing cut off, a month before the first really has nothing recorded. */
  const short = await reader(every.slice(0, 2));
  const before = await short.get<Flow>(`/api/money-flow?from=${monthsAgo(6)}&to=${monthsAgo(5)}`);
  assert.match(before.window.reason!, /nothing is recorded/);
  assert.deepEqual(before.window.out_of_reach_months, []);
});

test("THE TYPICAL MONTH IS IN WHOLE UNITS, the gaps to each line included", async () => {
  const { get } = await reader([
    { month: monthsAgo(1), ...PAY, amount: 1_000.4 }, { month: monthsAgo(1), amount: -700.7, counterparty: "Shop" },
  ]);
  const { typical_month: t } = await get<Flow>("/api/money-flow?period=LAST_MONTH");
  assert.ok(t.day_to_day_over_limit!.value!.amount > 0 && t.invested_short_of_target!.value!.amount > 0, "precondition: past both lines");
  for (const [k, v] of Object.entries(t)) {
    const n = typeof v.value === "object" ? v.value.amount : v.value;
    assert.ok(Number.isInteger(n), `${k} is ${n}`);
  }
});
