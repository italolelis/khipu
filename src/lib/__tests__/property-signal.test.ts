import assert from "node:assert/strict";
import { test } from "node:test";
import {
  propertySignals, type LoanSignalInput, type PropertySignalInput,
} from "@/lib/property/signal";
import { rankSignals, type Signal } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   Property, on the overview: money already late, a fixed rate ending, a large
   instalment ahead.

   WHAT THIS GUARDS IS SILENCE AS MUCH AS SPEECH. Each finding is worth attention
   and none of them has an honest annual euro value, so the cases are which
   properties speak, how loudly, that one property is one finding however many
   bills it holds, that a figure is stated in the currency it was recorded in,
   and that the total on the table never notices any of it. All figures invented.
--------------------------------------------------------------------------- */

const ASOF = "2026-06-15";

const property = (over: Partial<PropertySignalInput> = {}): PropertySignalInput => ({
  id: 1, name: "Flat", status: "held", currency: "EUR",
  overdueCosts: [], instalments: [], loans: [], ...over,
});
const lateCost = (id: number, dueOn: string, daysOverdue: number, amount = 500, currency = "EUR") =>
  ({ id, kind: "notary", dueOn, amount, currency, daysOverdue });
const instalment = (
  id: number, dueOn: string, baseAmount: number,
  over: Partial<PropertySignalInput["instalments"][number]> = {},
): PropertySignalInput["instalments"][number] => ({
  id, kind: "instalment", dueOn, baseAmount, currency: "EUR", indexed: false, indexCode: null,
  state: dueOn < ASOF ? "overdue" : "due", ...over,
});
const loan = (over: Partial<LoanSignalInput> = {}): LoanSignalInput => ({
  id: 7, name: "Mortgage", currency: "EUR", fixedUntil: null, balanceAtFixedEnd: undefined, dayCount: null, ...over,
});
const signals = (ps: PropertySignalInput[], otherLoans: LoanSignalInput[] = []) =>
  propertySignals(ps, ASOF, otherLoans);

/** No title or detail ever carries a hole where a figure should be. */
function assertNoHoles(out: Signal[]) {
  for (const s of out) for (const text of [s.title, s.detail, s.action ?? "", ...s.basedOn]) {
    assert.doesNotMatch(text, /NaN|undefined|Infinity|null/, `${s.id}: ${text}`);
  }
}

/* ------------------------------ money already late ----------------------- */

test("a property with nothing overdue produces nothing", () => {
  assert.deepEqual(signals([property()]), []);
  assert.deepEqual(signals([property({
    overdueCosts: [], instalments: [instalment(1, "2026-07-01", 900, { state: "due" })],
  })]), []);
});

test("an overdue cost is one critical finding naming the oldest and what is owed", () => {
  const [s, ...rest] = signals([property({
    overdueCosts: [lateCost(1, "2026-06-05", 10, 1250)],
  })]);
  assert.equal(rest.length, 0);
  assert.equal(s!.id, "property-1-overdue");
  assert.equal(s!.domain, "property");
  assert.equal(s!.severity, "critical");
  assert.equal(s!.href, "/property/1");
  assert.match(s!.detail, /10 days/);
  assert.match(s!.detail, /€1,250\b(?!\.)/);
  assert.ok(s!.basedOn.some((x) => x.includes("2026-06-05")));
  assertNoHoles([s!]);
});

test("several overdue bills on one property are still one finding, counting them all", () => {
  const out = signals([property({
    overdueCosts: [lateCost(1, "2026-06-05", 10, 1000), lateCost(2, "2026-05-01", 45, 200)],
    instalments: [instalment(9, "2026-06-01", 800)],
  })]);
  assert.equal(out.length, 1);
  assert.match(out[0]!.title, /3 /, "all three are counted");
  assert.match(out[0]!.detail, /45 days/, "and the oldest of them is the one named");
  assert.match(out[0]!.detail, /€2,000\b(?!\.)/, "owed is the sum, in the one currency they share");
});

test("an overdue instalment alone speaks, aged from the as-of day", () => {
  const out = signals([property({ instalments: [instalment(4, "2026-06-05", 3000)] })]);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.severity, "critical");
  assert.match(out[0]!.detail, /10 days/);
});

test("money due today is not late: only a due date strictly before the as-of day counts", () => {
  assert.deepEqual(signals([property({ overdueCosts: [lateCost(1, ASOF, 0)] })]), [], "a cost due today");
  assert.deepEqual(signals([property({
    instalments: [instalment(4, ASOF, 3000, { state: "overdue" })],
  })]), [], "an instalment due today");
  const [s] = signals([property({ overdueCosts: [lateCost(1, "2026-06-14", 1)] })]);
  assert.equal(s!.severity, "critical", "due yesterday is late");
  assert.match(s!.detail, /1 day overdue/);
  /* Today's bill beside yesterday's is not counted, nor does it add to what is owed. */
  const [both] = signals([property({
    overdueCosts: [lateCost(1, "2026-06-14", 1, 100), lateCost(2, ASOF, 0, 900)],
  })]);
  assert.match(both!.title, /1 payment\b/);
  assert.match(both!.detail, /€100\b(?!\.)/);
  assert.doesNotMatch(both!.detail, /1,000/);
});

test("amounts in different currencies are listed, never added", () => {
  const [s] = signals([property({
    overdueCosts: [lateCost(1, "2026-06-05", 10, 100, "EUR"), lateCost(2, "2026-06-01", 14, 250, "CHF")],
  })]);
  assert.match(s!.detail, /€100\b(?!\.)/);
  assert.match(s!.detail, /CHF\s?250\b(?!\.)/);
  assert.doesNotMatch(s!.detail, /350/);
});

test("a sold property produces nothing, whatever it still carries", () => {
  assert.deepEqual(signals([property({
    status: "sold", overdueCosts: [lateCost(1, "2026-06-05", 10)],
    instalments: [instalment(4, "2026-06-05", 3000)],
    loans: [loan({ fixedUntil: "2026-09-01", balanceAtFixedEnd: 100_000 })],
  })]), []);
});

/* ------------------------------- the ranking ----------------------------- */

test("no property finding carries an annual value, and the total on the table does not move", () => {
  const money: Signal = {
    id: "idle-cash", domain: "cash", title: "t", detail: "d", annualValue: 120, basedOn: ["x"],
  };
  const out = signals([property({ overdueCosts: [lateCost(1, "2026-06-05", 10)] })]);
  assert.ok(out.length > 0);
  for (const s of out) assert.equal(s.annualValue, undefined);
  const report = rankSignals([money, ...out], "EUR");
  assert.equal(report.totalOnTheTable, 120);
  assert.deepEqual(report.worthAttention.map((s) => s.id), out.map((s) => s.id));
});

test("ids are derived from record ids and the output is sorted by them, whatever the input order", () => {
  const a = property({ id: 2, name: "B", overdueCosts: [lateCost(1, "2026-06-05", 10)] });
  const b = property({ id: 10, name: "A", overdueCosts: [lateCost(2, "2026-06-05", 10)] });
  const ids = (ps: PropertySignalInput[]) => signals(ps).map((s) => s.id);
  assert.deepEqual(ids([a, b]), ["property-2-overdue", "property-10-overdue"], "numerically: 2 before 10");
  assert.deepEqual(ids([b, a]), ids([a, b]));
});

/* ---------------------------- a fixed rate ending ------------------------ */

const withLoan = (over: Partial<LoanSignalInput>, status: PropertySignalInput["status"] = "held") =>
  property({ status, loans: [loan(over)] });

test("a rate ending within six months is high, and states the date and the balance to refinance", () => {
  const [s, ...rest] = signals([withLoan({ fixedUntil: "2026-10-01", balanceAtFixedEnd: 212_345.67 })]);
  assert.equal(rest.length, 0);
  assert.equal(s!.id, "loan-7-fixed-rate");
  assert.equal(s!.domain, "property");
  assert.equal(s!.severity, "high");
  assert.equal(s!.href, "/property/1");
  assert.match(s!.detail, /2026-10-01/);
  assert.match(s!.detail, /€212,346\b(?!\.)/, "whole units, as the property page prints it");
  assert.ok(s!.basedOn.some((x) => x.includes("€212,346")));
  assertNoHoles([s!]);
});

test("six months is the edge of high, twelve the edge of anything", () => {
  const at = (fixedUntil: string) =>
    signals([withLoan({ fixedUntil, balanceAtFixedEnd: 100_000 })]).map((s) => s.severity);
  assert.deepEqual(at("2026-12-15"), ["high"], "exactly six months out");
  assert.deepEqual(at("2026-12-16"), ["medium"], "a day past six months");
  assert.deepEqual(at("2027-06-15"), ["medium"], "exactly twelve months out");
  assert.deepEqual(at("2027-06-16"), [], "a day past twelve months says nothing");
  assert.deepEqual(at("2035-05-01"), [], "a decade out says nothing");
});

test("a date a little past still speaks, as high, in the past tense", () => {
  /* The property page treats the refinancing as still due when it is opened
     late, and a reset a month ago is plausibly still unaddressed. */
  const [s] = signals([withLoan({ fixedUntil: "2026-05-16", balanceAtFixedEnd: 90_000 })]);
  assert.equal(s!.severity, "high");
  assert.match(s!.title, /ended/);
  assertNoHoles([s!]);
});

test("a date long past says nothing: it is a date nobody updated, a gap in the data", () => {
  const at = (fixedUntil: string) =>
    signals([withLoan({ fixedUntil, balanceAtFixedEnd: 90_000 })]).map((s) => s.severity);
  assert.deepEqual(at("2026-03-17"), ["high"], "exactly 90 days ago");
  assert.deepEqual(at("2026-03-16"), [], "91 days ago");
  assert.deepEqual(at("2025-11-27"), [], "200 days ago");
});

test("a loan with no fixed-until date says nothing: a gap in the data is not a deadline", () => {
  assert.deepEqual(signals([withLoan({ fixedUntil: null, balanceAtFixedEnd: 100_000 })]), []);
});

test("a loan with nothing left to refinance on the date says nothing", () => {
  assert.deepEqual(signals([withLoan({ fixedUntil: "2026-10-01", balanceAtFixedEnd: 0 })]), []);
});

test("a loan whose schedule cannot be derived still names the date, and says why there is no balance", () => {
  const [s] = signals([withLoan({ fixedUntil: "2026-10-01", balanceAtFixedEnd: undefined })]);
  assert.equal(s!.id, "loan-7-fixed-rate");
  assert.match(s!.detail, /2026-10-01/);
  assert.match(s!.detail, /term|first payment/);
  assertNoHoles([s!]);
});

test("the balance is in the loan's own currency, never the property's and never converted", () => {
  const [s] = signals([property({
    currency: "EUR",
    loans: [loan({ currency: "CHF", fixedUntil: "2026-10-01", balanceAtFixedEnd: 150_000 })],
  })]);
  assert.match(s!.detail, /CHF\s?150,000\b(?!\.)/);
  assert.doesNotMatch(s!.detail, /€/);
});

test("one finding per loan, and a sold property's loan is silent", () => {
  const two = property({ loans: [
    loan({ id: 9, fixedUntil: "2026-10-01", balanceAtFixedEnd: 50_000 }),
    loan({ id: 3, fixedUntil: "2027-03-01", balanceAtFixedEnd: 40_000 }),
  ] });
  assert.deepEqual(signals([two]).map((s) => [s.id, s.severity]),
    [["loan-3-fixed-rate", "medium"], ["loan-9-fixed-rate", "high"]]);
  assert.deepEqual(signals([{ ...two, status: "sold" }]), []);
});

test("a loan with no property is a finding too, in its own currency, with the same severities", () => {
  const car = (over: Partial<LoanSignalInput>) =>
    loan({ id: 21, name: "Car loan", currency: "CHF", ...over });
  const [soon, ...rest] = signals([], [car({ fixedUntil: "2026-09-15", balanceAtFixedEnd: 8_000 })]);
  assert.equal(rest.length, 0);
  assert.equal(soon!.id, "loan-21-fixed-rate");
  assert.equal(soon!.domain, "property");
  assert.equal(soon!.severity, "high", "three months out");
  assert.match(soon!.detail, /CHF\s?8,000\b(?!\.)/);
  assert.doesNotMatch(soon!.detail, /€/);
  assert.equal(soon!.annualValue, undefined);
  assert.equal(soon!.href, "/networth", "no page lists such a loan; net worth is where its debt is counted");
  assert.doesNotMatch(soon!.action ?? "", /property/i, "there is no property to point to");
  assertNoHoles([soon!]);
  assert.deepEqual(signals([], [car({ fixedUntil: "2026-12-16", balanceAtFixedEnd: 8_000 })]).map((s) => s.severity), ["medium"]);
  assert.deepEqual(signals([], [car({ fixedUntil: "2027-06-16", balanceAtFixedEnd: 8_000 })]), [], "beyond twelve months");
  assert.deepEqual(signals([], [car({ fixedUntil: null })]), [], "no date is no deadline");
  assert.deepEqual(signals([], [car({ fixedUntil: "2026-09-15", balanceAtFixedEnd: 0 })]), [], "nothing to refinance");
  assert.deepEqual(signals([], [car({ fixedUntil: "2025-11-27", balanceAtFixedEnd: 8_000 })]), [], "a date long past");
});

test("loans with and without a property come out together, sorted numerically by id", () => {
  const out = signals(
    [property({ loans: [loan({ id: 9, fixedUntil: "2026-10-01", balanceAtFixedEnd: 50_000 })] })],
    [loan({ id: 10, name: "Car", fixedUntil: "2026-10-01", balanceAtFixedEnd: 5_000 })],
  );
  assert.deepEqual(out.map((s) => s.id), ["loan-9-fixed-rate", "loan-10-fixed-rate"]);
  assert.deepEqual(out.map((s) => s.href), ["/property/1", "/networth"]);
});

test("a rate finding carries no annual value", () => {
  const [s] = signals([withLoan({ fixedUntil: "2026-10-01", balanceAtFixedEnd: 100_000 })]);
  assert.equal(s!.annualValue, undefined);
});

test("a rate ending today reads as today, never as '0 days away'", () => {
  const [s] = signals([withLoan({ fixedUntil: ASOF, balanceAtFixedEnd: 100_000 })]);
  assert.match(s!.detail, /today/);
  assert.doesNotMatch(s!.detail, /\b0 days/);
});

/* ------------------------- a large instalment ahead ---------------------- */

/** Twelve routine monthly instalments of 1,000 and, optionally, one large row. */
const plan = (large?: PropertySignalInput["instalments"][number]) => property({
  instalments: [
    ...Array.from({ length: 12 }, (_, k) =>
      instalment(100 + k, `2026-${String(k + 7).padStart(2, "0")}-01`, 1000, { state: "due" })),
    ...(large ? [large] : []),
  ],
});
const balloon = (dueOn: string, over: Partial<PropertySignalInput["instalments"][number]> = {}) =>
  instalment(50, dueOn, 60_000, { kind: "handover", state: "due", ...over });

test("a routine monthly instalment ahead produces nothing", () => {
  assert.deepEqual(signals([plan()]), []);
});

test("a large instalment within 90 days is one medium finding at its contract value", () => {
  const [s, ...rest] = signals([plan(balloon("2026-08-20"))]);
  assert.equal(rest.length, 0);
  assert.equal(s!.id, "instalment-50-ahead");
  assert.equal(s!.domain, "property");
  assert.equal(s!.severity, "medium");
  assert.equal(s!.href, "/property/1");
  assert.match(s!.detail, /€60,000\b(?!\.)/);
  assert.match(s!.detail, /2026-08-20/);
  assert.equal(s!.annualValue, undefined);
  assertNoHoles([s!]);
});

test("ninety days is the edge, and a large instalment beyond it says nothing yet", () => {
  assert.equal(signals([plan(balloon("2026-09-13"))]).length, 1, "exactly 90 days out");
  assert.equal(signals([plan(balloon("2026-09-14"))]).length, 0, "91 days out");
});

test("an indexed instalment is described as a contract figure that will move", () => {
  const [s] = signals([plan(balloon("2026-08-20", { indexed: true, indexCode: "INDEX-X" }))]);
  assert.match(s!.detail, /contract/i);
  assert.match(s!.detail, /move/i);
  const [fixed] = signals([plan(balloon("2026-08-20"))]);
  assert.doesNotMatch(fixed!.detail, /move/i, "a fixed figure makes no such claim");
});

test("only what is still ahead counts: a paid one, and one already overdue, are not 'ahead'", () => {
  assert.deepEqual(signals([plan(balloon("2026-08-20", { state: "paid" }))]), []);
  const out = signals([plan(balloon("2026-06-01", { state: "overdue" }))]);
  assert.deepEqual(out.map((s) => s.id), ["property-1-overdue"], "late money is the overdue finding's");
});

test("'large' is measured against the rest of the same plan, in the same currency", () => {
  // Three equal-sized stage payments: none stands out from its siblings.
  const stages = property({ instalments: [
    instalment(1, "2026-07-01", 60_000, { state: "due" }),
    instalment(2, "2026-08-01", 60_000, { state: "due" }),
    instalment(3, "2026-09-01", 60_000, { state: "due" }),
  ] });
  assert.deepEqual(signals([stages]), []);
  // A lone instalment has nothing to be large against.
  assert.deepEqual(signals([property({ instalments: [instalment(1, "2026-07-01", 60_000, { state: "due" })] })]), []);
  // A different currency's routine row is no yardstick for this one.
  const mixed = property({ instalments: [
    instalment(1, "2026-07-01", 1000, { state: "due", currency: "CHF" }),
    instalment(2, "2026-07-02", 1000, { state: "due", currency: "CHF" }),
    instalment(3, "2026-07-03", 60_000, { state: "due" }),
  ] });
  assert.deepEqual(signals([mixed]), []);
});

test("the figure is stated in the instalment's own currency", () => {
  const out = signals([plan(balloon("2026-08-20", { currency: "CHF" }))]);
  assert.deepEqual(out, [], "the CHF balloon has no CHF routine rows to be large against");
  const ownRows = property({ instalments: [
    ...Array.from({ length: 4 }, (_, k) =>
      instalment(10 + k, `2026-07-0${k + 1}`, 1000, { state: "due", currency: "CHF" })),
    balloon("2026-08-20", { currency: "CHF" }),
  ] });
  const [s] = signals([ownRows]);
  assert.match(s!.detail, /CHF\s?60,000\b(?!\.)/);
});

test("one finding per property, naming the soonest large instalment", () => {
  const out = signals([plan(balloon("2026-08-20"))].map((p) => ({
    ...p, instalments: [...p.instalments, instalment(51, "2026-07-20", 55_000, { kind: "top-up", state: "due" })],
  })));
  assert.equal(out.length, 1);
  assert.equal(out[0]!.id, "instalment-51-ahead");
});

test("a sold property's instalment ahead is silent", () => {
  assert.deepEqual(signals([{ ...plan(balloon("2026-08-20")), status: "sold" }]), []);
});

test("every area together is sorted by id, whatever order the properties arrive in", () => {
  const p = { ...plan(balloon("2026-08-20")), overdueCosts: [lateCost(1, "2026-06-05", 10)],
    loans: [loan({ fixedUntil: "2026-10-01", balanceAtFixedEnd: 1000 })] };
  const ids = signals([p]).map((s) => s.id);
  assert.deepEqual(ids, [...ids].sort());
  assert.equal(ids.length, 3);
  assertNoHoles(signals([p]));
});
