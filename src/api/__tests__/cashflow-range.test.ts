import assert from "node:assert/strict";
import { before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { asPrinted, moneyFlow } from "@/lib/pillars";
import { getCashflow } from "@/services/cashflow";
import { getMoneyFlow, getOverview } from "@/services/overview";
import { sessionContext, systemContext, type Ctx, type Permission } from "@/services/operation";
import { createToken } from "@/services/tokens";
import { loadDemo } from "../../../scripts/demo/load";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   CASHFLOW OVER A RANGE, AND THE MONEY FLOW (#197), against the demo household. A
   range's months are compared with `GET /cashflow-months/{month}`, and the money
   flow with the Operations the Overview and Cashflow's Trend tab draw from, so
   the two surfaces cannot put two figures on one month.
--------------------------------------------------------------------------- */

const TODAY = new Date().toISOString().slice(0, 10);
let ctx: Ctx;
let headers: { authorization: string };
let ids: string[] = [];

async function tokenFor(scope: ReturnType<typeof scopeFor>, permissions: Permission[]) {
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "app", permissions });
  return { authorization: `Bearer ${t.secret}` };
}

before(async () => {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `range-${scope.userId}@example.invalid` });
  ctx = systemContext(scope);
  await loadDemo(ctx, { today: TODAY });
  headers = await tokenFor(scope, ["khipu.read"]);
  const list = await callApi("GET", "/api/cashflow-months", { headers });
  ids = (list.body as { items: Array<{ id: string }> }).items.map((m) => m.id);
});

type Item = { id: string; coverage: string; coverage_note: string | null; figures?: Record<string, unknown> & { id: string } };
const items = (body: unknown) => (body as { items: Item[] }).items;

test("WITHOUT A RANGE the list is what it was: every month, no figures", async () => {
  const r = await callApi("GET", "/api/cashflow-months", { headers });
  assert.equal(r.status, 200);
  assert.ok(ids.length >= 18);
  for (const m of items(r.body)) {
    assert.deepEqual(Object.keys(m).sort(), ["coverage", "coverage_note", "derived", "id", "label"]);
  }
});

test("A RANGE CARRIES EACH MONTH'S FIGURES, the same as reading that month alone", async () => {
  const [from, to] = [ids[11]!, ids[0]!];
  const r = await callApi("GET", `/api/cashflow-months?from=${from}&to=${to}`, { headers });
  assert.equal(r.status, 200);
  const got = items(r.body);
  assert.deepEqual(got.map((m) => m.id), ids.slice(0, 12), "newest first, both ends included");
  for (const m of got) {
    const one = await callApi("GET", `/api/cashflow-months/${m.id}`, { headers });
    /* `daily_spent` is on the single month only (#223). */
    const { daily_spent: _days, ...alone } = one.body as Record<string, unknown>;
    assert.deepEqual(m.figures, alone, m.id);
    assert.equal(m.coverage, (one.body as Item).coverage);
    assert.equal(m.coverage_note, (one.body as Item).coverage_note);
  }
  assert.ok((got[0]!.figures!.budget_variance as unknown[]).length, "precondition: the demo has budgets");
});

test("a range with no month in it is an empty list", async () => {
  const r = await callApi("GET", "/api/cashflow-months?from=1990-01&to=1990-12", { headers });
  assert.equal(r.status, 200);
  assert.deepEqual(items(r.body), []);
});

test("a range that is half given, backwards, not a month, or over 36 months is refused", async () => {
  for (const q of ["from=2026-01", "to=2026-01", "from=2026-02&to=2026-01", "from=2026-13&to=2027-01", "from=2023-01&to=2026-01"]) {
    const r = await callApi("GET", `/api/cashflow-months?${q}`, { headers });
    assert.equal(r.status, 400, q);
  }
  assert.equal((await callApi("GET", "/api/cashflow-months?from=2023-02&to=2026-01", { headers })).status, 200);
});

type Fig = { status: string; reason?: string; value?: { amount: number } | number };
type Flow = {
  window: { status: string; reason?: string; months: string[]; span: string | null; open_months: string[] };
  typical_month: Record<"income" | "spent" | "invested" | "left_over" | "spent_share" | "invested_share" | "left_over_share", Fig>;
  target_invested_share: number;
  totals: { income: Fig };
  monthly: Array<{ month: string; income: { amount: number } }>;
  day_to_day: Array<{ category: string; amount: { amount: number } }>;
  income_streams: { status: string; rows: Array<{ label: string; amount: { amount: number } }> };
};
const amount = (f: Fig) => (typeof f.value === "object" ? f.value.amount : f.value);

test("THE MONEY FLOW IS THE OVERVIEW'S TILES AND CASHFLOW'S TREND, over the same closed months", async () => {
  const r = await callApi("GET", "/api/money-flow", { headers });
  assert.equal(r.status, 200);
  const wire = r.body as Flow;
  const [page, overview, trend] = await Promise.all([
    getMoneyFlow(ctx, { query: {} }), getOverview(ctx, undefined), getCashflow(ctx, { reading: "trend" }),
  ]);
  const flow = moneyFlow(trend.trend!.year, trend.trend!.investTarget);
  assert.equal(flow.kind, "known");
  const shown = asPrinted(flow as Extract<typeof flow, { kind: "known" }>);
  assert.equal(wire.window.status, "KNOWN");
  assert.equal(wire.window.months.length, 12);
  assert.equal(amount(wire.typical_month.income), shown.income);
  assert.equal(amount(wire.typical_month.spent), shown.spent);
  assert.equal(amount(wire.typical_month.invested), shown.invested);
  assert.equal(amount(wire.typical_month.left_over), shown.left);
  assert.equal(amount(wire.typical_month.left_over_share), shown.leftShare);
  assert.equal(wire.target_invested_share, overview.savingsTarget);
  assert.equal(amount(wire.totals.income), page.view.year.income);
  assert.deepEqual(wire.monthly.map((m) => [m.month, m.income.amount]), trend.trend!.flow.map((m) => [m.month, m.income]));
  assert.deepEqual(wire.day_to_day.map((d) => [d.category, d.amount.amount]), page.view.dayToDay.map((d) => [d.label, d.amount]));
  assert.equal(wire.income_streams.status, "KNOWN");
  assert.ok(wire.income_streams.rows.length);
});

test("a window is picked by preset or by a range of months, and one with no closed month says why", async () => {
  const three = (await callApi("GET", "/api/money-flow?period=LAST_3_MONTHS", { headers })).body as Flow;
  assert.equal(three.window.months.length, 3);
  const [from, to] = [three.window.months[2]!, three.window.months[0]!];
  const range = (await callApi("GET", `/api/money-flow?from=${from}&to=${to}`, { headers })).body as Flow;
  assert.deepEqual(range.window.months, three.window.months);

  const none = (await callApi("GET", "/api/money-flow?from=1990-01&to=1990-03", { headers })).body as Flow;
  assert.equal(none.window.status, "WITHHELD");
  assert.ok(none.window.reason);
  assert.deepEqual(none.typical_month.left_over, { status: "WITHHELD", reason: none.window.reason });
  assert.equal(none.income_streams.status, "WITHHELD");
});

test("an unknown period, half a range, a backwards one or both at once is refused", async () => {
  for (const q of ["period=FORTNIGHT", "from=2026-01", "from=2026-02&to=2026-01", "period=THIS_YEAR&from=2026-01&to=2026-02"]) {
    assert.equal((await callApi("GET", `/api/money-flow?${q}`, { headers })).status, 400, q);
  }
});

test("the money flow needs khipu.read, not only the transactions", async () => {
  const narrow = await tokenFor(ctx.scope, ["khipu.transactions.read"]);
  assert.equal((await callApi("GET", "/api/money-flow", { headers: narrow })).status, 403);
});

type Spending = Record<"fixed" | "invest" | "variable" | "total" | "spent", Fig>;

test("A MONTH'S SPENT IS FIXED PLUS DAY-TO-DAY, the Overview's Spent for that month, alone or in a range", async () => {
  const r = await callApi("GET", `/api/cashflow-months?from=${ids[11]!}&to=${ids[0]!}`, { headers });
  const months = items(r.body).map((m) => m.figures!);
  let invested = 0, compared = 0;
  for (const m of months) {
    const s = m.spending as Spending;
    assert.equal(s.spent.status, "KNOWN", m.id);
    assert.ok(Math.abs(amount(s.spent) as number - ((amount(s.fixed) as number) + (amount(s.variable) as number))) < 0.005, m.id);
    if ((amount(s.invest) as number) > 0) invested++;
    const flow = (await callApi("GET", `/api/money-flow?from=${m.id}&to=${m.id}`, { headers })).body as Flow;
    /* A running month is in no window, and one left out of it has no typical month. */
    const theirs = flow.typical_month.spent;
    if (theirs.status !== "KNOWN") continue;
    compared++;
    /* The flow is in whole units; the month is to the cent. */
    assert.equal(Math.round(amount(s.spent) as number), amount(theirs), m.id);
  }
  assert.ok(invested > 0, "precondition: some month invested, so spent and total differ");
  assert.ok(compared >= 10, `precondition: closed months were compared (${compared})`);
});
