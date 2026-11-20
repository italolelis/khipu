import assert from "node:assert/strict";
import { test } from "node:test";
import { onTheTableLine, verdict } from "@/lib/verdict";
import type { Signal, SignalReport } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   The verdict, against literal reports.

   PURE OVER A `SignalReport`, which is why this file can exist at all — no
   database, no clock, no scope. The four reports below are written out rather than
   fetched, so each assertion names the shape it is about instead of whatever the
   real database happens to hold today.

   THE CASE THAT MATTERS MOST IS THE EMPTY ONE. A report with no findings must
   produce a sentence, not `null`: "nothing is on the table" is a claim the report
   supports, and an absent verdict is a panel that looks broken. Deleting that
   branch has to turn a test red, which is asserted below rather than assumed.
--------------------------------------------------------------------------- */

const signal = (over: Partial<Signal> = {}): Signal => ({
  id: "idle-cash",
  domain: "cash",
  title: "Move idle cash",
  detail: "€90,000 sits at 0.0% while a money-market fund pays about 2.5%.",
  basedOn: ["Main €90,000 @ 0%", "benchmark 2.5%"],
  ...over,
});

const report = (over: Partial<SignalReport> = {}): SignalReport => ({
  worthMoney: [],
  worthAttention: [],
  totalOnTheTable: 0,
  currency: "EUR",
  ...over,
});

test("A MONETARY REPORT SPEAKS WITH ITS TOP FINDING'S OWN SENTENCE", () => {
  /* The detail is not rewritten, summarised or re-toned. `signals.ts` already
     writes one or two sentences per finding and formats the figures inside them
     with the app's own formatter — so a verdict that paraphrased would produce a
     second wording of one fact, and the two would drift. */
  const top = signal({ id: "idle-cash", annualValue: 2_250 });
  const second = signal({ id: "concentration", annualValue: 400, detail: "Second." });
  const v = verdict(report({
    worthMoney: [top, second], totalOnTheTable: 2_650,
  }));

  assert.equal(v.sentence, top.detail);
  assert.equal(v.from, "idle-cash", "the verdict did not use the report's ranking");
  assert.deepEqual(v.basedOn, top.basedOn);
  assert.equal(v.tone, "warn");
  assert.deepEqual(v.onTheTable, { amount: 2_650, currency: "EUR", findings: 2 });
});

test("MONEY OUTRANKS ATTENTION, because only one of the two can be ranked against a figure", () => {
  const attention = signal({ id: "runway", severity: "critical", detail: "Runway is short." });
  const monetary = signal({ id: "idle-cash", annualValue: 10 });
  const v = verdict(report({
    worthMoney: [monetary], worthAttention: [attention], totalOnTheTable: 10,
  }));

  /* A critical attention finding does NOT outrank a €10 monetary one, and that is
     deliberate rather than an oversight: `worthMoney` is ranked by annual value and
     `worthAttention` by severity, so the two orders are not comparable. Choosing
     between them by inventing a conversion is the "twelve amber badges is not
     advice" failure with better arithmetic. The report's arrangement decides. */
  assert.equal(v.from, "idle-cash");
});

test("AN ATTENTION-ONLY REPORT CARRIES NO MONEY LINE", () => {
  const v = verdict(report({
    worthAttention: [signal({ id: "runway", severity: "high", detail: "Runway is short." })],
  }));

  assert.equal(v.sentence, "Runway is short.");
  assert.equal(v.from, "runway");
  assert.equal(v.onTheTable, undefined,
    "printing €0 on the table beside a real concern reads as the concern being worthless");
  assert.equal(onTheTableLine(v), undefined);
});

test("AN EMPTY REPORT PRODUCES THE HONEST SENTENCE, NEVER `null`", () => {
  const v = verdict(report());

  assert.equal(typeof v.sentence, "string");
  assert.ok(v.sentence.length > 40, "an empty report deserves a sentence, not a word");
  assert.equal(v.tone, "pos", "nothing to act on is good news and must read as good news");
  assert.deepEqual(v.basedOn, []);
  assert.equal(v.from, undefined);
  assert.equal(v.onTheTable, undefined);

  /* THE BRANCH IS LOAD-BEARING, and this is the assertion that makes deleting it
     fail. Without it `topOf` returns undefined, `top.detail` throws, and the
     overview renders an error boundary instead of good news — which is the failure
     this ticket exists to prevent, arriving as a crash rather than a blank. */
  assert.notEqual(v.sentence, "", "the empty branch was removed");
  assert.match(v.sentence, /nothing/i);
});

test("A TOP FINDING WITH NO PROVENANCE STILL RENDERS", () => {
  /* `basedOn` is `string[]` and every signal in `signals.ts` fills it today — but
     the type permits empty and a finding that says something true without a figure
     beside it is better shown than dropped. What must not happen is a throw, or a
     provenance line rendered as an empty row of nothing. */
  const v = verdict(report({
    worthMoney: [signal({ basedOn: [], annualValue: 500 })], totalOnTheTable: 500,
  }));

  assert.deepEqual(v.basedOn, []);
  assert.equal(v.sentence.length > 0, true);
});

test("the destination comes from the finding, and is absent when the finding has none", () => {
  /* Reading the verdict and acting on it are one step apart — but only where the
     finding knows where to send you. An invented destination would be worse than
     none: the overview's own signal rows already navigate, and a verdict guessing
     at a route would sometimes disagree with the row it came from. */
  const withHref = verdict(report({
    worthMoney: [signal({ href: "/cashflow", annualValue: 1 })], totalOnTheTable: 1,
  }));
  assert.equal(withHref.href, "/cashflow");

  const without = verdict(report({
    worthMoney: [signal({ href: undefined, annualValue: 1 })], totalOnTheTable: 1,
  }));
  assert.equal(without.href, undefined);
});

test("the money line is formatted the way every other figure in the app is", () => {
  const v = verdict(report({
    worthMoney: [signal({ annualValue: 1 }), signal({ id: "b", annualValue: 1 })],
    totalOnTheTable: 2_650,
  }));
  const line = onTheTableLine(v)!;

  // The app's formatter, not a raw number — a figure quoted in a claim has to
  // match the tile it refers to.
  assert.match(line, /2,650|2\.650/);
  assert.match(line, /a year across 2 findings/);

  const one = verdict(report({
    worthMoney: [signal({ annualValue: 1 })], totalOnTheTable: 40,
  }));
  assert.match(onTheTableLine(one)!, /1 finding\b/, "singular, because one finding is not findings");
});
