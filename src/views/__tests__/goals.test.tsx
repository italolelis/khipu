import assert from "node:assert/strict";
import { test } from "node:test";
import { count, FORBIDDEN, mockNavigation, pageContract, privacyContract, render, text } from "./render";

mockNavigation("/goals");

const { Goals } = await import("@/views/Goals");
import type { GoalPlan, GoalReading } from "@/lib/goals";

/* ---------------------------------------------------------------------------
   What the Goals page actually renders.

   THE DEFECT THIS FILE EXISTS FOR SHIPPED, AND 1076 UNIT TESTS PASSED WHILE IT
   DID. `planGoals` computed €16.67 a month correctly; the card printed "€0 a
   month", because `money()` rounds to whole units unless asked otherwise. A
   goal that needed something, reported as needing nothing — the confident zero
   this whole section is built to refuse, reintroduced in the one layer the pure
   tests cannot see.

   A BROWSER COULD HAVE CAUGHT IT AND COST ELEVEN MINUTES. This costs
   milliseconds, because the claim was never about a viewport: it is about what
   the markup says. What a laid-out page does — where the figure lands, when the
   rail collapses — stays in Playwright, and is nearly all that is left there.

   THE FIXTURES ARE THE OTHER HALF. These cases were previously reachable only
   by arranging a database, so the empty ones were asserted on CI's throwaway
   and the populated ones on somebody's real finances — and neither run could
   see the other's state. Choosing the props asserts both.
--------------------------------------------------------------------------- */

const goal = (over: Partial<GoalReading> = {}): GoalReading => ({
  id: "g1", name: "New roof", target: 10_000, targetDate: "2027-06-01",
  progress: 4_000, withheld: null,
  fundedBy: [{ id: "a1", name: "Savings" }], unconvertible: [], unknownBalance: [],
  remaining: { amount: 6_000 }, funding: { perMonth: 500, months: 12 },
  pace: { window: { from: "2026-02-24", to: "2026-08-24", months: 6 }, withheld: "nothing arrived in this account in the last 6 months, so there is no pace to state" },
  met: false, overdue: false,
  reach: { withheld: "the monthly surplus was not read for this view" },
  ...over,
});

const plan = (over: Partial<GoalPlan> = {}): GoalPlan => ({
  goals: [goal()], totalProgress: 4_000, totalTarget: 10_000, excluded: [],
  reach: { withheld: "the monthly surplus was not read for this view" }, ...over,
});

const draw = (p: GoalPlan) =>
  render(<Goals plan={p} currency="EUR" fundable={[]} />);

test("THE PAGE CONTRACT: populated and empty alike", () => {
  /* Four routes were found rendering no `h1` at all, on an empty database only —
     the state nobody could arrange locally because the real database is never
     empty. As a fixture it is one line.

     THROUGH THE SHARED FUNCTION NOW. This checked the `h1` and the four browser
     sweeps checked four more things about the same markup; `pageContract` is all
     five in one place, so every view asserts the same contract rather than each
     file remembering a different part of it. */
  pageContract(draw(plan()), "/goals");
  pageContract(draw(plan({ goals: [], totalProgress: 0, totalTarget: 0 })), "/goals, nothing recorded");
  assert.equal(count(draw(plan()), "h1"), 1);
});

test("A SMALL MONTHLY FIGURE IS NOT ROUNDED TO ZERO", () => {
  /* The regression. 6,000 over 360 months is €16.67; `money()` without
     `decimals` prints €17, and anything under fifty cents prints €0. */
  const html = draw(plan({
    goals: [goal({ funding: { perMonth: 16.666, months: 360 } })],
  }));

  assert.match(text(html), /€16\.67 a month/);
  assert.doesNotMatch(text(html), /€0 a month/);
});

test("a sub-euro monthly figure still says a number, not nothing", () => {
  const html = draw(plan({ goals: [goal({ funding: { perMonth: 0.42, months: 12 } })] }));

  assert.match(text(html), /€0\.42 a month/);
});

test("no view renders NaN, Infinity or undefined", () => {
  /* A division by zero reaches the page as a word and reads as a rendering
     quirk rather than as arithmetic that went wrong. */
  assert.doesNotMatch(draw(plan()), FORBIDDEN);
  assert.doesNotMatch(draw(plan({ goals: [], totalProgress: 0, totalTarget: 0 })), FORBIDDEN);
});

test("A GOAL WITH NO FUNDING SOURCE SHOWS A REASON, NOT A ZERO", () => {
  const html = text(draw(plan({
    goals: [goal({
      progress: null, withheld: "no funding source yet — link the account this is saved in",
      remaining: { withheld: "what is saved here is not known" },
      funding: { withheld: "what is saved here is not known" },
      fundedBy: [],
    })],
    totalProgress: 0,
    excluded: [{ id: "g1", name: "New roof", reason: "no funding source yet", partial: false }],
  })));

  assert.match(html, /no funding source yet/);
  assert.doesNotMatch(html, /€0 of/);
});

test("THE HERO WITHHOLDS RATHER THAN SUMMING NOTHING TO ZERO", () => {
  /* With every Goal unmeasurable the total is 0, and printing it as "Set aside
     €0" is the same confident lie the cards below are careful not to tell. */
  const html = text(draw(plan({
    goals: [goal({
      progress: null, withheld: "no funding source yet",
      remaining: { withheld: "not known" }, funding: { withheld: "not known" },
      fundedBy: [],
    })],
    totalProgress: 0,
    excluded: [{ id: "g1", name: "New roof", reason: "no funding source yet", partial: false }],
  })));

  assert.doesNotMatch(html, /Set aside\s*€0\b/);
  assert.match(html, /Set aside Add a goal – no funding source yet/);
});

test("a met Goal says so in the words the reading produced", () => {
  /* The card used to hardcode "Target reached." while the reading produced its
     own sentence that nothing could render — two strings to keep in step, and
     the one on screen was the one no test could see. */
  const html = text(draw(plan({
    goals: [goal({
      met: true, remaining: { amount: 0 },
      funding: { withheld: "target reached — nothing more is needed" },
    })],
  })));

  assert.match(html, /target reached — nothing more is needed/);
});

test("an overdue Goal says the date passed rather than printing a negative", () => {
  const html = text(draw(plan({
    goals: [goal({
      overdue: true, targetDate: "2026-01-01",
      funding: { withheld: "the target date has passed, so there are no months left" },
    })],
  })));

  assert.match(html, /the target date has passed/);
  assert.doesNotMatch(html, /-€|−€/);
});

test("an unconvertible funding account is named on the goal that holds it", () => {
  const html = text(draw(plan({
    goals: [goal({
      unconvertible: [{ name: "Offshore", currency: "XYZ", balance: 900 }],
    })],
    excluded: [{ id: "g1", name: "New roof", reason: "Offshore left out", partial: true }],
  })));

  assert.match(html, /Offshore/);
});

test("a funding account with no known balance is named on the goal that holds it", () => {
  const html = text(draw(plan({ goals: [goal({ unknownBalance: ["Depot cash"] })] })));

  assert.match(html, /Not included: Depot cash — no balance is known/);
});

test("the empty state says what a goal is for, rather than showing a heading over nothing", () => {
  const html = text(draw(plan({ goals: [], totalProgress: 0, totalTarget: 0 })));

  assert.match(html, /target amount, a date, and the accounts it is saved in/);
});

test("PACE IS RENDERED WITH ITS WINDOW BESIDE IT, and a windfall is named as one", () => {
  const html = text(draw(plan({
    goals: [goal({
      pace: {
        window: { from: "2026-02-24", to: "2026-08-24", months: 6 },
        total: 6_000, perMonth: 1_000,
        standing: { perMonth: 0, total: 0 },
        irregular: { total: 6_000, count: 1, largest: { date: "2026-06-15", amount: 6_000 } },
        lumpy: true, credits: 1, unconverted: 0,
      },
    })],
  })));

  assert.match(html, /€1,000\.00 a month arriving, over the last 6 months/);
  assert.match(html, /Mostly one-off money, not a habit/);
  assert.match(html, /largest €6,000\.00/);
});

test("an empty window says so, rather than a zero a month", () => {
  const html = text(draw(plan()));

  assert.match(html, /nothing arrived in this account in the last 6 months/);
  assert.doesNotMatch(html, /€0(\.00)? a month arriving/);
});

test("REACHABLE IS PRINTED WITH ITS SHORTFALL AND NAMES THE GOAL THAT BREAKS FIRST", () => {
  const html = text(draw(plan({
    goals: [goal({
      reach: {
        status: "at-risk", needed: 500, available: 300, shortfall: 200,
        individually: true, behindEmergency: true, consumesAll: null,
      },
    })],
    reach: {
      surplus: 1_000, left: 0, order: ["g1"], breaksFirst: "g1", jointlyImpossible: true,
      emergency: { gap: 12_000, perMonth: 1_000, taken: 700 },
    },
  })));
  assert.match(html, /At risk/);
  assert.match(html, /€200\.00 a month short/);
  assert.match(html, /New roof is where the plan breaks first/);
  assert.match(html, /emergency fund comes first/i);
});

test("an unknown surplus is a stated reason on the tile, not a figure", () => {
  const html = text(draw(plan({ reach: { withheld: "there is no closed month of cashflow yet" } })));
  assert.match(html, /no closed month of cashflow/);
});

test("THE GOALS READING CARRIES ITS MARKER, AND NOT THE RETIREMENT ONE (khipu-private#60)", () => {
  /* With no `?view`, the section opens on its first reading. The marker is what
     the browser suite asserts, so a reading cannot ship with nothing to find. */
  const html = draw(plan());
  assert.match(html, /data-reading="goals"/);
  assert.doesNotMatch(html, /data-reading="retirement"/);
});

/* ---------------------------------------------------------------------------
   THE SUGGESTED-GOALS ASSIST (khipu-private#289), driven from fixed sets. No test here calls
   a model: the component receives what `getGoalSuggestionsPanel` would return.
--------------------------------------------------------------------------- */

import type { GoalSuggestionsPanel } from "@/services/goal-suggestions";

const proposal = (over: Record<string, unknown> = {}) => ({
  id: "emergency", kind: "emergency", name: "Emergency fund", target: 12_000, by: "2027-10-10",
  currency: "EUR", basis: ["6 months of living costs, less the 3,000 already set aside"],
  reason: "You have no buffer, so this comes before anything else.", ...over,
});
const panel = (over: Partial<GoalSuggestionsPanel> = {}): GoalSuggestionsPanel => ({
  suggestions: null, connected: true, unavailable: null, emergencyTakenUp: false, ...over,
});
const stored = (over: Record<string, unknown> = {}) => ({
  proposals: [proposal(), proposal({ id: "holiday", kind: "long-horizon", name: "Holiday", target: 2_000, reason: "Spare surplus allows it." })],
  dropped: [], notApplicable: [], currency: "EUR", model: "m/x", costUsd: 0.0012, generatedAt: 1, stale: false, ...over,
}) as GoalSuggestionsPanel["suggestions"];
const withPanel = (pn: GoalSuggestionsPanel, p: GoalPlan = plan()) =>
  render(<Goals plan={p} currency="EUR" fundable={[]} suggestions={pn} />);

test("THE ASSIST STATES WHAT PRESSING IT DOES BEFORE IT IS PRESSED", () => {
  const html = text(withPanel(panel()));
  assert.match(html, /costs a little money/);
  assert.match(html, /Nothing is created until you accept/);
  assert.match(html, /goals Khipu could suggest.*amounts, dates and reasons.*dependants, risk tolerance, investing years/);
  assert.match(html, /summary shown in Settings/, "names the one Settings discloses");
  assert.doesNotMatch(html, /the goals you have/);
  const promiseWords = html.match(/Sends a model[^.]*\.[^.]*\.[^.]*\./)?.[0].split(/\s+/).length ?? 0;
  assert.ok(promiseWords > 0 && promiseWords <= 50, `promise is ${promiseWords} words`);
  assert.equal((withPanel(panel()).match(/data-slot="assist"/g) ?? []).length, 1);
  pageContract(withPanel(panel()), "/goals with the assist");
});

test("THE PANEL LISTS WHY OTHER KINDS WERE NOT OFFERED, UNDER THE PROPOSALS", () => {
  const html = text(withPanel(panel({ suggestions: stored({
    notApplicable: [{ kind: "tax-advantaged", reason: "Khipu does not know Germany's rules for tax-free saving in EUR, so it is not suggesting anything here." }],
  }) })));
  assert.match(html, /Saving with tax benefits — Khipu does not know Germany(&#x27;|')s rules for tax-free saving in EUR/);
  assert.ok(!/Not offered|tax-advantaged:/.test(html), "no raw kind slug");
  assert.ok(html.indexOf("Saving with tax benefits") > html.indexOf("Spare surplus allows it."), "after the proposals");
});

test("THE ASSIST IS ON THE PAGE WITH NO GOALS TOO, where the first one is wanted", () => {
  const empty = plan({ goals: [], totalProgress: 0, totalTarget: 0 });
  assert.match(text(withPanel(panel(), empty)), /Nothing is created until you accept/);
  pageContract(withPanel(panel(), empty), "/goals, nothing recorded, with the assist");
});

test("NO KEY IS A SENTENCE POINTING AT SETTINGS, not a dead button", () => {
  assert.match(text(withPanel(panel({ connected: false }))), /Connect a model under Settings/);
});

test("AI OFF, AND NO CANDIDATES, SAY WHY AND OFFER NO BUTTON", () => {
  for (const why of ["AI analysis is switched off in your preferences.",
    "Goals cannot be suggested yet: there is nothing to propose: the emergency fund is covered."]) {
    const html = withPanel(panel({ unavailable: why }));
    assert.match(text(html), new RegExp(why.slice(0, 30)));
    assert.doesNotMatch(html, />Suggest</);
  }
});

test("A STORED SET SHOWS FIGURE, BASIS AND REASON, the emergency fund first", () => {
  const html = text(withPanel(panel({ suggestions: stored() })));
  assert.match(html, /Emergency fund\s*€12,000/);
  assert.match(html, /6 months of living costs/);
  assert.match(html, /You have no buffer/);
  assert.ok(html.indexOf("Emergency fund") < html.indexOf("Long-term saving"));
  assert.match(html, /Add this goal/);
  assert.doesNotMatch(withPanel(panel({ suggestions: stored() })), FORBIDDEN);
});

test("OTHER ROWS STAY DISABLED, WITH THE REASON BESIDE THEM, WHILE THE SET CARRIES THE EMERGENCY FUND", () => {
  const html = withPanel(panel({ suggestions: stored() }));
  assert.match(text(html), /Add the emergency fund first/);
  const buttons = html.match(/<button[^>]*>[^<]*(?:<svg.*?<\/svg>)?\s*Add this goal/gs) ?? [];
  assert.equal(buttons.length, 2);
  assert.doesNotMatch(buttons[0]!, /disabled=""/);
  assert.match(buttons[1]!, /disabled=""/);
  const noBuffer = text(withPanel(panel({ suggestions: stored({ proposals: [proposal({ id: "holiday", kind: "long-horizon", name: "Holiday" })] }) })));
  assert.doesNotMatch(noBuffer, /Add the emergency fund first/);
});

test("A STALE SET IS MARKED STALE AND CANNOT BE ACCEPTED", () => {
  const html = withPanel(panel({ suggestions: stored({ stale: true }) }));
  assert.match(text(html), /Stale: your figures have moved/);
  assert.match(html, /disabled=""[^>]*>[^<]*(<svg[^>]*>.*?<\/svg>)?\s*Add this goal/s);
});

test("A PROPOSAL NAMING AN EXISTING GOAL IS NOT DRAWN: an accepted one leaves the list", () => {
  const html = text(withPanel(panel({ suggestions: stored() }), plan({ goals: [goal({ name: "Holiday" })] })));
  assert.doesNotMatch(html, /Spare surplus allows it/);
  assert.match(html, /You have no buffer/);
});

test("A GOAL NAMED EMERGENCY FUND DOES NOT HIDE THE EMERGENCY PROPOSAL; A NAMED OTHER ONE DOES", () => {
  const html = text(withPanel(panel({ suggestions: stored() }),
    plan({ goals: [goal({ name: "Emergency fund" }), goal({ id: "g2", name: "Holiday" })] })));
  assert.match(html, /You have no buffer/, "a Goal called Emergency fund does not hide the emergency proposal");
  assert.doesNotMatch(html, /Spare surplus allows it/);
});

test("A SET THE VALIDATOR LEFT EMPTY SAYS WHY, with what was left out", () => {
  const html = text(withPanel(panel({ suggestions: stored({
    proposals: [], dropped: ["Holiday is already one of your Goals."],
  }) })));
  assert.match(html, /proposed nothing Khipu could check/);
  assert.match(html, /Left out: Holiday is already one of your Goals/);
});

test("THE PLAN AND ITS FOLDED TEXT ARE PLAIN: no fund-family brand, no raw risk key, no internal word", () => {
  const html = text(withPanel(panel({ suggestions: stored({
    proposals: [proposal({
      id: "idle-cash", kind: "idle-cash", name: "Invest idle cash", reason: "Cash earns little.",
      plan: {
        risk: "moderate", destination: "Trade Republic", classes: ["shares", "bonds", "cash"], unpriced: 0,
        split: [{ cls: "shares", percent: 60, amount: 6000 }, { cls: "bonds", percent: 30, amount: 3000 }, { cls: "cash", percent: 10, amount: 1000 }],
        holdings: [], concentration: [], summary: "Move €10,000 into your Trade Republic account.",
      },
    })],
  }) })));
  assert.match(html, /risk tolerance in your Profile \(Moderate\)/);
  assert.match(html, /similar to common ready-made fund splits/);
  assert.doesNotMatch(html, /LifeStrategy|Vanguard|\bmoderate\b/);
});

/* PRIVACY MODE (khipu-private#369): the populated fixture, read with privacy on. */
test("PRIVACY: every amount is behind <Money>", (t) => privacyContract(t, "/goals", () => draw(plan())));

test("PRIVACY: a stored suggestion set blurs the amounts its reasons, plan and holdings quote, and its cost stays readable", (t) => {
  /* THE MODEL'S OWN SENTENCES carry amounts — a basis, a reason, the idle-cash
     plan's summary and its split — and the badge beside the set prints what the
     call cost, which is the app's API bill and is exempted by name in the markup
     (`lib/privacy-exempt.ts`), not left out of the fixture. */
  privacyContract(t, "/goals", () => withPanel(panel({ suggestions: stored({
    proposals: [
      proposal({ basis: ["6 months of living costs (€18,000), less the €3,000 already set aside"], reason: "A buffer of €12,000 comes first." }),
      proposal({
        id: "idle-cash", kind: "idle-cash", name: "Invest idle cash", target: 10_000,
        plan: {
          risk: "moderate", destination: "Trade Republic", classes: ["shares", "cash"], unpriced: 0,
          split: [{ cls: "shares", percent: 90, amount: 9_000 }, { cls: "cash", percent: 10, amount: 1_000 }],
          holdings: [{ cls: "shares", name: "World fund", at: "Trade Republic", marketValue: 4_200 }],
          concentration: ["World fund is €4,200 of your €9,000 in shares."],
          summary: "Move €10,000 into your Trade Republic account.",
        },
      }),
    ],
  }) })));
});

test("PRIVACY: the pace, the reach and the notices blur their amounts, and so does an account left out", (t) => {
  /* THE CARD'S OTHER FIGURES, which the plain fixture withholds: a pace with a
     windfall and a standing transfer, a reach that names the goal it crowds out,
     the set's emergency-fund and where-it-breaks notices, and a funding account
     with no exchange rate, listed with its balance inside a joined sentence. */
  privacyContract(t, "/goals", () => draw(plan({
    goals: [goal({
      unconvertible: [{ name: "Offshore", currency: "USD", balance: 900 }, { name: "Spare", currency: "GBP", balance: 40 }],
      pace: {
        window: { from: "2026-02-24", to: "2026-08-24", months: 6 },
        total: 7_200, perMonth: 1_200,
        standing: { perMonth: 200, total: 1_200 },
        irregular: { total: 6_000, count: 1, largest: { date: "2026-06-15", amount: 6_000 } },
        lumpy: true, credits: 7, unconverted: 0,
      },
      reach: {
        status: "at-risk", needed: 500, available: 300, shortfall: 200,
        individually: true, behindEmergency: true,
        consumesAll: [{ id: "g2", name: "Holiday", needed: 150 }, { id: "g3", name: "Bike", needed: 80 }],
      },
    })],
    reach: {
      surplus: 1_000, left: 0, order: ["g1"], breaksFirst: "g1", jointlyImpossible: true,
      emergency: { gap: 12_000, perMonth: 1_000, taken: 700 },
    },
  })));
});
