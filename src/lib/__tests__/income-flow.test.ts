import assert from "node:assert/strict";
import { test } from "node:test";
import { chartModel, incomeFor, type IncomeView, type IncomeWindow } from "@/lib/income-flow";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   INCOME BY STREAM over the Overview's one timeframe (#105), over closed months.

   Amounts here are fixtures for ARITHMETIC; the assertions are the
   reconciliation the page promises (streams and shares add up to income), that
   the window is the one handed in and nothing else, and that the remainders are
   named rather than folded. The card has no window of its own, so there is no
   test of one.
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

const ALL = ["2026-01", "2026-02", "2026-03", "2026-04"];
const view = (ids: string[]): IncomeView => incomeFor(periods, closed, ids);
const window = (ids: string[]): IncomeWindow => {
  const w = view(ids).window;
  assert.ok("income" in w, `${ids} was withheld: ${JSON.stringify(w)}`);
  return w;
};
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 0.005, `${msg ?? ""} ${a} vs ${b}`);

test("streams and shares add up to the income, with nothing folded", () => {
  for (const ids of [ALL, ["2026-04"], ["2026-02", "2026-03"]]) {
    const w = window(ids);
    near(w.rows.reduce((n, r) => n + r.amount, 0), w.income, "rows");
    near(w.rows.reduce((n, r) => n + r.share, 0), 1, "shares");
    for (const r of w.rows) assert.ok(Number.isFinite(r.share) && Number.isFinite(r.amount));
  }
});

test("THE WINDOW IS THE IDS HANDED IN, a typical month of them", () => {
  const w = window(["2026-04", "2026-02", "2026-03"]);
  assert.deepEqual(w.months, ["2026-02", "2026-03", "2026-04"]);
  /* 1,200 + 700 + 500 = 2,400 over three months. */
  near(w.income, 800);
  assert.equal(w.from, "2026-02-01");
  assert.equal(w.to, "2026-04-30");
});

test("a single month is its own typical month", () => {
  const w = window(["2026-04"]);
  near(w.income, 500);
  assert.equal(w.from, "2026-04-01");
  assert.equal(w.to, "2026-04-30");
});

test("the three remainders are named rows, never part of a stream", () => {
  const rows = window(ALL).rows;
  const kinds = new Map(rows.map((r) => [r.kind, r]));
  /* Each is a typical month of four: the totals 250, 50 and 700, over four. */
  near(kinds.get("unsorted")!.amount, 250 / 4);
  near(kinds.get("spending-category")!.amount, 50 / 4);
  // March has a total and no Categories: its 700 cannot be attributed.
  near(kinds.get("unattributed")!.amount, 700 / 4);
  near(rows.find((r) => r.key === "s-sal")!.amount, 2300 / 4);
  assert.equal(rows.filter((r) => r.kind === "stream").length, 2);
});

test("unsorted income is stated in the window's own figure", () => {
  near(window(ALL).unsorted, 250 / 4);
  assert.equal(window(["2026-04"]).unsorted, 0);
});

test("the chart's months: each bar's parts add up to that month's income, and they are the window's", () => {
  const w = window(["2026-01", "2026-02"]);
  assert.deepEqual(w.bars.map((b) => b.month), ["2026-01", "2026-02"]);
  for (const b of w.bars) {
    const m = periods.find((p) => p.id === b.month)!;
    near(Object.values(b.parts).reduce((n, v) => n + v, 0), m.netIncome, b.month);
  }
});

test("the chart series cover every part of every bar, and the extras are named groups", () => {
  const { order, window: w } = view(ALL);
  assert.ok("income" in w);
  const model = chartModel(w, order, 1); // one slot only: Salary alone, the rest grouped
  assert.deepEqual(model.series.map((s) => s.key), ["s-sal", "other", "notstream"]);
  for (const bar of model.rows) {
    const m = periods.find((p) => p.id === bar.month)!;
    near(model.series.reduce((n, s) => n + ((bar[s.key] as number | undefined) ?? 0), 0), m.netIncome, String(bar.month));
  }
  assert.equal(chartModel(w, order, 8).series.some((s) => s.key === "other"), false);
});

test("a stream keeps its colour slot whichever window is chosen", () => {
  /* The order is over every closed month on record, so a window of April alone,
     where Dividends does not appear, ranks Salary first all the same. */
  const a = view(["2026-04"]).order, b = view(ALL).order;
  assert.deepEqual(a, b);
  assert.equal(a[0], "s-sal");
  assert.ok(a.indexOf("s-sal") < a.indexOf("s-div"));
});

test("with no closed month in the window it is withheld with a reason, not zeroes", () => {
  const w = incomeFor(periods, [], []).window;
  assert.ok("withheld" in w && w.withheld.length > 0);
});

test("STREAMS THAT EXCEED THE INCOME NEVER DRAW A NEGATIVE SHARE: THE EXCESS IS NAMED, NOT SHOWN AS A ROW", () => {
  const over = incomeFor([month("2026-06", {
    netIncome: 1000, streams: [{ ...SAL, amount: 900 }, { ...REFUND, amount: 300 }],
  })], ["2026-06"], ["2026-06"]);
  const w = over.window;
  assert.ok("income" in w);
  assert.ok(w.rows.every((r) => r.share >= 0 && r.amount >= 0), "no negative row");
  assert.ok(!w.rows.some((r) => r.kind === "unattributed"));
  near(w.overItemised, 200, "the excess is carried");
  assert.equal(window(["2026-04"]).overItemised, 0, "a month that adds up has no excess");
});
