import assert from "node:assert/strict";
import { test } from "node:test";
import { allowanceAmount, getJurisdiction } from "@/lib/tax/registry";
import { allowanceSignals } from "@/lib/signals";
import { money } from "@/lib/format";

/* ---------------------------------------------------------------------------
   THE TAX-FREE INVESTMENT ALLOWANCE DEPENDS ON HOW THE READER IS ASSESSED.

   A jointly assessed couple has double the single allowance, so the same
   projected income is above one and under the other. The signal used the single
   amount always, and asserted taxable income that a joint assessment would not
   have. The allowance now comes from the pack, and a reader whose assessment is
   not known gets that said, never a taxable figure. Invented figures only.
--------------------------------------------------------------------------- */

const DE = getJurisdiction("DE");
const deAllowance = DE.allowances[0]!;

test("THE GERMAN PACK READS JOINT ASSESSMENT FROM ITS OWN FIELDS, and says unknown when neither is answered", () => {
  assert.equal(DE.jointlyAssessed?.({ jointAssessment: true }), true);
  assert.equal(DE.jointlyAssessed?.({ jointAssessment: "true" }), true, "a stored answer may be text");
  /* ONLY THE EXPLICIT ANSWER. A class III or IV couple may file separately, and the class is a
     withholding choice, so it is a hint and never an answer (see `suggestsJointAssessment`). */
  assert.equal(DE.jointlyAssessed?.({ taxClass: "3" }), undefined, "class III with no answer is unknown");
  assert.equal(DE.jointlyAssessed?.({ taxClass: "4" }), undefined, "class IV with no answer is unknown");
  assert.equal(DE.jointlyAssessed?.({ taxClass: "1" }), false, "class I is single");
  assert.equal(DE.jointlyAssessed?.({ jointAssessment: false, taxClass: "3" }), false, "the explicit answer decides");
  assert.equal(DE.jointlyAssessed?.({ jointAssessment: true, taxClass: "1" }), true, "the explicit answer decides");
  assert.equal(DE.jointlyAssessed?.({}), undefined, "nothing answered is unknown, not single");
});

test("THE ALLOWANCE IS THE JOINT ONE ONLY WHEN THE STATUS SAYS SO, and undefined when it does not", () => {
  assert.equal(allowanceAmount(deAllowance, true), 2_000);
  assert.equal(allowanceAmount(deAllowance, false), 1_000);
  assert.equal(allowanceAmount(deAllowance, undefined), undefined);
});

test("A PACK WITHOUT A JOINT FIGURE HAS ONE ALLOWANCE, whatever the status", () => {
  const uk = getJurisdiction("GB").allowances[0]!;
  assert.equal(allowanceAmount(uk, undefined), uk.amount);
  assert.equal(allowanceAmount(uk, true), uk.amount);
});

test("A SINGLE READER OVER THE ALLOWANCE IS TOLD WHAT IS TAXABLE, in money", () => {
  const out = allowanceSignals({ projected: 1_400, allowance: deAllowance, joint: false, currency: "EUR" });
  const over = out.find((s) => s.id === "allowance-exceeded");
  assert.ok(over, "1,400 is over the single 1,000");
  assert.match(over!.detail, new RegExp(`allowance of ${money(1_000, "EUR").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    "the allowance is printed as money, not as a bare number");
  assert.match(over!.detail, /About €400 is taxable/);
});

test("A JOINTLY ASSESSED READER IS NOT TOLD ABOUT TAX ON THE SAME INCOME", () => {
  const out = allowanceSignals({ projected: 1_400, allowance: deAllowance, joint: true, currency: "EUR" });
  assert.equal(out.find((s) => s.id === "allowance-exceeded"), undefined);
});

test("AN UNKNOWN ASSESSMENT SAYS SO AND ASSERTS NO TAXABLE FIGURE", () => {
  const out = allowanceSignals({ projected: 1_400, allowance: deAllowance, joint: undefined, currency: "EUR" });
  assert.equal(out.find((s) => s.id === "allowance-exceeded"), undefined);
  const unknown = out.find((s) => s.id === "allowance-status-unknown");
  assert.ok(unknown, "income over the single allowance needs the status to be read");
  assert.doesNotMatch(unknown!.detail, /is taxable/, "no taxable figure is asserted");
  assert.match(unknown!.detail, /€1,000/);
  assert.match(unknown!.detail, /€2,000/);
});

test("A MARRIED TAX CLASS WITH NO ANSWER LEAVES THE ASSESSMENT UNKNOWN, and the signal says the class suggests joint", () => {
  const joint = DE.jointlyAssessed?.({ taxClass: "3" });
  assert.equal(joint, undefined);
  const suggests = DE.suggestsJointAssessment?.({ taxClass: "3" });
  assert.equal(suggests, true);
  assert.equal(DE.suggestsJointAssessment?.({ taxClass: "1" }), false);
  assert.equal(DE.suggestsJointAssessment?.({ taxClass: "4", jointAssessment: false }), false,
    "nothing is suggested once the reader has answered");

  const out = allowanceSignals({
    projected: 1_400, allowance: deAllowance, joint, suggestsJoint: suggests, currency: "EUR",
  });
  const unknown = out.find((s) => s.id === "allowance-status-unknown");
  assert.ok(unknown);
  assert.match(unknown!.detail, /tax class/i);
  const without = allowanceSignals({ projected: 1_400, allowance: deAllowance, joint, currency: "EUR" })
    .find((s) => s.id === "allowance-status-unknown");
  assert.doesNotMatch(without!.detail, /tax class/i, "the hint appears only when the pack raises it");
});

test("UNUSED ROOM IS NEVER CLAIMED FOR A TAX CLASS ALONE", () => {
  /* Class III, nothing answered, 100 of income: under the single allowance, so the
     signal must say nothing rather than that 1,900 of room goes unused. */
  const joint = DE.jointlyAssessed?.({ taxClass: "3" });
  const out = allowanceSignals({ projected: 100, allowance: deAllowance, joint, currency: "EUR" });
  assert.equal(out.find((s) => s.id === "allowance-unused"), undefined);
});

test("THE JOINT FIGURE IS QUALIFIED BY THE INCOME KHIPU RECORDS, since a spouse's is not counted", () => {
  const joint = allowanceSignals({ projected: 100, allowance: deAllowance, joint: true, currency: "EUR" })
    .find((s) => s.id === "allowance-unused");
  assert.ok(joint);
  assert.match(joint!.title, /Khipu/);
  assert.match(joint!.detail, /Khipu/);
  const single = allowanceSignals({ projected: 100, allowance: deAllowance, joint: false, currency: "EUR" })
    .find((s) => s.id === "allowance-unused");
  assert.ok(single);
  assert.doesNotMatch(single!.title, /Khipu/, "the qualification is the joint case's");
});
