import assert from "node:assert/strict";
import { test } from "node:test";
import { all, attr, element, heroOf, mockNavigation, pageContract, privacyContract, reading, render, text, tiles } from "./render";

mockNavigation("/");

const { Overview } = await import("@/views/Overview");
const { ScoreChecks } = await import("@/components/overview/Health");
const { firstSentence } = await import("@/components/overview/Cockpit");
const { netWorth } = await import("@/lib/selectors");
const { financeSchema } = await import("@/lib/schema");
const { healthScore } = await import("@/lib/health-score");
import type { Overview as OverviewData, Signal } from "@/lib/signals";
import { DEFAULT_CHOICE, windowOf, type MoneyFlowWindow, type PeriodChoice } from "@/lib/overview-period";
import type { OverviewMonth } from "@/lib/overview-charts";
import type { Onboarding } from "@/lib/onboarding";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   The landing surface, and the two states it has.

   THE EMPTY ONE IS THE APP'S FIRST SCREEN and it was the only route in the app
   with no hero and no `h1` at all: the branch returned the getting-started card
   in a bare `div`. Eleven routes put their figure at y=102 and the one a new
   install opens on had none. The page contract's own browser test failed exactly
   there, on CI, which builds an empty database on purpose — and it was the state
   nobody could arrange locally, because a real database is never empty.

   AS A FIXTURE IT IS `onboarding.empty`, one boolean. Both states are asserted
   here, every run, in a few milliseconds.

   THE OTHER CLAIMS ARE ABOUT WHAT THE PAGE REFUSES TO SAY TWICE. An overview
   that repeats every tab is a table of contents. The second half of that rule —
   the model's plan and the same findings printed underneath — moved to
   `insights.test.tsx` with the two surfaces it was about, because a test left
   behind on a page that has neither of them is green forever and guards nothing.
   Both are claims about which words are on the page, given a report — which is
   what a fixture chooses and a browser cannot.
--------------------------------------------------------------------------- */

const nw = netWorth(financeSchema.parse({
  meta: { currency: "EUR" },
  accounts: [
    { id: "a1", name: "Main", kind: "checking", balance: 24_000, baseBalance: 24_000 },
    { id: "a2", name: "Depot", kind: "brokerage", balance: 1_000, baseBalance: 1_000 },
  ],
  holdings: [{ name: "Vanguard FTSE All-World", value: 60_000, marketValue: 72_000 }],
}));

const signal = (over: Partial<Signal> = {}): Signal => ({
  id: "idle-cash", domain: "cash", title: "Cash earning nothing",
  detail: "€24,000 is sitting at 0.01% while the benchmark is 2.4%.",
  action: "Move it to a savings account", href: "/networth",
  annualValue: 570, basedOn: ["€24,000 liquid", "0.01% rate", "2.4% benchmark"],
  ...over,
});

/** A household short of its emergency fund and its investing target, scored by the real formula. */
const health = (over: Partial<Parameters<typeof healthScore>[0]> = {}) => healthScore({
  months: 12, income: 72_000, fixed: 21_600, variable: 7_200, invest: 14_400, investedMonths: 12,
  checking: 2_000, savings: 12_000, emergencyMonths: 6, targetInvestRate: 25,
  pension: { held: 0, contributing: false },
  classes: [{ label: "Cash", value: 25_000 }, { label: "Equity ETF", value: 60_000 }],
  ...over,
});

/* THE CLOSED MONTHS, Aug 2025 to Jul 2026, as the overview sends them. Their
   totals are the score's year below — €6,000 in, €1,800 fixed, €600 day-to-day
   and €1,200 invested a month — but the last three are different months from the
   nine before, so a test can tell which window is drawn. */
const YEAR_IDS = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2026, 6 - i, 1)).toISOString().slice(0, 7));
type Per = { income: number; fixed: number; variable: number; invest: number };
const monthAt = (month: string, x: Per, dayToDay: Array<[string, number]>) =>
  ({ month, ...x, dayToDay: dayToDay.map(([label, amount]) => ({ label, amount })) });
const FLOW_MONTHS = YEAR_IDS.map((id, i) => i < 3
  ? monthAt(id, { income: 9_000, fixed: 2_400, variable: 1_200, invest: 2_400 }, [["Travel", 800], ["Groceries", 400]])
  : monthAt(id, { income: 5_000, fixed: 1_600, variable: 400, invest: 800 }, [["Groceries", 350], ["Coffee", 50]]));
const YEAR = { months: 12, ids: YEAR_IDS, income: 72_000, fixed: 21_600, variable: 7_200, invest: 14_400, investedMonths: 12 };

/** The day the fixture's overview was built: August is the month in flight, July the newest closed. */
const TODAY = "2026-08-15";

/** The same twelve closed months, with an unsorted credit in each and a bigger income in the last three, so the card's window is readable. */
const incomePeriods: Period[] = YEAR_IDS.map((id, i) => {
  const income = i < 3 ? 3_000 : 2_000;
  return {
    id, label: id, coverage: "full" as const, derived: false, netIncome: income,
    streams: [
      { categoryId: "s-1", category: "Salary", bucket: "income", amount: income - 300 },
      { categoryId: null, category: null, bucket: null, amount: 300 },
    ],
    lines: [
      { category: "Rent", categoryId: "c-1", bucket: "fixed" as const, amount: 700 },
      { category: "Uncategorised", bucket: "variable" as const, amount: 90 },
    ],
  };
});

/** A timeframe as the server builds one, from these months — by the same pure function. */
const windowFor = (choice: PeriodChoice = DEFAULT_CHOICE, months: OverviewMonth[] = FLOW_MONTHS, scoreYear = YEAR_IDS) =>
  windowOf(choice, months, TODAY, scoreYear, incomePeriods);

/** Twelve identical closed months — the score's year — for a test about one shape of month. */
const flowAt = (x: Per | undefined): { data: OverviewData; flow: MoneyFlowWindow } => {
  if (!x) return { data: data({ year: undefined }), flow: windowFor(DEFAULT_CHOICE, [], []) };
  const months = YEAR_IDS.map((id) => monthAt(id, x, [["Groceries", x.variable]]));
  return {
    data: data({ year: { months: 12, ids: YEAR_IDS, income: x.income * 12, fixed: x.fixed * 12, variable: x.variable * 12, invest: x.invest * 12, investedMonths: 12 } }),
    flow: windowFor(DEFAULT_CHOICE, months),
  };
};

const data = (over: Partial<OverviewData> = {}): OverviewData => ({
  currency: "EUR",
  netWorth: nw,
  netWorthEmpty: false,
  netWorthTrendAvailable: true,
  portfolioValue: 61_000,
  runwayTarget: 6,
  projectedDividends: 0,
  monthlySurplus: 1_500,
  savingsRate: 25,
  savingsLabel: "On target",
  savingsTarget: 20,
  baselineLabel: "May–Jul 2026",
  gaps: [],
  soFar: { label: "August 2026", day: 15, days: 31, spentVariable: 300, typicalVariable: 600 },
  health: health(),
  healthHistory: [],
  year: YEAR,
  assets: [{ label: "Cash", value: 25_000 }, { label: "Equity ETF", value: 60_000 }],
  committed: [{ month: "2026-11", total: 120, charges: [{ name: "Gym", date: "2026-11-01", amount: 40 }] }],
  committedTotal: 120,
  committedLeftOut: 0,
  pins: [],
  periodLabel: "May–Jul 2026",
  runwayMonths: 8.2,
  months: [{ month: "2026-07", fixed: 1_800, invest: 1_200, variable: 600, income: 6_000 }],
  signals: {
    worthMoney: [signal()], worthAttention: [], totalOnTheTable: 570, currency: "EUR",
  },
  ...over,
});

const onboarding = (over: Partial<Onboarding> = {}): Onboarding => ({
  steps: [{
    id: "connect", title: "Connect a bank", why: "Everything else is derived from transactions.",
    done: false, href: "/settings", cta: "Open Connections",
  }],
  empty: false, done: 3, total: 7,
  ...over,
});

const draw = (opts: {
  data?: OverviewData;
  onboarding?: Onboarding;
  flow?: MoneyFlowWindow;
  /* --- #161 --- */
  wrappedNotice?: number | null;
  /* --- end #161 --- */
} = {}) => render(
  <Overview
    data={opts.data ?? data()}
    onboarding={opts.onboarding ?? onboarding()}
    flow={opts.flow ?? windowFor()}
    wrappedNotice={opts.wrappedNotice}
  />,
);

/** The cords under the lead figure: each one's name and amount, in the order they are tied. */
const cordsOf = (html: string) => [...(element(html, 'data-slot="cords"') ?? "").matchAll(/data-cord="([^"]+)"/g)]
  .map((m) => {
    const li = element(html, m[0])!;
    return [m[1], text(all(li, "money")[0] ?? "")] as const;
  });
/** What a typical month took in, at the head of the trunk. */
const moneyIn = (html: string) => /Money in\s*(\S+)/.exec(reading(element(html, 'data-slot="cords"') ?? ""))?.[1];
/** The worked parts of one card or row, by its key. */
const rowOf = (html: string, key: string) => element(html, `data-card="${key}"`) ?? "";

test("THE PAGE CONTRACT: with figures and on a fresh install", () => {
  pageContract(draw(), "/");
  pageContract(draw({ onboarding: onboarding({ empty: true }) }), "/, nothing imported");
});

test("PRIVACY: every amount on the overview is behind <Money>, the ones inside sentences too", (t) => {
  /* THE TRACER BULLET FOR khipu-private#369, so the fixture is chosen to put an amount in every
     shape the page has one: net worth inside a heading, the cords with a line missed
     on each (`Gap`), a finding's title carrying an amount AND a date and its sentence
     carrying another, a row's yearly value, the month in flight with a pace, the
     months' axis, and the legend of what is owned. */
  const heavy = flowAt({ income: 5_000, fixed: 3_000, variable: 1_500, invest: 200 });
  privacyContract(t, "/", () => draw({
    data: {
      ...heavy.data,
      portfolioChange: { amount: -1_200, pct: -2, since: "2025-08-15" },
      signals: {
        worthMoney: [signal({ title: "Move €24,000 of idle cash before 2026-10-29" })],
        worthAttention: [], totalOnTheTable: 570, currency: "EUR",
      },
    },
    flow: heavy.flow,
  }));
});

test("PRIVACY: the score's working, in its dialog, blurs the amounts its checks quote", (t) => {
  /* The checks are sentences the formula wrote — "€2,000 in current accounts
     against €1,800 of fixed costs a month" — and a check at full marks keeps its
     sentence as the row's TOOLTIP, which shows on hover and cannot hold a marker. */
  privacyContract(t, "/", () => render(<ScoreChecks health={health({ checking: 50_000 })} />));
});

test("A FRESH INSTALL LEADS WITH THE SETUP COUNT, NOT A €0 NET WORTH", () => {
  /* A €0 net worth beside a savings rate of nothing is a measurement the app has
     not made, and arranging zeroes to look like a dashboard invites a reader to
     believe it has looked and found this. A count of completed steps is a fact
     about the install instead — the reader can check it. */
  const html = draw({ onboarding: onboarding({ empty: true }) });
  const hero = heroOf(html);
  assert.ok(hero);
  const read = reading(html);

  assert.equal(hero.value, "3 of 7");
  assert.match(read, /Getting started/);
  assert.match(read, /Khipu cannot say anything about your money until it has some/);
  assert.doesNotMatch(read, /€\s*0\b/);
  assert.doesNotMatch(read, /Net worth/, "the figure it cannot state is not named as a heading");
  /* AND NO TILES. Both are shares or divisions of a month that does not exist. */
  assert.deepEqual(tiles(html), []);
  /* AND NO GREETING, nor the picker it carries: "here's where your money went
     over…" names a window, and an install with nothing in it has none to name.
     The smoke loop runs on an empty database, so this is the case it sees. */
  assert.doesNotMatch(html, /data-slot="page-greeting"/);
  assert.doesNotMatch(html, /data-slot="range-picker"/);
  /* AND A WAY FORWARD. Which affordance it is depends on the step — a link to add
     a source, or the button that runs the fetch where one is connected — so what
     is asserted is that the next undone step offers one at all. */
  assert.match(read, /Connect a bank|Open Connections|Sync now|Import a statement/);
});

/** The score's own figure, which is not the page's hero figure. */
const scoreOf = (html: string) => /data-slot="score-value"[^>]*>(\d+)</.exec(html)?.[1];

test("LEFT OVER IS THE HERO, AND THE SCORE IS BESIDE IT IN THE SAME CARD", () => {
  /* The page opens on what was given no job. The fixture's typical
     month: 6,000 in, 2,400 spent, 1,200 invested, so 2,400 left, which is 40%
     of what came in. Worked by hand. */
  const html = draw();
  const hero = heroOf(html);
  assert.ok(hero);
  assert.equal(hero.value, "€2,400");
  const card = element(html, 'data-slot="hero-card"') ?? "";
  assert.match(reading(card), /Left over/);
  assert.match(reading(card), /40% of the €6,000 that comes in, Aug 2025–Jul 2026\. It was neither spent nor invested/,
    "the note names what it is a share of, and the months it is a typical month of");
  /* The score is in the same card, and it is not a second headline. */
  assert.equal(scoreOf(card), String(data().health.score));
  assert.match(reading(card), new RegExp(`of ${data().health.measurable}`));
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1, "one h1: Left over");
  assert.match(reading(element(card, 'data-slot="page-aside"') ?? ""), /Financial health/);
  assert.doesNotMatch(reading(element(card, 'data-slot="page-hero"') ?? ""), /Financial health/);
  assert.doesNotMatch(reading(html), /Dividends ahead/, "return and dividends live on Portfolio");
});

test("THE SCORE SAYS WHICH MONTHS IT IS OVER, because they are not the timeframe's (#113 review)", () => {
  /* The score's flow checks read the closed year of `lib/baseline`; the Left over beside it follows
     the picked timeframe. With "Last 3 months" picked the two cover different months, and nothing
     on the card said so. */
  const card = element(drawAt({ preset: "3m" }), 'data-slot="hero-card"') ?? "";
  const aside = element(card, 'data-slot="score"') ?? "";
  assert.match(reading(aside), /Always over Aug 2025–Jul 2026, whatever months are picked/);
  assert.equal(element(draw(), 'data-slot="score-window"'), null, "and says nothing when both are the same months");
});

test("WHAT YOU ARE WORTH IS A QUESTION OF ITS OWN, answered in its heading and drawn under it", () => {
  const html = draw();
  assert.doesNotMatch(reading(element(html, 'data-slot="hero-card"') ?? ""), /worth/);
  // 25,000 of cash plus the holding at its 72,000 MARKET value; it was 85,000 while net worth summed cost.
  assert.match(reading(html), /You are worth €97,000/, "net worth is the real selector's figure");
  const bars = element(html, 'data-slot="owned-bars"') ?? "";
  assert.match(reading(bars), /What you own\s*€97,000/);
  assert.match(reading(bars), /Cash\s*€24,000\s*Investments\s*€73,000/,
    "the parts, by name and amount; a depot's balance is an investment");
  assert.equal(all(bars, "parts-bar").length, 1, "nothing is owed, so there is no second bar to compare it with");
});

test("THE SCORE CARD HOLDS THE SCORE: no verdict sentence, no workings, no sync notice", () => {
  /* THE OWNER'S CALL, on seeing the top finding as a paragraph with a monospace
     line of its workings and a broken bank as an amber block inside the score
     card: "way too verbose and barely provides value. The cards are much nicer."
     Both are cards in the banner now; the card around the score holds the score. */
  const html = draw({
    data: data({ gaps: [{ name: "bunq", since: "2026-09-15", failing: true }], heldBackBy: { name: "bunq", since: "2026-09-15" } }),
  });
  const card = element(html, 'data-slot="hero-card"') ?? "";
  assert.equal(element(card, 'data-slot="verdict"'), null, "the verdict came back into the score card");
  assert.equal(element(card, 'data-slot="callout"'), null, "a notice came back into the score card");
  assert.doesNotMatch(reading(card), /bunq|Take a look/);
});

test("THE TOP FINDING IS A ROW: its title, why, the one figure that makes it worth a look, and a way in", () => {
  const html = draw();
  const row = rowOf(html, "idle-cash");
  assert.match(row, /href="\/networth"/);
  assert.match(reading(row), /Cash earning nothing/);
  assert.match(reading(row), /€24,000 is sitting at 0\.01% while the benchmark is 2\.4%\./);
  assert.match(reading(row), /€570 a year/);
});

test("THE SCORE'S MOVEMENT is against a day it names, and never against a score of different checks", () => {
  const score = (html: string) => reading(element(html, 'data-slot="score"') ?? "");
  assert.doesNotMatch(score(draw()), /since|Unchanged/, "with nothing to compare, nothing is claimed");
  const old = new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 10);
  const h = data().health;
  const up = reading(draw({ data: data({ healthHistory: [{ day: old, score: h.score - 6, measurable: h.measurable }] }) }));
  assert.match(up, /Up 6\s*since/);
  const unlike = reading(draw({ data: data({ healthHistory: [{ day: old, score: 10, measurable: h.measurable - 20 }] }) }));
  assert.match(unlike, /Not comparable with/, "a score out of fewer points was compared as if it were the same score");
});

test("…AND ONLY ITS FIRST SENTENCE: the rest and its workings stay off the home screen", () => {
  const html = draw({
    data: data({
      signals: {
        worthMoney: [signal({ detail: "Acme Inc. pays 0.01% on €24,000. Moving it takes an afternoon." })],
        worthAttention: [], totalOnTheTable: 570, currency: "EUR",
      },
    }),
  });
  assert.match(reading(rowOf(html, "idle-cash")), /Acme Inc\. pays 0\.01% on\s*€24,000\./);
  assert.doesNotMatch(reading(html), /takes an afternoon/, "the whole finding is back on the overview");
  assert.doesNotMatch(reading(html), /€24,000 liquid/, "its workings are back on the overview");
});

test("THE FIRST SENTENCE ENDS WHERE A SENTENCE ENDS, not at a full stop inside an amount or a name", () => {
  assert.equal(firstSentence("You pay €12.99 a month. It went up."), "You pay €12.99 a month.");
  assert.equal(firstSentence("Held at Acme Inc. since May. Move it."), "Held at Acme Inc. since May.");
  assert.equal(firstSentence("No full stop at all"), "No full stop at all");
});

test("A FINDING WITH NO MONEY ON IT PRINTS ITS PRIORITY, NEVER €0", () => {
  /* "€0 a year" beside a real concern reads as the concern being worthless. */
  const html = draw({
    data: data({
      signals: {
        worthMoney: [],
        worthAttention: [signal({
          id: "unpriced", domain: "portfolio", title: "Positions with no price",
          annualValue: undefined, severity: "high", basedOn: ["4 of 22 positions unpriced"],
        })],
        totalOnTheTable: 0, currency: "EUR",
      },
    }),
  });
  const card = reading(rowOf(html, "unpriced"));
  assert.match(card, /Positions with no price/);
  assert.match(card, /high priority/i);
  assert.doesNotMatch(reading(html), /€0 a year/);
});

test("AND A REPORT WITH NOTHING IN IT SAYS SO, rather than leaving a hole where the banner was", () => {
  /* Silence means "not checked" nowhere (docs/concepts/design.md): a missing banner and a clean
     report look identical, so the clean one is a sentence. */
  const html = draw({ data: data({ signals: { worthMoney: [], worthAttention: [], totalOnTheTable: 0, currency: "EUR" } }) });
  assert.match(reading(html), /Nothing needs you right now/);
  assert.equal(element(html, 'data-slot="attention"'), null, "no list when there is nothing in it");
});

test("THE SCORE'S WORKING OPENS FROM THE SCORE, rather than taking the page", () => {
  /* The owner's call: the nine checks were the longest section explaining the
     smallest question. They are one click away, and they are not on the page shut. */
  const html = draw();
  assert.equal(element(html, 'data-slot="score-checks"'), null, "the breakdown is on the page again");
  assert.match(html, /<button[^>]*aria-haspopup="dialog"[^>]*>What it is made of<\/button>/);
});

test("EVERY POINT OF THE SCORE IS IN ITS BREAKDOWN: nine checks, what each found, what full marks needs", () => {
  const html = render(<ScoreChecks health={health()} />);
  assert.equal(html.match(/data-check="/g)?.length, 9);
  const read = text(html);
  assert.match(read, /Emergency fund/);
  assert.match(read, /more in savings/, "a check short of full marks says what would close the gap");
  assert.match(read, /none on record/, "the missing pension is an absence of records, not a verdict");
});

test("A CHECK WITHOUT ITS DATA SAYS WHY, and the hero says how much could be measured", () => {
  const h = health({ months: 0, income: 0, fixed: 0, variable: 0, invest: 0, investedMonths: 0 });
  assert.match(text(render(<ScoreChecks health={h} />)), /no closed month on record yet/);
  const read = reading(draw({ ...flowAt(undefined), data: data({ health: h, year: undefined }) }));
  assert.match(read, new RegExp(`of ${h.measurable}`));
  assert.match(read, /no month has closed yet, so there is no month to measure/, "the lead figure says so");
});

test("THREE BARS, ONE FOR EACH AREA OF THE SCORE, as long as it has earned", () => {
  const h = data().health;
  const areas = element(draw(), 'data-slot="score-areas"') ?? "";
  const widths = [...areas.matchAll(/style="width:([\d.]+)%"/g)].map((m) => Number(m[1]));
  assert.deepEqual(widths.map(Math.round), (["safety", "flow", "investing"] as const).map((id) => {
    const a = h.areas.find((x) => x.id === id)!;
    return Math.round((a.points / a.measurable) * 100);
  }));
});

test("FIVE QUESTIONS, IN ORDER, each heading an answer", () => {
  const html = draw();
  const headings = [...html.matchAll(/<h([12])\b[^>]*>([^]*?)<\/h\1>/g)].map((m) => text(m[2]!));
  assert.deepEqual(headings, [
    "Left over in a typical month",
    "Financial health",
    "Worth doing: €570 a year",
    "August is heading close to a typical month",
    "You are worth €97,000",
    "No month spent more than it took in",
    "Getting set up (3 of 7 done)",
  ]);
});

test("WHAT IS A TAB'S OWN SUBJECT IS NOT REPEATED HERE", () => {
  /* The income streams and the day-to-day list are on Cashflow's Trend tab, over the same
     months; the commitments open Subscriptions and Cashflow's Committed tab. */
  const read = reading(draw());
  assert.doesNotMatch(read, /Where it comes from|Where day-to-day money goes|Committed to/);
  assert.doesNotMatch(read, /The score over time/, "the trend section is gone; the score carries its movement");
});

test("THE CORDS UNDER LEFT OVER ARE THE SUBTRACTION: money in, and the four places it went", () => {
  /* The fixture's year: 72,000 in, 21,600 fixed, 7,200 day-to-day, 14,400
     invested — a month each of 6,000, 1,800, 600, 1,200, and 2,400 left. */
  const html = draw();
  assert.equal(moneyIn(html), "€6,000");
  assert.deepEqual(cordsOf(html), [
    ["fixed", "€1,800"], ["variable", "€600"], ["invest", "€1,200"], ["left", "€2,400"],
  ]);
  assert.equal(heroOf(html)?.value, "€2,400", "and the last cord is the figure above them");
  assert.deepEqual(tiles(html), [], "the terms are drawn, not tiled as well");
  const cords = reading(element(html, 'data-slot="cords"') ?? "");
  /* EVERY CORD IS A SHARE OF INCOME, so the four read as one whole. */
  assert.match(cords, /Fixed costs\s*€1,800\s*30% of income/);
  assert.match(cords, /Day-to-day\s*€600\s*10% of income/);
  assert.match(cords, /Invested\s*€1,200\s*20%, target 20% met/, "the reader's own target, from the fixture");
  assert.match(cords, /Left over\s*€2,400\s*40% given no job/);
  assert.doesNotMatch(cords, /over \d+%|short of/, "a line kept is not mentioned");
  assert.doesNotMatch(reading(html), /kept as cash|in cash/, "left over is not claimed to be cash");
});

test("EACH MONTH OF THE CHART SAYS ITS OWN SUBTRACTION, for a reader who cannot see it", () => {
  assert.match(reading(draw()),
    /Jul 2026: €9,000 came in, €2,400 fixed, €1,200 day-to-day, €2,400 invested, €3,000 left over/);
});

test("A LINE MISSED SAYS SO IN WORDS, as the money a month that would close it", () => {
  /* 3,300 fixed against a 3,000 line, 2,000 day-to-day against 1,800, and 300
     invested against the fixture's 20% of 6,000. */
  const read = reading(draw({
    ...flowAt({ income: 6_000, fixed: 3_300, variable: 2_000, invest: 300 }),
  }));
  assert.match(read, /55%,\s*€300 a month over 50%/);
  assert.match(read, /33%,\s*€200 a month over 30%/);
  assert.match(read, /\n5%,\s*€900 a month short of 20%/);
});

test("MORE OUT THAN IN IS A NEGATIVE LEFT OVER, said as one", () => {
  const html = draw({
    ...flowAt({ income: 6_000, fixed: 4_000, variable: 2_000, invest: 1_000 }),
  });
  const left = heroOf(html)?.value ?? "";
  assert.match(left, /1,000/);
  assert.match(left, /^[−-]/, "the sign is printed");
  assert.match(reading(html), /More went out than the €6,000 that comes in/);
  /* THE CORDS ARE NOT SCALED DOWN TO FIT: what nothing came in for continues the trunk. */
  assert.deepEqual(cordsOf(html).map(([k]) => k), ["fixed", "variable", "invest"], "there is no left over to draw");
  assert.match(reading(element(html, 'data-slot="cords"') ?? ""), /€1,000 more than came in/);
  assert.ok(element(html, 'data-slot="cords-short"'));
});

test("EACH CORD OPENS THE ROWS BEHIND IT, over the window", () => {
  const html = draw();
  const cords = element(html, 'data-slot="cords"') ?? "";
  const links = [...cords.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!.replaceAll("&amp;", "&"));
  /* A direction, or a Bucket and a direction, is a filter the All tab has. LEFT OVER HAS NO
     LINK: it is a difference between sets of rows and the tab filters one set at a time. */
  assert.deepEqual(links, [
    "/transactions?direction=in&from=2025-08-01&to=2026-07-31",
    "/transactions?bucket=fixed&direction=out&from=2025-08-01&to=2026-07-31",
    "/transactions?bucket=variable&direction=out&from=2025-08-01&to=2026-07-31",
    "/transactions?bucket=invest&direction=out&from=2025-08-01&to=2026-07-31",
  ]);
  assert.doesNotMatch(element(html, 'data-cord="left"') ?? "", /href=/);
});

test("WITH NO CLOSED MONTH LEFT OVER IS WITHHELD WITH ITS REASON, not zero and not four dashes", () => {
  const html = draw(flowAt(undefined));
  const hero = heroOf(html);
  assert.equal(hero?.withheld, true);
  assert.match(hero?.reason ?? "", /no month has closed/);
  assert.equal(element(html, 'data-slot="cords"'), null, "a withheld hero is not said twice by an empty drawing");
  pageContract(html, "/ before any month has closed");
});

test("A BANK THAT STOPPED FEEDING THE FIGURES IS A CARD, FIRST — a gap in the data, said in those words", () => {
  /* Never the connection's raw error, which can carry a request path. First,
     because every figure on the page is short until it is fixed. */
  const html = draw({
    data: data({
      heldBackBy: { name: "bunq", since: "2026-09-15" },
      gaps: [{ name: "bunq", since: "2026-09-15", failing: true }],
    }),
  });
  const cards = [...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(cards.slice(0, 2), ["gap-bunq", "idle-cash"], "a gap in the data ranks above a money finding");
  const card = rowOf(html, "gap-bunq");
  assert.match(reading(card), /bunq stopped syncing/);
  assert.match(reading(card), /A gap in the data since/);
  assert.match(card, /href="\/sources"/, "and where to fix it");
});

test("and a healthy set of sources says nothing at all", () => {
  assert.doesNotMatch(reading(draw()), /has not synced|sync is failing/);
});

test("ONBOARDING IS A SECTION ONCE THERE IS DATA, not a preface above the reader's own figures", () => {
  /* 90px of "Getting set up" above somebody's net worth, on every visit, for as
     long as any step stayed unticked. The page contract above already says
     nothing precedes the hero; this says the card is still there. */
  const read = reading(draw());

  assert.match(read, /Getting set up/);
  assert.ok(read.indexOf("No month spent more") < read.indexOf("Getting set up"));
});

/* ---------------------------------------------------------------------------
   THE CHECKLIST'S ONE BUTTON GOES TO A STEP THAT CAN BE ACTED ON.

   THE BUG THIS CLOSES, and it was reachable by ordinary use rather than by an
   odd fixture. `fetch` offers a Sync button only when there is a connection to
   sync, and `onboarding.ts` counts ACCOUNTS as well as connections when deciding
   that step one is done — so a reader who added an account by hand, or imported a
   statement that created one, had `fetch` as the first undone step with nothing
   behind it. `StepAction` fell through to `href={step.href ?? "/"}` and drew a
   primary button reading "Nothing to sync yet →" pointing at the page they were
   already on. The `?? "/"` invented the destination.

   TWO ASSERTIONS BECAUSE THERE ARE TWO HALVES: a step with nowhere to go draws
   nothing, and the button it did not draw goes to the next step that has
   somewhere. Either alone leaves the reader without an affordance.
--------------------------------------------------------------------------- */

/** The live shape: step one done off an account, nothing to sync, import waiting. */
const strandedFetch = (): Onboarding => onboarding({
  steps: [
    { id: "connect", title: "Connect a bank or broker", why: "w", done: true,
      href: "/settings", cta: "Add another" },
    { id: "fetch", title: "Fetch your transactions", why: "w", done: false,
      cta: "Nothing to sync yet" },
    { id: "import", title: "Import a statement from your bank", why: "w", done: false,
      href: "/import", cta: "Import a statement" },
  ],
});

test("A STEP WITH NOWHERE TO SEND YOU DRAWS NO BUTTON", () => {
  const html = draw({ onboarding: strandedFetch() });

  assert.doesNotMatch(html, /href="\/"[^>]*>\s*Nothing to sync yet/,
    "the dead CTA is back: a primary button pointing at the page it is on");
  assert.doesNotMatch(text(html), /Nothing to sync yet\s*→/,
    "a step with no destination is still drawing a call to action");
});

test("…and the button goes to the next step that has somewhere to go", () => {
  const html = draw({ onboarding: strandedFetch() });

  assert.match(html, /href="\/import"/,
    "no step got the button, so a reader with an account and no connection is offered nothing");
});

test("a step that RUNS something still gets the button ahead of a link", () => {
  /* The ordinary case, guarded so the fix above cannot quietly promote a later
     link over a Sync that is genuinely available. */
  const html = draw({ onboarding: onboarding({
    steps: [
      { id: "connect", title: "Connect", why: "w", done: true, href: "/settings", cta: "Add" },
      { id: "fetch", title: "Fetch your transactions", why: "w", done: false,
        action: "sync", cta: "Sync now" },
      { id: "import", title: "Import", why: "w", done: false, href: "/import", cta: "Import" },
    ],
  }) });

  assert.match(text(html), /Sync now/);
});

/* --------------------------------- timeframe -------------------------------- */

/** The overview opened on this window, as the page hands it over. */
const drawAt = (choice: PeriodChoice, over: Partial<OverviewData> = {}) =>
  draw({ data: data(over), flow: windowFor(choice) });

test("THE TIMEFRAME OPENS ON THE SCORE'S OWN YEAR, and the trigger names its months", () => {
  const html = draw();
  const trigger = element(html, 'data-slot="range-picker"');
  assert.ok(trigger);
  assert.match(trigger, /aria-label="Timeframe: Last 12 months, Aug 2025–Jul 2026"/);
});

test("ANOTHER WINDOW MOVES THE LEAD FIGURE AND THE CARDS THAT LOOK BACK — AND NOT THE SCORE", () => {
  const html = drawAt({ preset: "3m" });
  assert.equal(moneyIn(html), "€9,000");
  assert.deepEqual(cordsOf(html), [
    ["fixed", "€2,400"], ["variable", "€1,200"], ["invest", "€2,400"], ["left", "€3,000"],
  ]);
  assert.equal(heroOf(html)?.value, "€3,000", "Left over is over the window");
  const read = reading(html);
  assert.match(read, /May 2026: €9,000 came in/, "the month-by-month chart reads the window");
  assert.doesNotMatch(read, /Apr 2026: /, "and no month from outside it");
  assert.equal(scoreOf(html), scoreOf(draw()), "the score is the same in every window");
  assert.match(element(html, 'data-slot="range-picker"') ?? "", /Last 3 months, May–Jul 2026/);
});

test("A CUSTOM RANGE IS NAMED BY ITS MONTHS", () => {
  const html = drawAt({ from: "2026-05", to: "2026-06" });
  assert.match(element(html, 'data-slot="range-picker"') ?? "", /aria-label="Timeframe: May–Jun 2026"/, "named once, not twice");
  assert.equal(moneyIn(html), "€9,000");
});

test("A WINDOW WITH NOTHING CLOSED IN IT SAYS WHY, in the lead figure and in the charts", () => {
  const html = drawAt({ from: "2024-01", to: "2024-06" });
  assert.equal(element(html, 'data-slot="cords"'), null);
  assert.match(heroOf(html)?.reason ?? "", /nothing is recorded for Jan–Jun 2024/);
  assert.match(reading(html), /nothing is recorded for Jan–Jun 2024\./);
  pageContract(html, "/ on an empty window");
  assert.match(reading(drawAt({ preset: "last-month" })), /One closed month, and it is the one drawn above/, "a one-month window is not a broken chart");
});

test("A WINDOW REACHING A MONTH NOT YET CLOSED SAYS SO, in one short line under the greeting", () => {
  /* Closed through June: this year's July has ended and is not closed. */
  const throughJune = FLOW_MONTHS.filter((m) => m.month !== "2026-07");
  const html = draw({ flow: windowFor({ preset: "this-year" }, throughJune) });
  assert.match(reading(element(html, 'data-slot="page-greeting"') ?? ""), /Jul 2026 has not closed yet\./);
  assert.doesNotMatch(reading(html), /records start/, "and nothing about account history: the owner removed it");
});

test("THE PAGE GREETS BY FIRST NAME, NEVER BY ADDRESS, and names its months once", () => {
  const greeted = draw({ data: data({ greetName: "Ana" }) });
  const greeting = element(greeted, 'data-slot="page-greeting"') ?? "";
  assert.match(reading(greeting), /Welcome back, Ana/);
  assert.match(reading(draw()), /Welcome back/, "and without a name, still greets");
  assert.doesNotMatch(reading(draw()), /Welcome back,/, "but never with an empty name or an address");
  /* WHICH MONTHS is the picker's to say, beside it, and the figure's own note says it again
     in the words of the window. A sentence between the two was the third time. */
  assert.match(element(greeting, 'data-slot="range-picker"') ?? "", /Last 12 months, Aug 2025–Jul 2026/);
});

test("THE PICKER SITS IN THE GREETING, at the top, and never on the score card", () => {
  const html = draw();
  assert.ok(element(element(html, 'data-slot="page-greeting"') ?? "", 'data-slot="range-picker"'), "the picker left the greeting");
  assert.equal(element(element(html, 'data-slot="hero-card"') ?? "", 'data-slot="range-picker"'), null);
  pageContract(html, "/ with its greeting");
});

test("THE BANNER LEADS WITH WHAT IS WORTH MOST, holds at most four rows, and adds them up in its heading", () => {
  const html = draw({
    data: data({
      signals: {
        worthMoney: [signal(), signal({ id: "fee", title: "A fee you could drop", annualValue: 120 })],
        worthAttention: [signal({ id: "deadline", domain: "commitments", title: "Gym: decide by 2026-10-29",
          annualValue: undefined, severity: "high" })],
        totalOnTheTable: 690, currency: "EUR",
      },
    }),
  });
  const cards = [...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(cards, ["idle-cash", "fee", "deadline"], "money first by value, then what is severe");
  assert.match(reading(html), /Worth doing: €690 a year/, "the sum of the rows under it, so it can be checked by reading down");
  assert.doesNotMatch(html, /href="\/insights"/, "a card or the heading still points at the removed page (#174)");
  // and the date in a finding's title is the reader's date, not an ISO string
  pageContract(html, "/ with a dated finding");
});

test("THE HEADING ADDS UP THE ROWS IT SHOWS, NOT THE REPORT", () => {
  /* Six findings are worth 100 each and four are listed. A heading that said 600 would be a
     sum no reader could find on the page. */
  const html = draw({
    data: data({
      signals: {
        worthMoney: Array.from({ length: 6 }, (_, i) => signal({ id: `f${i}`, annualValue: 100 })),
        worthAttention: [], totalOnTheTable: 600, currency: "EUR",
      },
    }),
  });
  const shown = [...html.matchAll(/data-card="f\d"/g)].length;
  assert.ok(shown <= 4);
  assert.match(reading(html), new RegExp(`Worth doing: €${shown * 100} a year`));
});

test("WITH NO MONEY ON ANY ROW THE HEADING COUNTS THEM", () => {
  const html = draw({
    data: data({
      signals: {
        worthMoney: [], totalOnTheTable: 0, currency: "EUR",
        worthAttention: ["a", "b"].map((id) => signal({ id, annualValue: undefined, severity: "critical" })),
      },
    }),
  });
  assert.match(reading(html), /2 things worth your attention/);
});

test("A SEVERE FINDING FROM ANY AREA IS A ROW, marked with its area", () => {
  /* The ranking is untouched — these are ordinary findings — so what is proved is
     that each area reaches the list drawn (the engines, end to end, are in
     `next-best-actions.test.tsx`). */
  for (const domain of ["cash", "portfolio", "income", "commitments", "data", "property", "equity"] as const) {
    const html = draw({
      data: data({
        signals: {
          worthMoney: [],
          worthAttention: [signal({ id: `${domain}-x`, domain, title: `A ${domain} finding`,
            annualValue: undefined, severity: "critical", href: `/${domain}` })],
          totalOnTheTable: 0, currency: "EUR",
        },
      }),
    });
    const row = rowOf(html, `${domain}-x`);
    assert.match(row, new RegExp(`A ${domain} finding`), `${domain} drew no row`);
    assert.match(row, /critical priority/);
    assert.equal(attr(row, "data-domain"), domain);
  }
});

test("THE BANNER'S HEADING NEVER DENIES THE REPORT: findings in it, none pressing, says so", () => {
  const html = draw({
    data: data({
      signals: {
        worthMoney: [],
        worthAttention: [signal({ id: "low", title: "Prices are going stale", annualValue: undefined, severity: "low" })],
        totalOnTheTable: 0, currency: "EUR",
      },
    }),
  });
  const read = reading(html);
  assert.match(read, /Nothing pressing right now/);
  assert.doesNotMatch(read, /Nothing needs you/, "the report has a finding in it");
});

test("A FINDING THAT NAMES NO PAGE IS A CARD, NOT A LINK BACK TO THE OVERVIEW (#174)", () => {
  /* It opened `/insights` until that page left, and `/insights` now redirects to `/`:
     a link from the overview to the overview goes nowhere. */
  const html = draw({
    data: data({
      signals: {
        worthMoney: [signal({ id: "nowhere", href: undefined })],
        worthAttention: [], totalOnTheTable: 570, currency: "EUR",
      },
    }),
  });
  const row = rowOf(html, "nowhere");
  assert.ok(row, "the row was not drawn");
  assert.doesNotMatch(row, /<a\b|href=/, "a finding with no page was drawn as a link");
  assert.match(rowOf(draw(), "idle-cash"), /<a[^>]*href="\/networth"/, "and one that names a page still opens it");
});


/* ---------------------------------------------------------------------------
   THE GUIDED FIRST RUN (khipu-private#421). A rail with one current step, a reason on the step
   to act on, and no setup UI at all once every step is done.
--------------------------------------------------------------------------- */

const STEP_IDS = ["connect", "fetch", "import", "streams", "categorise", "people", "income", "budget"];
const guided = (doneIds: string[]): Onboarding => {
  const steps = STEP_IDS.map((id) => ({
    id, title: `Step ${id}`, why: `Why ${id} matters to the reader.`,
    done: doneIds.includes(id), href: `/${id}`, cta: `Do ${id}`,
  }));
  return { steps, empty: true, done: doneIds.length, total: steps.length };
};

test("A FIRST RUN DRAWS A PROGRESS RAIL, the current step marked, and says why on that step", () => {
  const html = draw({ onboarding: guided(["connect"]) });
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-valuenow="1"/);
  assert.match(html, /aria-valuemax="8"/);
  // The first undone step with somewhere to go is the current one.
  assert.equal((html.match(/aria-current="step"/g) ?? []).length, 1);
  assert.match(html, /<li[^>]*data-step="fetch"[^>]*aria-current="step"|<li[^>]*aria-current="step"[^>]*data-step="fetch"/);
  assert.match(text(html), /Why fetch matters to the reader/);
});

test("A COMPLETED SETUP RENDERS NO SETUP UI", () => {
  const all = guided(STEP_IDS);
  for (const empty of [false, true]) {
    const html = draw({ onboarding: { ...all, empty } });
    assert.doesNotMatch(html, /data-slot="setup"|Getting set up|role="progressbar"/);
  }
});


/* --- #161 --- */
/* THE WRAPPED NOTICE (#161). Whether there is one is the service's decision
   (`getWrappedYears`, tested against the clock in `wrapped-release.test.ts`); what is
   claimed here is the drawing: one notice, a way in, a way to dismiss it, and the
   page still in its contract with the words it adds counted. */
const notice = (html: string) => element(html, 'data-slot="wrapped-notice"');

test("WRAPPED: a ready year is one notice under the figures, with a way in and a Dismiss", () => {
  const html = draw({ wrappedNotice: 2026 });
  const n = notice(html);
  assert.ok(n, "the notice is drawn");
  assert.match(text(n), /Your 2026 is ready to wrap/);
  assert.match(n, /href="\/account\/wrapped\/2026"/);
  assert.match(n, /<button[^>]*>[^]*Dismiss/);
  assert.ok(html.indexOf('data-slot="hero-card"') < html.indexOf('data-slot="wrapped-notice"'),
    "under the figure, never above it");
  assert.equal(element(element(html, 'data-slot="hero-card"') ?? "", 'data-slot="wrapped-notice"'), null,
    "outside the lead card, which carries no notice (the owner's call)");
  /* THE 160-WORD BUDGET: what the notice adds above the fold, bounded here because a
     view render cannot see the fold. The smoke loop measures the page itself. */
  assert.ok(text(n).split(/\s+/).filter(Boolean).length <= 10, `the notice is ${text(n)}`);
  assert.ok(html.indexOf('data-slot="wrapped-notice"') < html.indexOf('data-slot="cockpit"'),
    "and above the questions that are always there");
  pageContract(html, "/ with the Wrapped notice");
});

test("WRAPPED: no ready year, no notice; and none on a fresh install, which has nothing to wrap", () => {
  assert.equal(notice(draw()), null);
  assert.equal(notice(draw({ wrappedNotice: null })), null);
  assert.equal(notice(draw({ wrappedNotice: 2026, onboarding: onboarding({ empty: true }) })), null);
});
/* --- end #161 --- */
