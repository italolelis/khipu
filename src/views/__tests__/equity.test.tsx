import assert from "node:assert/strict";
import { test } from "node:test";
import { atReading, count, FORBIDDEN, heroOf, mockNavigation, pageContract, privacyContract, render, text } from "./render";

mockNavigation("/equity");

const { Equity } = await import("@/views/Equity");
const { DateFormatProvider } = await import("@/components/ui/date-text");
const { CurveBars } = await import("@/components/equity/CurveBars");
const { TrancheDialog } = await import("@/components/equity/TrancheDialog");
const { LiquidationDialog } = await import("@/components/equity/LiquidationDialog");
const { scenarioOf } = await import("@/lib/equity");
const { EquityEmployers } = await import("@/views/EquityEmployers");
const { EQUITY_VIEWS: ALL_EQUITY_VIEWS } = await import("@/lib/navigation");
/* ONLY GRANTS IS THIS VIEW. Employers is its own route since ADR-0030 and has its
   own view and its own tests at the foot of this file; the old loops over both
   readings rendered the Grants view twice and called one of them Employers. */
const EQUITY_VIEWS = ALL_EQUITY_VIEWS.filter((v) => v.key === "grants");
import type { Assumption, Grant } from "@/lib/equity";
import type { EmployerRow } from "@/lib/equity-records";
import type { EquityPresentation } from "@/lib/equity-present";

/* ---------------------------------------------------------------------------
   What the Equity section renders before anything has been recorded.

   THE DEFECT THIS FILE PINS was found by the browser suite on its first honest
   run in two weeks, and it is the plainest kind: on a fresh install the reading
   a reader lands on was a hero, a blurb, and then nothing. The invitation to
   record something was behind `employers.length > 0 &&`, which is false exactly
   when a reader most needs it.

   THE CODE'S ARGUMENT WAS RIGHT AND ITS CONDITION WAS WRONG. One "nothing here"
   block rather than three is correct — with no employer there is nothing to
   record a grant against, so the invitation belongs on Employers. What was
   missing is that the default reading has to SAY so instead of rendering false.

   AND IT COST ELEVEN MINUTES TO FIND. The claim is "a section with nothing in it
   says something", which is a claim about markup — no viewport, no build, no
   database. Here it is milliseconds.
--------------------------------------------------------------------------- */

/**
 * A section with nothing in it, spelled out in full.
 *
 * EVERY FIELD, RATHER THAN A CAST THROUGH `unknown`. A partial fixture compiles
 * and then fails at render on whichever field it forgot, which reads as a bug in
 * the view. Written out, the type is the thing that tells you when the view
 * grows a prop this case has to answer for.
 */
const empty: EquityPresentation & {
  asOf: string;
} = {
  baseCurrency: "EUR",
  employers: [],
  grants: [],
  rows: [],
  total: null,
  priced: 0,
  withheld: 0,
  withheldReason: null,
  totalIfYouStay: null,
  curve: [],
  curveExcluded: [],
  curveIfYouStay: null,
  only: null,
  onlyName: null,
  byEmployer: [],
  candidates: [],
  unconvertible: [],
  realised: { total: null, count: 0, traced: 0, unconvertible: [] },
  owed: { total: null, count: 0, nextOn: null },
  withheldTax: null,
  asOf: "2026-08-29",
};

/* ---------------------------------------------------------------------------
   And the same section with one priced grant in it.

   PORTED FROM THREE BROWSER TESTS THAT COULD ONLY RUN ON SOMEBODY'S OWN
   FINANCES. "The hero is a Scenario value or a stated nothing" read the hero and
   branched on whatever the database held; "the word 'value' never appears without
   'Scenario'" swept `?view=grants`, `?view=vesting` and `?view=scenario` — two of
   which no longer name a reading, so the tab strip refused them and the sweep
   checked the Grants reading three times. Both claims are about a rendered string
   and both are now asserted in the two states that matter, chosen rather than
   found.

   THE SCENARIO COMES FROM `scenarioOf`, the function the page's own figures come
   from, so the fixture cannot agree with itself about a number the app computes
   differently.
--------------------------------------------------------------------------- */

const ASOF = "2026-08-29";

const assumption: Assumption = {
  sharePrice: 12.5, currency: "EUR", on: "2026-03-31", source: "round",
  fullyDilutedShares: 20_000_000,
};

const grant: Grant = {
  id: 1, employerId: 1, employer: "Acme GmbH", kind: "vsop",
  units: 4_000, grantedOn: "2023-07-01", currency: "EUR",
  strike: null, hurdle: null, note: null, leftOn: null,
  vesting: { start: "2023-07-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 1 },
  state: "live", stateReason: null, liquidations: [], stated: [],
};

const acme: EmployerRow = {
  id: 1, name: "Acme GmbH", where: "Berlin", note: null, grants: 1,
  leftOn: null, website: "acme.example",
  price: {
    sharePrice: 12.5, valuation: null, fullyDilutedShares: 20_000_000,
    currency: "EUR", on: "2026-03-31", source: "round",
  },
  assumption,
  news: { watching: false, checkedAt: null, events: [] },
};

const scenario = scenarioOf(grant, assumption, ASOF);

const priced: typeof empty = {
  ...empty,
  employers: [acme],
  grants: [grant],
  rows: [{ grant, scenario, baseValue: scenario.value, baseIfYouStay: scenario.ifYouStay }],
  total: scenario.value,
  priced: 1,
  totalIfYouStay: scenario.ifYouStay,
  byEmployer: [{
    id: 1, name: "Acme GmbH", website: "acme.example",
    total: scenario.value, withheld: null, grants: 1, settled: false,
  }],
  curve: [{ on: "2026-07-01", units: 3_083, value: 38_537, landed: true }],
  curveIfYouStay: scenario.ifYouStay,
};

test("THE HERO IS A SCENARIO VALUE OR A STATED NOTHING, never a bare euro figure", () => {
  /* Exactly two allowed shapes, and the third — a euro figure labelled "Equity" —
     would mean the section had quietly started answering the question it exists
     to qualify. A euro figure is allowed under that one label and nowhere else,
     and only with the unit count and the guess it rests on beside it. */
  const html = render(<Equity data={priced} currencies={[]} />);
  const hero = heroOf(html);
  assert.ok(hero);
  const read = text(html);

  assert.match(read, /Scenario value/);
  assert.match(hero.value, /€/);
  assert.match(read, /vested units/, "a Scenario value with no unit count beside it");
  assert.match(read, /IF a share were worth €12\.50/);
  assert.match(read, /Nothing here is part of net worth/);
});

test("with nothing recorded the hero says 0, as Employers does, and is not labelled with the word Scenario", () => {
  /* The value of no grants is a figure the app knows. A dash here read as "missing" beside
     Employers' "0" for the same state (AGENTS: a count of nothing is 0, not a dash). */
  const html = render(<Equity data={empty} currencies={[]} />);
  const hero = heroOf(html);
  assert.ok(hero);

  assert.ok(!hero.withheld, "nothing recorded is not a withheld figure");
  assert.match(hero.value, /€\s*0/);
  assert.match(text(html), /none recorded yet · nothing here is part of net worth/);
  assert.doesNotMatch(text(html), /Scenario value/);
});

test("THE WORD 'value' NEVER APPEARS WITHOUT 'Scenario' IN FRONT OF IT, on either reading", () => {
  /* The failure mode of this section is not a wrong number — it is a reader who
     screenshots a figure and starts thinking of it as money. "Value" is what the
     rest of this app calls a figure a provider produced.

     EVERY READING AND BOTH STATES. The reading draws its headings, its callouts
     and its empty state either way, so the word can arrive on any of them; the
     browser sweep could only ever see the state its database was in. */
  for (const data of [priced, empty]) {
    for (const v of EQUITY_VIEWS) {
      atReading(`view=${v.key}`);
      const read = text(render(<Equity data={data} currencies={[]} />)).replace(/\s+/g, " ");
      const offenders = [...read.matchAll(/values?\b/gi)]
        .filter((m) => !/\bscenario$/i.test(read.slice(0, m.index).trimEnd()))
        .map((m) => `…${read.slice(Math.max(0, m.index - 30), m.index + 10)}…`);

      assert.deepEqual(offenders, [],
        `"value" appeared without "Scenario" on ?view=${v.key}`);
    }
  }
  atReading("");
});

test("THE PAGE CONTRACT ON EVERY READING, priced and empty", () => {
  for (const v of EQUITY_VIEWS) {
    atReading(`view=${v.key}`);
    pageContract(render(<Equity data={priced} currencies={[]} />), `/equity?view=${v.key}`);
    pageContract(render(<Equity data={empty} currencies={[]} />), `/equity?view=${v.key}, nothing recorded`);
  }
  atReading("");
});

test("a hand-edited ?view= lands on a reading rather than on a page with no body", () => {
  /* The same rule Portfolio applies: `tabActive` validates rather than trusts.
     `?view=vesting` and `?view=scenario` were readings once and are columns in one
     table now — two entries in `smoke.spec.ts`'s page list still name them, and
     what they actually load is Grants. */
  atReading("view=vesting");
  const html = render(<Equity data={priced} currencies={[]} />);
  atReading("");

  pageContract(html, "/equity?view=vesting");
  assert.match(text(html), /Every grant on file/);
});

test("A FRESH SECTION SAYS SOMETHING, rather than a heading over nothing", () => {
  const html = text(render(<Equity data={empty} currencies={[]} />));

  assert.match(html, /Nothing here yet/);
  assert.match(html, /Employers/, "and it names where the first step is");
});

test("it still keeps the page contract with nothing recorded", () => {
  const html = render(<Equity data={empty} currencies={[]} />);

  pageContract(html, "/equity, nothing recorded");
  assert.equal(count(html, "h1"), 1);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("NOTHING RECORDED IS €0 ON THE HERO, AND A GRANT THAT CANNOT BE PRICED IS STILL WITHHELD", () => {
  /* No grants: the value of none is known to be 0, the same state Employers prints as "0".
     A grant that exists but has no price is different: €0 there would say its equity is
     worthless, so it stays withheld, with the reason. */
  const none = text(render(<Equity data={empty} currencies={[]} />));
  assert.match(none, /€0/);
  assert.match(none, /none recorded yet/i);

  const unpriced = text(render(<Equity data={{ ...empty, grants: [grant], rows: [] }} currencies={[]} />));
  assert.doesNotMatch(unpriced, /€0/);
});

test("and it says it is outside net worth, before any grant exists", () => {
  /* The misreading forms hardest on an empty section — a reader who screenshots
     a figure from here is the failure the whole section is written around. */
  const html = text(render(<Equity data={empty} currencies={[]} />));

  assert.match(html, /not part of net worth|Nothing here is part of net worth/i);
});

/* PRIVACY MODE (khipu-private#369): every reading, each its own test, so a failure names
   the reading. */
for (const v of EQUITY_VIEWS) {
  test(`PRIVACY: every amount on ?view=${v.key} is behind <Money>`, (t) =>
    privacyContract(t, `/equity?view=${v.key}`, () => {
      atReading(`view=${v.key}`);
      try { return render(<Equity data={priced} currencies={[]} />); } finally { atReading(""); }
    }));
}

/* ---------------------------------------------------------------------------
   THE EMPLOYERS TAB, its own route with its own figure (ADR-0030).
--------------------------------------------------------------------------- */

test("EMPLOYERS LEADS WITH ITS OWN FIGURE, a count, and keeps the page contract", () => {
  for (const [label, employers] of [["priced", [acme]], ["nothing recorded", []]] as const) {
    const html = render(<EquityEmployers employers={[...employers]} currencies={[]} />);
    pageContract(html, `/equity/employers, ${label}`);
    const hero = heroOf(html);
    assert.ok(hero);
    assert.equal(hero.value, String(employers.length));
    assert.doesNotMatch(html, FORBIDDEN);
  }
});

test("the Employers hero says how many companies have a share price, and that it is outside net worth", () => {
  const read = text(render(<EquityEmployers employers={[acme]} currencies={[]} />));
  assert.match(read, /1 with a share price on file/);
  assert.match(read, /part of net worth/);
});

test("an empty Employers tab says something and offers the first step", () => {
  const read = text(render(<EquityEmployers employers={[]} currencies={[]} />));
  assert.match(read, /none recorded yet/);
  assert.match(read, /Nothing here yet/);
  assert.match(read, /Add employer/);
});

test("PRIVACY: every amount on the Employers tab is behind <Money>", (t) =>
  privacyContract(t, "/equity/employers", () =>
    render(<EquityEmployers employers={[acme]} currencies={[]} />)));

/* THE READER'S DATE FORMAT, in notes, tooltips, labels and options (#35). The
   browser sweep never opens a dialog, so it cannot see most of these. */
const dotted = (node: React.ReactNode) =>
  render(<DateFormatProvider value="dmy-dot">{node}</DateFormatProvider>);

test("DATE FORMAT: the next payout due is written the reader's way", () => {
  const html = dotted(<Equity data={{ ...priced, owed: { total: 900, count: 1, nextOn: "2027-03-30" } }} currencies={[]} />);

  assert.match(text(html).replace(/\s+/g, " "), /next due 30\.03\.2027 · gross, before tax/);
});

test("DATE FORMAT: a vesting bar's tooltip is written the reader's way", () => {
  const html = dotted(
    <CurveBars points={[{ on: "2026-07-01", units: 3_083, value: 38_537, landed: true }]} currency="EUR">
      caption
    </CurveBars>,
  );

  assert.match(html, /title="01\.07\.2026 · 3,083 units/);
});

test("DATE FORMAT: the tranche remover is named with the reader's date", () => {
  const html = dotted(
    <TrancheDialog
      grant={{ ...grant, vesting: null, stated: [{ vestsOn: "2027-03-30", units: 500 }] }}
      onClose={() => {}} onSaved={() => {}}
    />,
  );

  assert.match(html, /aria-label="Remove the tranche vesting on 30\.03\.2027"/);
});

test("DATE FORMAT: the payout remover and the deposits offered carry the reader's date", () => {
  const html = dotted(
    <LiquidationDialog
      grant={{ ...grant, liquidations: [{
        id: 1, units: 100, receivedOn: "2026-02-15", dueOn: null,
        amount: 900, gross: null, currency: "EUR", transactionId: null, note: null,
      }] }}
      assumption={assumption} asOf={ASOF} currencies={[]}
      candidates={[{ id: 7, date: "2026-02-16", amount: 900, currency: "EUR", description: "Acme payout" }]}
      onClose={() => {}} onSaved={() => {}}
    />,
  );

  assert.match(html, /aria-label="Remove the payout dated 15\.02\.2026"/);
  assert.match(text(html).replace(/\s+/g, " "), /16\.02\.2026 ·/);
});
