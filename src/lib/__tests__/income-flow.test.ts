import assert from "node:assert/strict";
import { test } from "node:test";
import { chartModel, incomeFlows, type IncomeWindow } from "@/lib/income-flow";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   INCOME BY STREAM AND THE CASH-FLOW CHAIN (khipu-private#420), over closed months.

   Amounts here are fixtures for ARITHMETIC; the assertions are the two
   reconciliations the page promises (streams and shares add up to income; the
   chain terms plus the uncategorised remainder add up to income) and that the
   remainders are named rather than folded.
--------------------------------------------------------------------------- */

const line = (category: string, bucket: "fixed" | "variable" | "invest", amount: number, categoryId?: string) =>
  ({ category, bucket, amount, categoryId });

const month = (id: string, o: Partial<Period> & Pick<Period, "netIncome">): Period => ({
  id, label: id, coverage: "full", derived: false,
  lines: [line("Rent", "fixed", 100, "c-rent")],
  ...o,
});

const SAL = { categoryId: "s-sal", category: "Salary", bucket: "income" } as const;
const DIV = { categoryId: "s-div", category: "Dividends", bucket: "income" } as const;
const NONE = { categoryId: null, category: null, bucket: null } as const;
const REFUND = { categoryId: "c-groc", category: "Groceries", bucket: "variable" } as const;

const periods: Period[] = [
  month("2026-01", {
    netIncome: 1000, streams: [{ ...SAL, amount: 900 }, { ...DIV, amount: 100 }],
    lines: [line("Rent", "fixed", 300, "c-rent"), line("Food", "variable", 200, "c-food"), line("ETF", "invest", 150, "c-etf")],
  }),
  month("2026-02", {
    netIncome: 1200,
    streams: [{ ...SAL, amount: 900 }, { ...NONE, amount: 250 }, { ...REFUND, amount: 50 }],
    lines: [line("Rent", "fixed", 300, "c-rent"), line("Food", "variable", 220, "c-food"),
      line("Uncategorised", "variable", 80)],
  }),
  // A reconstructed month: a total with no Category behind it.
  month("2026-03", { netIncome: 700, lines: [line("Rent", "fixed", 300, "c-rent")] }),
  month("2026-04", { netIncome: 500, streams: [{ ...SAL, amount: 500 }] }),
];
const closed = ["2026-04", "2026-03", "2026-02", "2026-01"];
const TODAY = "2026-05-12";

const flows = incomeFlows(periods, closed, TODAY);
const window = (k: "ytd" | "last" | "avg"): IncomeWindow => {
  const w = flows.windows[k];
  assert.ok("income" in w, `${k} was withheld: ${JSON.stringify(w)}`);
  return w;
};
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 0.005, `${msg ?? ""} ${a} vs ${b}`);

for (const k of ["ytd", "last", "avg"] as const) {
  test(`${k}: streams and shares add up to the income, with nothing folded`, () => {
    const w = window(k);
    near(w.rows.reduce((n, r) => n + r.amount, 0), w.income, "rows");
    near(w.rows.reduce((n, r) => n + r.share, 0), 1, "shares");
    for (const r of w.rows) assert.ok(Number.isFinite(r.share) && Number.isFinite(r.amount));
  });

  test(`${k}: the chain and the uncategorised remainder reconcile to income`, () => {
    const c = window(k).chain;
    near(c.committed + c.discretionary + c.invested + c.uncategorised + c.leftOver, c.income);
  });
}

test("year to date is the closed months of the calendar year, summed", () => {
  const w = window("ytd");
  assert.deepEqual(w.months, ["2026-01", "2026-02", "2026-03", "2026-04"]);
  near(w.income, 3400);
  assert.equal(w.from, "2026-01-01");
  assert.equal(w.to, "2026-04-30");
});

test("last month is the newest closed month alone", () => {
  const w = window("last");
  assert.deepEqual(w.months, ["2026-04"]);
  near(w.income, 500);
  assert.equal(w.from, "2026-04-01");
  assert.equal(w.to, "2026-04-30");
});

test("the monthly average divides every term by the months it spans", () => {
  const ytd = window("ytd"), avg = window("avg");
  near(avg.income, ytd.income / 4);
  near(avg.chain.committed, ytd.chain.committed / 4);
});

test("the three remainders are named rows, never part of a stream", () => {
  const rows = window("ytd").rows;
  const kinds = new Map(rows.map((r) => [r.kind, r]));
  near(kinds.get("unsorted")!.amount, 250);
  near(kinds.get("spending-category")!.amount, 50);
  // March has a total and no Categories: its 700 cannot be attributed.
  near(kinds.get("unattributed")!.amount, 700);
  near(rows.find((r) => r.key === "s-sal")!.amount, 2300);
  assert.equal(rows.filter((r) => r.kind === "stream").length, 2);
});

test("unsorted income is stated in the window's own figure", () => {
  const w = window("ytd");
  near(w.unsorted, 250);
  assert.equal(window("last").unsorted, 0);
});

test("uncategorised spending is its own chain term, split out of discretionary", () => {
  const c = window("ytd").chain;
  near(c.uncategorised, 80);
  near(c.discretionary, 420);
  near(c.committed, 1000);
  near(c.invested, 150);
});

test("the chart's months: each bar's parts add up to that month's income", () => {
  for (const b of window("ytd").bars) {
    const m = periods.find((p) => p.id === b.month)!;
    near(Object.values(b.parts).reduce((n, v) => n + v, 0), m.netIncome, b.month);
  }
});

test("the chart series cover every part of every bar, and the extras are named groups", () => {
  const w = window("ytd");
  const model = chartModel(w, flows.order, 1); // one slot only: Salary alone, the rest grouped
  assert.deepEqual(model.series.map((s) => s.key), ["s-sal", "other", "notstream"]);
  for (const bar of model.rows) {
    const m = periods.find((p) => p.id === bar.month)!;
    near(model.series.reduce((n, s) => n + ((bar[s.key] as number | undefined) ?? 0), 0), m.netIncome, String(bar.month));
  }
  assert.equal(chartModel(w, flows.order, 8).series.some((s) => s.key === "other"), false);
});

test("a stream keeps its colour slot whichever window is chosen", () => {
  assert.equal(flows.order[0], "s-sal");
  assert.ok(flows.order.indexOf("s-sal") < flows.order.indexOf("s-div"));
});

test("with no closed month the windows are withheld with a reason, not zeroes", () => {
  const none = incomeFlows(periods, [], TODAY);
  for (const k of ["ytd", "last", "avg"] as const) {
    const w = none.windows[k];
    assert.ok("withheld" in w && w.withheld.length > 0);
  }
});

test("year to date before the year's first month closes says why", () => {
  const w = incomeFlows(periods, closed, "2027-01-20").windows.ytd;
  assert.ok("withheld" in w, "a new year has no closed month yet");
});

test("STREAMS THAT EXCEED THE INCOME NEVER DRAW A NEGATIVE SHARE: THE EXCESS IS NAMED, NOT SHOWN AS A ROW", () => {
  const over = incomeFlows([month("2026-06", {
    netIncome: 1000, streams: [{ ...SAL, amount: 900 }, { ...REFUND, amount: 300 }],
  })], ["2026-06"], "2026-07-01");
  const w = over.windows.last;
  assert.ok("income" in w);
  assert.ok(w.rows.every((r) => r.share >= 0 && r.amount >= 0), "no negative row");
  assert.ok(!w.rows.some((r) => r.kind === "unattributed"));
  near(w.overItemised, 200, "the excess is carried");
  assert.equal(window("last").overItemised, 0, "a month that adds up has no excess");
});
