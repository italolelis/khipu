import assert from "node:assert/strict";
import { test } from "node:test";
import { goalSchema } from "@/lib/ai/goal-proposals";
import { INTERNAL_WORDS, KIND_TITLE, goalLadder, type LadderInput } from "@/lib/goals/ladder";
import { checkGoalProposals } from "@/lib/goals/proposals";
import type { CashContext } from "@/lib/goals/reach";
import {
  KNOWN_PAYMENT_LIVING_MONTHS, sinkingFundFrom, splitKnownPayments, type IrregularCharge,
} from "@/lib/goals/sinking";
import { GENERIC } from "@/lib/tax/jurisdictions";

/* khipu-private#299: a large dated payment is a Goal of its own, and the bills fund keeps the routine bills.
   Pure. Living 1,000 a month, so the threshold is 2,000. */

const TODAY = "2026-10-01";
const cash = (surplus: number): CashContext => ({ surplus, emergency: { target: 6000, liquid: 6000 } });
const base = (over: Partial<LadderInput> = {}): LadderInput => ({
  cash: cash(2000), living: 1000, emergencyMonths: 6, dependants: 0, currency: "EUR",
  jurisdiction: GENERIC, existing: [], today: TODAY, ...over,
});
const charge = (over: Partial<IrregularCharge> = {}): IrregularCharge =>
  ({ source: "property-instalment", rowId: 1, name: "Property handover payment", date: "2027-03-15",
    amount: 12_000, currency: "EUR", base: 12_000, ...over });
const insurance = (): IrregularCharge =>
  ({ source: "subscription", name: "Insurance", date: "2027-01-01", amount: 600, currency: "EUR", base: 600 });

const ladderFor = (charges: IrregularCharge[], over: Partial<LadderInput> = {}) => {
  const living = over.living ?? 1000;
  const { routine, payments } = splitKnownPayments(charges, living);
  const l = goalLadder(base({ sinking: sinkingFundFrom(routine), payments, ...over }));
  assert.ok("candidates" in l);
  return l;
};

test("the threshold is two months of living cost", () => {
  assert.equal(KNOWN_PAYMENT_LIVING_MONTHS, 2);
});

test("a payment above the threshold leaves the bills fund and becomes its own candidate", () => {
  const l = ladderFor([charge(), insurance()], { cash: cash(20_000) });
  const p = l.candidates.find((c) => c.kind === "known-payment")!;
  assert.ok(p);
  assert.equal(p.by, "2027-03-15");
  assert.equal(p.target, 12_000);
  assert.equal(p.id, "payment-instalment-1");
  const fund = l.candidates.find((c) => c.kind === "sinking-fund")!;
  assert.equal(fund.target, 600, "the fund holds only the routine bill");
  assert.ok(p.basis[0]!.includes("€12,000 is due on 15 March 2027"), p.basis[0]);
  assert.ok(p.basis[0]!.includes("a month gets you there"), p.basis[0]);
});

test("a payment at or below the threshold stays in the bills fund", () => {
  const l = ladderFor([charge({ amount: 2000, base: 2000 })]);
  assert.ok(!l.candidates.some((c) => c.kind === "known-payment"));
  assert.equal(l.candidates.find((c) => c.kind === "sinking-fund")!.target, 2000);
  const above = ladderFor([charge({ amount: 2001, base: 2001 })]);
  assert.ok(above.candidates.some((c) => c.kind === "known-payment"));
});

test("same-named payments on one date are one candidate; another date is another", () => {
  const l = ladderFor([
    charge({ rowId: 1, amount: 1500, base: 1500 }), charge({ rowId: 2, amount: 1500, base: 1500 }),
    charge({ rowId: 3, date: "2027-06-01", amount: 5000, base: 5000 }),
  ]);
  const ps = l.candidates.filter((c) => c.kind === "known-payment");
  assert.equal(ps.length, 2);
  assert.equal(ps[0]!.target, 3000);
  assert.equal(ps[0]!.id, "payment-instalment-1-instalment-2");
});

test("known payments go by due date, earliest first, between debt and the bills fund", () => {
  const l = ladderFor(
    [charge({ rowId: 9, date: "2027-08-01" }), charge({ rowId: 4, date: "2027-02-01" }), insurance()],
    { cash: cash(20_000), debts: [{ id: "c", name: "Card", balance: 600, rate: 20 }] },
  );
  assert.deepEqual(l.candidates.map((c) => c.kind).slice(0, 3),
    ["high-interest-debt", "known-payment", "known-payment"]);
  assert.deepEqual(l.candidates.filter((c) => c.kind === "known-payment").map((c) => c.by), ["2027-02-01", "2027-08-01"]);
  const order = l.candidates.map((c) => c.kind);
  assert.ok(order.indexOf("sinking-fund") === -1 || order.indexOf("sinking-fund") > order.lastIndexOf("known-payment"));
});

test("ids are stable across runs", () => {
  const a = ladderFor([charge()]), b = ladderFor([charge()]);
  assert.deepEqual(a.candidates.map((c) => c.id), b.candidates.map((c) => c.id));
});

test("each payment draws on what is left, capped, and says what is covered", () => {
  /* 12,000 over the 5.5 months to 15 March is more than 2,000 a month: the first takes it all. */
  const l = ladderFor([
    charge({ rowId: 1, date: "2027-03-15" }),
    charge({ rowId: 2, date: "2027-06-15", name: "Property top-up payment" }),
  ]);
  const ps = l.candidates.filter((c) => c.kind === "known-payment");
  assert.equal(ps.length, 1, "nothing is left for the second");
  assert.equal(ps[0]!.monthly, 2000);
  assert.ok(l.notApplicable.some((n) => n.kind === "known-payment" && n.reason.includes("Nothing is left")));
  const drawn = l.candidates.reduce((n, c) => n + (c.monthly ?? 0), 0);
  assert.ok(drawn <= 2000.05);

  const capped = ladderFor([charge()], { cash: cash(500) }).candidates.find((c) => c.kind === "known-payment")!;
  assert.equal(capped.monthly, 500);
  assert.ok(capped.target < 12_000);
  assert.ok(
    capped.basis.some((b) => b.includes("Only €500 a month is left") && b.includes("Plan for the rest")),
    capped.basis.join("|"));
});

test("a payment with no exchange rate is left out and named, never summed at face value", () => {
  const { routine, payments } = splitKnownPayments([charge({ currency: "USD", base: null })], 1000);
  assert.equal(payments.length, 0);
  assert.equal(sinkingFundFrom(routine).excluded.length, 1);
});

test("the title and every line are plain words with formatted money", () => {
  assert.equal(KIND_TITLE["known-payment"], "Saving for a big payment you know is coming");
  const l = ladderFor([charge()], { cash: cash(500) });
  const lines = [KIND_TITLE["known-payment"], ...l.candidates.flatMap((c) => c.basis)];
  for (const line of lines) {
    for (const w of INTERNAL_WORDS) assert.ok(!line.toLowerCase().includes(w.toLowerCase()), `"${line}" has "${w}"`);
    assert.ok(!/\d{4,} [A-Z]{3}\b/.test(line), line);
  }
});

test("the validator accepts a known-payment id and the schema offers it", () => {
  const l = ladderFor([charge()]);
  const id = l.candidates.find((c) => c.kind === "known-payment")!.id;
  const checked = checkGoalProposals(l.candidates, [], l.candidates.map((c) => ({ id: c.id, reason: "Because." })));
  assert.equal(checked.rejected, null);
  assert.ok(checked.proposals.some((p) => p.id === id));
  const ids = goalSchema(l.candidates.map((c) => c.id)).schema.properties.proposals.items.properties.id.enum;
  assert.ok(ids.includes(id));
});
