import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import {
  addCost, addInstalment, addInstalmentSeries, addLoan, closeLoan, createProperty, listProperties,
} from "@/lib/property";
import { computeSignals } from "@/lib/signals";
import { addDays } from "@/lib/subscriptions/cadence";
import { addMonths } from "@/lib/holding-period";

/* ---------------------------------------------------------------------------
   `buildSignals` WIRES THE PROPERTY AREA IN, on the test store.

   The cases of the findings themselves are `property-signal.test.ts`, over
   literals. What this proves is the part a literal cannot: that the gatherer
   reads the property read model, that an open loan is read while a closed one is
   not, that the balance a finding quotes is the one the page's own read model
   carries, and that none of it reaches "worth money". Dates are relative to the
   real clock because the read model's states are. All figures invented.
--------------------------------------------------------------------------- */

const today = new Date().toISOString().slice(0, 10);
const scope = scopeFor(randomUUID());
await scope.store.users.ensure({ email: `property-wiring-${scope.userId}@example.invalid` });

const flat = await createProperty(scope, {
  name: "Wiring Flat", countryCode: "DE", purchasePrice: 400_000,
  contractDate: addMonths(today, -30), currency: "EUR",
});
await addCost(scope, { propertyId: flat, kind: "notary", amount: 1_800, dueOn: addDays(today, -12) });
await addCost(scope, { propertyId: flat, kind: "registry", amount: 200, dueOn: addDays(today, -3) });
const mortgage = await addLoan(scope, {
  propertyId: flat, name: "Wiring Mortgage", principal: 250_000, annualRate: 3.1,
  method: "annuity", termMonths: 300, firstPaymentOn: addMonths(today, -24),
  fixedUntil: addMonths(today, 4),
});
const paidOff = await addLoan(scope, {
  propertyId: flat, name: "Repaid Loan", principal: 10_000, annualRate: 3,
  method: "annuity", termMonths: 60, firstPaymentOn: addMonths(today, -24),
  fixedUntil: addMonths(today, 2),
});
await closeLoan(scope, paidOff);
await addInstalmentSeries(scope, {
  propertyId: flat, kind: "instalment", count: 6, everyMonths: 1,
  firstDueOn: addDays(today, 20), baseAmount: 1_500,
});
const balloon = await addInstalment(scope, {
  propertyId: flat, kind: "handover", dueOn: addDays(today, 60), baseAmount: 90_000, indexCode: "INCC",
});

const report = await computeSignals(scope);
const all = [...report.worthMoney, ...report.worthAttention];
const mine = all.filter((s) => s.domain === "property");

test("the property area reaches the report: late money, a rate ending and a large instalment", () => {
  assert.deepEqual(
    mine.map((s) => s.id).sort(),
    [`instalment-${balloon}-ahead`, `loan-${mortgage}-fixed-rate`, `property-${flat}-overdue`].sort(),
  );
  const overdue = mine.find((s) => s.id === `property-${flat}-overdue`)!;
  assert.equal(overdue.severity, "critical");
  assert.match(overdue.title, /2 payments/, "two bills, one finding");
  assert.equal(report.worthAttention[0]!.id, overdue.id, "money already late ranks first");
});

test("the rate finding quotes the balance the property's own read model carries", async () => {
  const loan = (await listProperties(scope)).find((p) => p.id === flat)!
    .loans.find((l) => l.id === mortgage)!;
  assert.ok(loan.balanceAtFixedEnd! > 0);
  const s = mine.find((x) => x.id === `loan-${mortgage}-fixed-rate`)!;
  assert.equal(s.severity, "high");
  assert.ok(
    s.detail.includes(new Intl.NumberFormat("en-US", {
      style: "currency", currency: "EUR", minimumFractionDigits: 0, maximumFractionDigits: 0,
    }).format(loan.balanceAtFixedEnd!)),
    `${s.detail} should carry ${loan.balanceAtFixedEnd}`,
  );
  assert.ok(!mine.some((x) => x.id === `loan-${paidOff}-fixed-rate`), "a closed loan is silent");
});

test("the indexed balloon is a contract figure, and nothing here is worth money", () => {
  const s = mine.find((x) => x.id === `instalment-${balloon}-ahead`)!;
  assert.match(s.detail, /move/);
  assert.equal(s.severity, "medium");
  for (const x of mine) assert.equal(x.annualValue, undefined);
  assert.ok(!report.worthMoney.some((x) => x.domain === "property"));
});

test("a loan with no property reaches the report when its fixed rate is ending", async () => {
  const other = scopeFor(randomUUID());
  await other.store.users.ensure({ email: `property-wiring-other-${other.userId}@example.invalid` });
  const car = await addLoan(other, {
    propertyId: null, name: "Wiring Car Loan", principal: 20_000, annualRate: 4.2,
    method: "annuity", termMonths: 60, firstPaymentOn: addMonths(today, -12),
    fixedUntil: addMonths(today, 3),
  });
  const found = [...(await computeSignals(other)).worthAttention].filter((s) => s.domain === "property");
  assert.deepEqual(found.map((s) => s.id), [`loan-${car}-fixed-rate`]);
  assert.equal(found[0]!.severity, "high");
});
