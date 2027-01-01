import assert from "node:assert/strict";
import { test } from "node:test";
import { all, element, heroOf, mockNavigation, pageContract, privacyContract, reading, render, tiles } from "./render";

mockNavigation("/cashflow/trend");

const { CashflowTrend } = await import("@/views/CashflowTrend");
const { windowOf } = await import("@/lib/overview-period");
import type { OverviewMonth } from "@/lib/overview-charts";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   CASHFLOW'S TREND TAB (ADR-0038, #106): the closed months in a row.

   BUILT FROM `windowOf`, THE FUNCTION THE SERVER READS WITH, so the fixture cannot be a shape
   the real read never produces. Its figure is the window's typical month, and it must say why
   when the window has none.
--------------------------------------------------------------------------- */

const month = (id: string, over: Partial<OverviewMonth> = {}): OverviewMonth => ({
  month: id, income: 5_000, fixed: 2_000, variable: 1_000, invest: 1_000,
  dayToDay: [{ label: "Groceries", amount: 600 }, { label: "Travel", amount: 400 }], ...over,
});
/** The same months as the income cards read them: a salary, and a credit nobody has filed. */
const periodOf = (m: OverviewMonth): Period => ({
  id: m.month, label: m.month, coverage: "full", derived: false, netIncome: m.income,
  streams: [
    { categoryId: "s-1", category: "Salary", bucket: "income", amount: m.income - 300 },
    { categoryId: null, category: null, bucket: null, amount: 300 },
  ],
  lines: [{ category: "Rent", categoryId: "c-1", bucket: "fixed", amount: m.fixed }],
});
/** Newest first, as the server hands them over. */
const closed = [month("2026-11"), month("2026-10"), month("2026-09")];

const draw = (opts: { months?: OverviewMonth[]; today?: string } = {}) => {
  const months = opts.months ?? closed;
  const w = windowOf({ preset: "12m" }, months, opts.today ?? "2026-12-10", months.map((m) => m.month), months.map(periodOf));
  return render(
    <CashflowTrend
      currency="EUR"
      trend={{
        resolved: w.resolved, year: w.view.year, flow: w.view.flow, dayToDay: w.view.dayToDay, income: w.income, investTarget: 20,
      }}
    />,
  );
};

test("THE PAGE CONTRACT: with closed months and with none", () => {
  pageContract(draw(), "/cashflow/trend");
  pageContract(draw({ months: [] }), "/cashflow/trend, nothing closed");
});

test("THE HERO IS THE OVERVIEW'S: what a month leaves over, over the closed months, named", () => {
  /* ONE HERO, ONE FUNCTION (#113 review): this tab rebuilt `leftOverHero` inline, with its own
     label and its own note, so the Overview and this page could drift under one name. The
     terms the old note spelled out are the stat row beneath. */
  const html = draw();

  assert.equal(heroOf(html)?.value, "€1,000");
  assert.match(reading(html), /Left over/);
  assert.match(reading(html), /20% of the €5,000 that comes in, Sep–Nov 2026\. It was neither spent nor invested\./);
});

test("THE THREE TERMS ARE THE STAT ROW, and invested says whether the target was met", () => {
  const byLabel = new Map(tiles(draw()).map((t) => [t.label, t]));

  assert.deepEqual([...byLabel.keys()], ["Money in", "Spent", "Invested"]);
  assert.match(byLabel.get("Invested")?.reason ?? "", /^$/, "a stated figure needs no reason");
  assert.match(reading(draw()), /20% of income · target 20% met/);
});

test("A WINDOW WITH NO CLOSED MONTH SAYS WHY RATHER THAN SHOWING ZERO", () => {
  const hero = heroOf(draw({ months: [] }));

  assert.ok(hero);
  assert.equal(hero.withheld, true);
  assert.match(hero.reason, /no month has closed yet/);
});

test("THE CHART IS THE CLOSED MONTHS, each a link to its own, and one month is not a trend", () => {
  const html = draw();
  assert.deepEqual([...html.matchAll(/href="\/cashflow\?month=(\d{4}-\d{2})"/g)].map((m) => m[1]),
    ["2026-09", "2026-10", "2026-11"], "oldest first, and no month that has not closed");

  const one = draw({ months: [month("2026-11")] });
  assert.equal(all(one, "page-figure").length, 0, "one column across the page says nothing the tiles do not");
  assert.equal(tiles(one).length, 3);
});

test("WHAT CAME IN AND WHAT THE DAY-TO-DAY WENT ON ARE UNDER IT, over the same months", () => {
  /* They were two cards on the Overview (ADR-0048). */
  const read = reading(draw());
  assert.match(read, /Where day-to-day money goes\n€1,000\s*a month, on average/);
  assert.match(read, /Groceries\n€600/, "a month's worth, not the three months' total");
  assert.match(read, /Where it comes from\n€5,000\s*a month, over 3 closed months/);
  assert.match(read, /Salary\n€4,700/);
});

test("INCOME STREAMS: every figure links to All over the window, and the unsorted income is stated (khipu-private#420)", () => {
  const html = draw();
  const section = element(html, 'data-slot="income-streams"') ?? "";
  assert.match(section, /Salary/);
  assert.match(html, /data-slot="unsorted-income"/, "partly-uncategorised income did not say so");
  const hrefs = [...html.matchAll(/href="(\/transactions\?[^"]*)"/g)].map((m) => m[1]!.replaceAll("&amp;", "&"));
  assert.ok(hrefs.length >= 3, "the income, a stream and the unsorted are links");
  for (const h of hrefs) {
    const q = new URL(h, "http://x").searchParams;
    assert.deepEqual([q.get("from"), q.get("to")], ["2026-09-01", "2026-11-30"], h);
  }
  assert.doesNotMatch(html, /range-picker|Year to date|Monthly average|Income window/, "no control of its own: one window");
});

test("A WINDOW WITH NOTHING CLOSED IN IT IS NOT AN INCOME FIGURE EITHER", () => {
  assert.equal(element(draw({ months: [] }), 'data-slot="income-total"'), null);
});

test("PRIVACY: every amount is behind <Money>, the notes' too", (t) => {
  privacyContract(t, "/cashflow/trend", () => draw());
  privacyContract(t, "/cashflow/trend (with a net sale)", () => draw({
    months: [month("2026-11", { netSales: 1_234 }), month("2026-10"), month("2026-09")],
  }));
});
