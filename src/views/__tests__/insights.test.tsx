import assert from "node:assert/strict";
import { test } from "node:test";
import { element, heroOf, mockNavigation, pageContract, privacyContract, reading, render, text } from "./render";

mockNavigation("/insights");

const { Insights } = await import("@/views/Insights");
import { Advice } from "@/components/insights/Advice";
import { VerdictLine } from "@/components/insights/SignalRow";
import type { Signal, SignalReport } from "@/lib/signals";
import type { CachedAdvice } from "@/lib/ai/advice";

/* ---------------------------------------------------------------------------
   The one surface for findings, and the claims that came with them.

   MOST OF THIS FILE MOVED FROM `overview.test.tsx` UNCHANGED, which is the
   point: the rows are the same rows, ranked the same way, and the assertions
   that protected them on the old page protect them here. What moved with them
   is the argument each one encodes — the collapsed section's badge has to carry
   its total, a finding with no honest value must not appear under a heading
   promising one, and the plan must not print a finding twice.

   THE DEDUP IS THE ONE THAT HAD TO MOVE RATHER THAN BE COPIED. It existed
   because `Advice` and the ranked rows shared the overview; when they moved,
   they went on sharing a page, so the risk moved intact. Leaving the test
   behind would have left it asserting a property of a page that no longer has
   either half — green forever, guarding nothing.

   WHAT IS NEW HERE IS THE HERO, and it is the claim this route could most
   easily get wrong: the total is the sum of the MONETARY findings, so a report
   of pure concerns has a total of zero, and "€0 on the table" printed above a
   real concern reads as the concern being worthless. `verdict.ts` refuses to
   emit that line for exactly this reason; the hero has to make the same refusal
   in its own shape, which is `withheld`.
--------------------------------------------------------------------------- */

const signal = (over: Partial<Signal> = {}): Signal => ({
  id: "idle-cash", domain: "cash", title: "Cash earning nothing",
  detail: "€24,000 is sitting at 0.01% while the benchmark is 2.4%.",
  action: "Move it to a savings account", href: "/networth",
  annualValue: 570, basedOn: ["€24,000 liquid", "0.01% rate", "2.4% benchmark"],
  ...over,
});

const report = (over: Partial<SignalReport> = {}): SignalReport => ({
  worthMoney: [signal()], worthAttention: [], totalOnTheTable: 570, currency: "EUR",
  ...over,
});

const plan = (over: Partial<CachedAdvice> = {}) => ({
  advice: {
    headline: "You are saving well and holding too much cash.",
    actions: [{
      title: "Move €24,000 of idle cash", detail: "Into the savings account.",
      signals: ["idle-cash"],
    }],
    watchOut: [],
  },
  generatedAt: 1_787_000_000_000, model: "claude", costUsd: 0.01, stale: false,
  ...over,
} as unknown as CachedAdvice);

const draw = (opts: {
  report?: SignalReport; advice?: CachedAdvice | null;
  /* --- #161 --- */
  wrappedYears?: { year: number; wrapped: boolean }[];
  /* --- end #161 --- */
} = {}) => render(
  <Insights
    report={opts.report ?? report()}
    advice={opts.advice ?? null}
    aiConnected={false}
    wrappedYears={opts.wrappedYears}
  />,
);

test("THE PAGE CONTRACT: with money on the table, with only concerns, and with neither", () => {
  pageContract(draw(), "/insights");
  pageContract(
    draw({ report: report({ worthMoney: [], worthAttention: [signal()], totalOnTheTable: 0 }) }),
    "/insights, concerns only",
  );
  pageContract(
    draw({ report: report({ worthMoney: [], worthAttention: [], totalOnTheTable: 0 }) }),
    "/insights, nothing outstanding",
  );
});

test("THE HERO IS THE MONEY, and the note says how many findings make it up", () => {
  const html = draw({
    report: report({
      worthMoney: [
        signal({ id: "big", title: "Idle cash", annualValue: 570 }),
        signal({ id: "small", title: "Fee drag", annualValue: 120 }),
      ],
      worthAttention: [signal({ id: "stale", annualValue: undefined, severity: "high" })],
      totalOnTheTable: 690,
    }),
  });
  const hero = heroOf(html);
  const read = reading(html);

  assert.ok(hero, "no hero rendered");
  assert.match(hero.value, /690/);
  assert.match(read, /On the table/);
  assert.match(read, /a year across 2 findings/);
  assert.match(read, /1 more worth a look/);
});

test("A REPORT OF PURE CONCERNS WITHHOLDS THE FIGURE RATHER THAN PRINTING €0", () => {
  /* `totalOnTheTable` is the sum of the MONETARY findings, so a report with none
     has a total of zero. "€0 on the table" above a real concern reads as the
     concern being worthless — `verdict.ts` refuses to emit the line for that
     reason and the hero has to refuse in its own shape. */
  const hero = heroOf(draw({
    report: report({
      worthMoney: [],
      worthAttention: [signal({
        id: "stale", domain: "data", title: "Prices are three weeks old",
        annualValue: undefined, severity: "critical",
      })],
      totalOnTheTable: 0,
    }),
  }));

  assert.ok(hero, "no hero rendered");
  assert.ok(hero.withheld, "a report of pure concerns printed a figure");
  assert.match(hero.reason, /nothing found carries an honest annual value/);
  assert.match(hero.reason, /1 finding is\b/);
});

test("and an empty report is a finding rather than an absence of one", () => {
  /* THE ALL-CLEAR IS STATED, not left as a blank page. It reads differently
     here than on the overview: this page has no verdict line — see the note in
     the view — so the section carries the claim on its own. */
  const read = reading(draw({
    report: report({ worthMoney: [], worthAttention: [], totalOnTheTable: 0 }),
  }));

  assert.match(read, /Nothing outstanding/);
  assert.match(read, /Everything reconciles, the portfolio is priced, and no cash is sitting idle/);
});

test("THE VERDICT SENTENCE IS NOT REPEATED HERE, because it is the first row", () => {
  /* `verdict()` returns the top finding's own `detail`. On the overview that is
     the only claim on the page and it earns the slot. Here the same finding is
     rendered six lines below as row one, so printing it in the hero card said
     the same thing twice — three times counting the hero note, which is what
     the real database showed with a single monetary finding. */
  const html = draw();

  assert.equal(html.includes('data-slot="verdict"'), false,
    "the verdict is back, and it restates the row directly under it");
  const detail = "€24,000 is sitting at 0.01% while the benchmark is 2.4%.";
  const occurrences = reading(html).split(detail).length - 1;
  assert.equal(occurrences, 1, `the top finding's sentence appears ${occurrences} times`);
});

test("WORTH-MONEY FINDINGS CARRY THEIR TOTAL ON THE OUTSIDE OF THE SECTION", () => {
  /* The badge is what makes the section worth having: it reads "Worth money ·
     €690 a year", which is a fact. Without it, it is a box with a title. */
  const read = reading(draw({
    report: report({
      worthMoney: [
        signal({ id: "big", title: "Idle cash", detail: "Big one.", annualValue: 570 }),
        signal({ id: "small", title: "Fee drag", detail: "Small one.", annualValue: 120 }),
      ],
      worthAttention: [], totalOnTheTable: 690,
    }),
  }));

  assert.match(read, /Worth money/);
  assert.match(read, /€690\s*a year/);
});

test("A ROW IS A COMPLETE CLAIM WITH ITS NUMBER IN IT, and the reasoning folds", () => {
  /* THE FIRST VERSION OF THIS PAGE HID `detail` ENTIRELY and the rows it left
     said "Cash earning nothing" — a label, not a finding. It won the word
     budget and lost the reason anyone would read the list: what makes a ranked
     findings page worth having is that each row states its case, with the
     figure, before you click anything.

     SO THE SPLIT IS BY SENTENCE, NOT BY VISIBILITY. `signals.ts` writes
     `detail` as "what is true and why it matters"; the first sentence is
     reliably the what, and it carries the number. The rest folds. That is
     NN/g's truncated pyramid — the claim plus necessary caveats, everything
     else behind a follow-up — applied inside a sentence pair rather than to a
     whole panel. */
  const read = reading(draw({
    report: report({
      worthMoney: [signal({
        detail: "€24,000 is sitting at 0.01% while the benchmark is 2.4%. "
          + "That is €570 a year given up for no additional risk.",
      })],
    }),
  }));

  assert.match(read, /Cash earning nothing/, "the row has lost its title");
  assert.match(read, /€24,000 is sitting at 0\.01%/,
    "the row states no claim — this is the version that shipped as a label");
  assert.doesNotMatch(read, /given up for no additional risk/,
    "the second sentence is on the shut row, which is how eight findings become eight paragraphs");
});

test("A FINDING WITH NO HONEST VALUE IS RANKED BY HOW MUCH IT MATTERS, in its own section", () => {
  /* Nothing appears under "Worth money" without a figure that can be checked —
     anything that cannot be valued honestly is below instead. */
  const read = reading(draw({
    report: report({
      worthMoney: [],
      worthAttention: [signal({
        id: "stale", domain: "data", title: "Prices are three weeks old",
        detail: "The feed has not run since 8 August.", annualValue: undefined,
        severity: "critical", basedOn: ["last sync 2026-08-08"],
      })],
      totalOnTheTable: 0,
    }),
  }));

  assert.match(read, /Worth a look/);
  assert.doesNotMatch(read, /Worth money/,
    "a finding with no figure must not appear under a heading that promises one");
});

test("A FINDING THE PLAN ALREADY COVERS COLLAPSES TO ONE LINE INSTEAD OF BEING PRINTED TWICE", () => {
  /* The first version of the overview printed the model's plan and then the same
     findings underneath as full cards: "Move the idle cash" as action
     two, then "Cash earning nothing" as its own panel. Saying a thing twice makes
     the reader trust it less. Both halves live here now, so the risk does too.
     The action carries the ids it was built from, so this is a fact rather than a
     guess at overlap. */
  const read = reading(draw({ advice: plan() }));

  assert.match(read, /1 finding is already covered by the plan above and not repeated here/);
  assert.doesNotMatch(read, /Worth money/);
});

test("and a stale plan covers nothing, because its actions were written against figures that have moved", () => {
  const read = reading(draw({ advice: plan({ stale: true }) }));

  assert.match(read, /Worth money/);
  assert.doesNotMatch(read, /already covered by the plan/);
});

test("THE HERO DOES NOT SHRINK WHEN THE PLAN SPEAKS FOR A FINDING", () => {
  /* A finding the plan covers is still money on the table — it has been
     explained, not collected. A headline that fell when a model ran would be the
     app disagreeing with itself about what is owed, and it would fall further
     every time the reader pressed Rethink. Only the LIST drops what is covered. */
  const html = draw({ advice: plan() });
  const hero = heroOf(html);

  assert.ok(hero, "no hero rendered");
  assert.match(hero.value, /570/);
  assert.match(reading(html), /a year across 1 finding/);
});

test("A READER WITH MANY FINDINGS DOES NOT GET A WALL OF PROSE", () => {
  /* THE BROWSER MEASURES ONE DATABASE AND IT IS THE QUIET ONE. `/insights`
     reads 62 words above the fold against a real database because that report
     has a single monetary finding. A reader with six gets six claims, and the
     word budget is the guard that would notice — on their machine, not in CI.
     `AGENTS.md` names the shape: "a surface with no page size has no length —
     it has your data's length".

     SO THE WORST CASE IS ASSERTED HERE, where the report is a fixture. This
     counts the whole rendered page rather than the fold, so it is a cruder
     number than `WORD_BUDGET` and deliberately looser — what it catches is the
     regression that matters, which is a row growing from a claim back into a
     paragraph, or the open-row bound quietly going away. */
  const many = Array.from({ length: 12 }, (_, i) => signal({
    id: `s${i}`, title: `Finding ${i}`, annualValue: 500 - i,
    detail: `Sentence one about finding ${i} and what it is worth. `
      + "Sentence two explaining the reasoning at some length, which belongs behind the chevron.",
  }));
  const read = reading(draw({ report: report({ worthMoney: many, totalOnTheTable: 5_000 }) }));

  const shown = read.split(/\s+/).filter(Boolean).length;
  assert.ok(shown < 260,
    `the page renders ${shown} words with twelve findings — a row has grown back into a paragraph`);

  /* And the bound is doing its work: the twelfth finding is behind "N more". */
  assert.match(read, /6 more/, "the open-row bound is gone, so the list is now the data's length");
  assert.doesNotMatch(read, /Sentence two explaining/,
    "a shut row is carrying its reasoning");
});

test("THE PAGE SAYS WHICH HALF OF IT A MODEL WROTE", () => {
  /* `Rethink` lives in the plan's header and rewrites every word a model wrote
     here — the plan and the holdings read, one call since they were folded.
     It does not touch the findings, which are recomputed on every visit.

     A READER CANNOT INFER THAT FROM THE LAYOUT, and the button's placement
     actively argues the other way: it sits inside one section of three. Left
     unsaid, the honest reading of a five-day-old timestamp on one block is
     that the whole page might be five days old. */
  const read = reading(draw({ advice: plan() }));

  assert.match(read, /recomputed from your data every time you open this page/);
  assert.match(read, /Rethink/, "the page names the control whose scope it is describing");
});

test("and it says nothing of the sort when there is nothing to describe", () => {
  /* An all-clear page has no findings and no plan, so a sentence about which of
     them is live is a caveat qualifying nothing. */
  const read = reading(draw({
    report: report({ worthMoney: [], worthAttention: [], totalOnTheTable: 0 }),
  }));

  assert.doesNotMatch(read, /recomputed from your data/);
});

test("A SHUT PLAN SHOWS ITS HEADLINE, not a model name and a timestamp", () => {
  /* THIS IS THE SLAB THE FIRST VERSION SHIPPED. Shut, the section rendered a
     title, a count, "5d ago · claude-opus-4.5" and a button — the reader had
     arrived at the one surface built to answer "what should I do" and been
     shown the metadata of the answer.

     `Section` DROPS `description` WHEN SHUT, deliberately: prose about a
     section is worth nothing to someone who has not opened it. The headline is
     not that kind of prose — it is the answer — so it goes in `summary`, the
     slot that survives closing. */
  const read = reading(draw({ advice: plan() }));

  assert.match(read, /You are saving well and holding too much cash/,
    "the shut plan shows no headline — this is the grey-slab version");
});

test("and a stale plan leads with the caveat instead, never both", () => {
  /* A stale headline describes figures that have moved. Leading with it would
     be the page stating something it has just been told is out of date, and
     stacking both on a shut header is the slab again with more words. */
  const read = reading(draw({ advice: plan({ stale: true }) }));

  assert.match(read, /Your figures have changed since this was written/);
  assert.doesNotMatch(read, /You are saving well and holding too much cash/,
    "a stale plan is leading with a sentence it has just disclaimed");
});

/* ---------------------------------------------------------------------------
   THE THREE AREAS A FINDING CAN BELONG TO, drawn from literals.

   A literal finding is handed in, as `goal-signal.test.ts` hands a plan: the
   claim is that the page can DRAW each area, so an engine for a further area
   changes no rendering code. The icon is read
   back from the markup rather than imported from `domain.ts`, because a test that
   asked the map what the map said would pass for any map.

   THE LABEL IS THE ICON'S ACCESSIBLE NAME, not visible text — no row prints its
   area in words today and the word budget is not spent on it.
--------------------------------------------------------------------------- */

const NEW_AREAS = [
  { domain: "property", label: "Property" },
  { domain: "retirement", label: "Retirement" },
  { domain: "equity", label: "Equity" },
] as const;

const OLD_AREAS = ["cash", "portfolio", "tax", "income", "commitments", "data"] as const;

/** The mark a row draws and the name it gives it, as a reader or a screen reader meets them. */
const markOf = (domain: Signal["domain"]) => {
  const html = draw({
    report: report({
      worthMoney: [],
      worthAttention: [signal({ id: `${domain}-x`, domain, annualValue: undefined, severity: "high" })],
      totalOnTheTable: 0,
    }),
  });
  const svg = html.match(/<svg[^>]*role="img"[^>]*>/)?.[0] ?? "";
  return {
    icon: svg.match(/lucide-[a-z0-9-]+/)?.[0],
    name: svg.match(/aria-label="([^"]*)"/)?.[1],
  };
};

test("A FINDING FROM EACH NEW AREA IS DRAWN WITH ITS OWN ICON, NAMED FOR ITS AREA", () => {
  const taken = new Set(OLD_AREAS.map((d) => markOf(d).icon));
  assert.equal(taken.has(undefined), false, "an existing area's row lost its icon");

  for (const { domain, label } of NEW_AREAS) {
    const mark = markOf(domain);
    assert.equal(mark.name, label, `${domain} is not named for its area`);
    assert.ok(mark.icon, `${domain} drew no icon`);
    assert.equal(taken.has(mark.icon), false, `${domain} reuses ${mark.icon}, so a reader cannot tell the areas apart`);
    taken.add(mark.icon);
  }
});

test("EVERY AREA'S ROW NAMES ITS ICON, not only the new ones", () => {
  for (const domain of OLD_AREAS) {
    assert.match(markOf(domain).name ?? "", /\w/, `${domain} has an unnamed icon`);
  }
});

test("a finding from a new area still ranks under the heading its severity earns", () => {
  const read = reading(draw({
    report: report({
      worthMoney: [],
      worthAttention: NEW_AREAS.map(({ domain }) => signal({
        id: `${domain}-x`, domain, title: `A ${domain} finding`, annualValue: undefined, severity: "medium",
      })),
      totalOnTheTable: 0,
    }),
  }));

  assert.match(read, /Worth a look/);
  assert.doesNotMatch(read, /Worth money/);
  for (const { domain } of NEW_AREAS) assert.match(read, new RegExp(`A ${domain} finding`));
});

/* PRIVACY MODE (khipu-private#369): the populated fixture, read with privacy on. */
test("PRIVACY: every amount is behind <Money>", (t) => privacyContract(t, "/insights", () => draw()));

test("PRIVACY: the plan's own prose blurs the amounts a model wrote into it", (t) => {
  /* THE PAGE SHUTS THE PLAN, so the page-level draw above never reaches it: its
     headline shows in the group's summary, and every other field is inside a
     section that is not open. `Advice` is drawn on its own with an amount in each
     field a model writes, the holdings review (a native <details>, so in the
     markup whether open or not) included. */
  const withAmount = (what: string) => `${what} €1,234 of it, by 2026-10-29.`;
  const cached = {
    advice: {
      headline: withAmount("Headline"),
      actions: [{
        title: withAmount("Title"), why: withAmount("Why"), how: withAmount("How"),
        impact: "about €570 a year", effort: "minutes", horizon: "now", signals: [],
      }],
      watchOut: [withAmount("Watch")],
      portfolio: {
        assessment: withAmount("Assessment"),
        findings: [{
          title: withAmount("Finding"), severity: "notable", observation: withAmount("Observed"),
          implication: withAmount("Implied"), suggestion: withAmount("Suggested"),
          basedOn: ["€1,234 in one fund", "2.4% yield"],
        }],
        dataGaps: [withAmount("Gap")],
      },
    },
    verdicts: [{ ok: false, reason: withAmount("Ungrounded") }],
    /* A REAL COST, so the footer's "$0.0123" is on the page the check reads. It is
       exempt by name (`ai-spend`), never by leaving it out of the fixture. */
    generatedAt: 1_787_000_000_000, model: "claude", costUsd: 0.0123, stale: false,
  } as unknown as CachedAdvice;
  privacyContract(t, "/insights", () => render(<Advice cached={cached} error={null} />));
  privacyContract(t, "/insights", () => draw({ advice: cached }));
});

test("PRIVACY: the verdict line blurs the amounts in its sentence, its money line and its provenance", (t) => {
  privacyContract(t, "/insights", () => render(
    <VerdictLine
      to="self"
      v={{
        sentence: "Move €24,000 of idle cash.", basedOn: ["Main €90,000 @ 0%", "benchmark 2.5%"],
        onTheTable: { amount: 570, currency: "EUR", findings: 1 }, tone: "warn",
      }}
    />,
  ));
});

/* --- #161 --- */
/* WRAPPED'S LISTING (#161): each open year, so last year's story can be opened again.
   Which years are open is the service's (`wrapped-release.test.ts`); drawn here is
   one row per year, newest first, each a link to its story, saying wrapped or not. */
const wrappedList = (html: string) => element(html, 'data-slot="wrapped-years"');

test("WRAPPED: each open year is a row linking to its story, newest first", () => {
  const html = draw({ wrappedYears: [{ year: 2027, wrapped: false }, { year: 2026, wrapped: true }] });
  const list = wrappedList(html);
  assert.ok(list, "the years are listed");
  const hrefs = [...list.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs, ["/insights/wrapped/2027", "/insights/wrapped/2026"]);
  assert.match(text(list), /2027.*Ready to wrap.*2026.*Wrapped/);
  pageContract(html, "/insights with Wrapped years");
});

test("WRAPPED: before any year opens there is no group at all", () => {
  assert.equal(wrappedList(draw()), null);
  assert.equal(wrappedList(draw({ wrappedYears: [] })), null);
  assert.doesNotMatch(text(draw()), /Wrapped/);
});
/* --- end #161 --- */
