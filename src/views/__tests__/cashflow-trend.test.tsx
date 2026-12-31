import assert from "node:assert/strict";
import { test } from "node:test";
import { heroOf, mockNavigation, pageContract, privacyContract, reading, render, tiles } from "./render";

mockNavigation("/cashflow/trend");

const { CashflowTrend } = await import("@/views/CashflowTrend");
const { windowOf } = await import("@/lib/overview-period");
import type { OverviewMonth } from "@/lib/overview-charts";

/* ---------------------------------------------------------------------------
   CASHFLOW'S TREND TAB (ADR-0038, #106): the closed months in a row.

   BUILT FROM `windowOf`, THE FUNCTION THE SERVER READS WITH, so the fixture cannot be a shape
   the real read never produces. Its figure is the window's typical month, and it must say why
   when the window has none.
--------------------------------------------------------------------------- */

const month = (id: string, over: Partial<OverviewMonth> = {}): OverviewMonth => ({
  month: id, income: 5_000, fixed: 2_000, variable: 1_000, invest: 1_000, dayToDay: [], ...over,
});
/** Newest first, as the server hands them over. */
const closed = [month("2026-11"), month("2026-10"), month("2026-09")];

const draw = (opts: { months?: OverviewMonth[]; today?: string } = {}) => {
  const months = opts.months ?? closed;
  const w = windowOf({ preset: "12m" }, months, opts.today ?? "2026-12-10", months.map((m) => m.month));
  return render(
    <CashflowTrend
      currency="EUR"
      trend={{ resolved: w.resolved, year: w.view.year, flow: w.view.flow, investTarget: 20 }}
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

test("the chart is the closed months only, and a single one is said rather than drawn", () => {
  const read = reading(draw({ months: [month("2026-11")] }));

  assert.match(read, /Month by month/);
  assert.match(read, /One closed month: its figures are the tiles above/);
});

test("PRIVACY: every amount is behind <Money>, the notes' too", (t) => {
  privacyContract(t, "/cashflow/trend", () => draw());
  privacyContract(t, "/cashflow/trend (with a net sale)", () => draw({
    months: [month("2026-11", { netSales: 1_234 }), month("2026-10"), month("2026-09")],
  }));
});
