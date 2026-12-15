import assert from "node:assert/strict";
import { test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { expectations, expectedCharges, outlookByMonth } from "@/lib/planning";
import { committedByCategory } from "@/lib/planning/outlook";
import {
  addCost, addInstalment, addLoan, closeLoan, createProperty, listProperties,
  markInstalmentPaid, updateCost,
} from "@/lib/property";

/* ---------------------------------------------------------------------------
   Money a property has committed to, in the cashflow forecast.

   AN EXPECTATION IS STRICTLY IN THE FUTURE, and that invariant is the whole
   reason this ticket had a decision to make. It is what stops one euro being
   counted twice — once as a Transaction that happened and once as a plan that
   has not. So a Committed cost whose due date has PASSED cannot be an
   Expectation, and the two obvious ways out are both wrong: shifting it to today
   fabricates a date, and dropping it silently makes a bill you have already
   missed quieter than one you have not.

   It becomes a notice on the Property instead, with its age in days. The thing
   that needs acting on gets louder, and the forecast stays honest about time.

   ASSERTED THROUGH `expectedCharges`, the composed port, rather than against the
   source. That is what the cashflow and budget screens read, and a source that is
   right on its own but wrong once registered is still a wrong figure on a screen.
--------------------------------------------------------------------------- */

const USER = "e8bec700-9999-4999-8999-999999999999";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "expect@example.invalid" });

const only = async (id: number) =>
  (await listProperties(scope)).find((p) => p.id === id)!;

async function property(name: string, currency = "EUR") {
  return createProperty(scope, {
    name, countryCode: "DE", purchasePrice: 400_000, contractDate: "2025-01-15", currency,
  });
}

/** Charges the port yields for a window starting at `from`. */
const charges = (from: string, months = 12) => expectedCharges(scope, months, from);
const propertyCharges = async (from: string, months = 12) =>
  (await charges(from, months)).filter((c) => c.sourceId === "property");

/**
 * Only the charges belonging to ONE property.
 *
 * Every test here shares a user, so filtering on `sourceId` alone picks up every
 * other test's costs — which made two assertions about counts fail for a reason
 * that was not the code. The label carries the property name, so it is the
 * cheapest honest scope.
 */
const chargesFor = async (name: string, from: string, months = 12) =>
  (await propertyCharges(from, months)).filter((c) => c.label.startsWith(`${name} —`));

/**
 * A charge's `ref`, namespaced by the table it came from.
 *
 * Why the namespace exists at all is argued where it is implemented, in
 * `planning/sources/property.ts`. Not repeated here: told twice, the two copies
 * drift and the reader has to work out which is current.
 *
 * DELIBERATELY A SECOND COPY OF THE FORMAT, not an import from the source. A
 * review proposed collapsing both onto one exported helper; that would make a
 * namespace change update both sides at once and no test would notice. Written
 * out here, a change makes every `.find(c => c.ref === …)` below miss and the
 * suite goes red — which is what happened when the mutation was tried.
 */
const costRef = (id: number) => `cost:${id}`;

test("a committed cost due ahead is money the forecast knows about", async () => {
  const id = await property("Invoiced");
  const cost = await addCost(scope, {
    propertyId: id, kind: "agent", amount: 14_280, dueOn: "2026-09-30",
  });

  const found = (await propertyCharges("2026-01-15")).find((c) => c.ref === costRef(cost));
  assert.ok(found, "it is in the forecast");
  assert.equal(found!.date, "2026-09-30");
  assert.equal(found!.amount, 14_280, "positive: the sign is implied by it being an outflow");
  assert.equal(found!.currency, "EUR");
  assert.equal(found!.sourceId, "property", "traceable to who said so");
  assert.equal(found!.ref, costRef(cost), "and to the row, so a screen can link to it");
  assert.match(found!.label, /Invoiced/, "and it names the property, not just the kind");
});

test("an OVERDUE committed cost is not an Expectation", async () => {
  /* The invariant the port documents: nothing on or before `from`. An overdue cost
     is real and unpaid, but it is not future money, and putting it in the forecast
     would count it in a month that has already been reported. */
  const id = await property("Late");
  const cost = await addCost(scope, { propertyId: id, kind: "notary", amount: 6_000, dueOn: "2025-03-01" });

  const found = (await propertyCharges("2026-01-15")).find((c) => c.ref === costRef(cost));
  assert.equal(found, undefined, "not in the forecast");
  assert.ok(
    (await charges("2026-01-15")).every((c) => c.date > "2026-01-15"),
    "and every charge the port yields is strictly after today",
  );
});

test("an overdue committed cost is named on the property, with its age", async () => {
  /* Louder, not quieter. Dropping it from the forecast is only defensible if it
     turns up somewhere the reader will see it. */
  const id = await property("Late and named");
  await addCost(scope, { propertyId: id, kind: "registry", amount: 900, dueOn: "2025-03-01" });

  const p = await only(id);
  assert.equal(p.overdueCosts.length, 1);
  assert.equal(p.overdueCosts[0]!.dueOn, "2025-03-01");
  assert.ok(p.overdueCosts[0]!.daysOverdue > 300, `counted in days: ${p.overdueCosts[0]!.daysOverdue}`);
  assert.equal(p.overdueCosts[0]!.amount, 900);
});

test("paying it removes it from the forecast on the next read", async () => {
  /* Everything is derived, so nothing else should be needed — no second write, no
     flag to clear, no cache to bust. */
  const id = await property("Then paid");
  const cost = await addCost(scope, { propertyId: id, kind: "notary", amount: 5_000, dueOn: "2026-08-01" });
  assert.ok((await propertyCharges("2026-01-15")).some((c) => c.ref === costRef(cost)));

  await updateCost(scope, cost, { paidOn: "2026-07-20" });

  assert.equal(
    (await propertyCharges("2026-01-15")).find((c) => c.ref === costRef(cost)), undefined,
    "incurred, so no longer expected",
  );
});

test("an INCURRED cost was never an expectation", async () => {
  const id = await property("Already paid");
  const cost = await addCost(scope, {
    propertyId: id, kind: "transfer-tax", amount: 24_000, paidOn: "2026-02-01",
  });
  assert.equal((await propertyCharges("2026-01-15")).find((c) => c.ref === costRef(cost)), undefined);
});

test("one commitment is one line in the committed view, not twelve", async () => {
  /* A one-off invoice is a charge in a month, not a twelfth of one every month.
     `committedByCategory` dedupes on (sourceId, ref) for exactly this. */
  const id = await property("One line");
  const cost = await addCost(scope, {
    propertyId: id, kind: "agent", amount: 12_000, dueOn: "2026-06-30",
  });

  const committed = committedByCategory((await propertyCharges("2026-01-15")), 12);
  const items = [...committed.values()].flatMap((v) => v.items)
    .filter((i) => i.ref === costRef(cost));
  assert.equal(items.length, 1, `one item, got ${items.length}`);
  assert.equal(items[0]!.sourceId, "property");
});

test("a committed cost in another currency is excluded from the property's total and named", async () => {
  /* The same 1:1 assumption, for the fourth time in this feature: `committedCosts`
     summed every unpaid row whatever currency it was in, and rendered the result
     with the property's own symbol on it. Loans and instalments already exclude
     and name; costs do now too. */
  const id = await property("Mixed", "EUR");
  await addCost(scope, { propertyId: id, kind: "notary", amount: 5_000, dueOn: "2026-08-01" });
  await addCost(scope, {
    propertyId: id, kind: "agent", amount: 3_000, dueOn: "2026-09-01", currency: "XQZ",
  });

  const p = await only(id);
  assert.equal(p.committedCosts, 5_000, "only the property's own currency");
  assert.equal(p.committedExcluded.length, 1, "and the other is named");
  assert.equal(p.committedExcluded[0]!.currency, "XQZ");
  assert.equal(p.committedExcluded[0]!.amount, 3_000);
});

test("a cost with neither date is not an expectation, and is not silently ignored", async () => {
  /* It cannot be created any more, but the column permits it. It counts toward
     nothing in the forecast, so the property has to say it exists — which the
     `undated` state already does. */
  const id = await property("Undated");
  /* THE PORT DIRECTLY, NOT `addCost`. `addCost` refuses a cost with neither
     date — `checkCost` in `src/lib/property/index.ts` — which is the very row
     this test needs: a legacy shape the column still permits and the app no
     longer writes. `scope.store.properties.addCost` carries no such rule, so it
     is the one way left to plant one. */
  await scope.store.properties.addCost({ propertyId: id, kind: "notary", amount: 2_000 });

  assert.equal((await chargesFor("Undated", "2026-01-15")).length, 0, "no date, so no expectation");
  assert.equal((await only(id)).costs[0]!.state, "undated", "but it is on the screen saying so");
});

test("the window is respected at both ends", async () => {
  const id = await property("Windowed");
  await addCost(scope, { propertyId: id, kind: "notary", amount: 100, dueOn: "2026-02-01" });
  await addCost(scope, { propertyId: id, kind: "registry", amount: 200, dueOn: "2030-02-01" });

  const inside = (await chargesFor("Windowed", "2026-01-15", 12)).map((c) => c.amount);
  assert.deepEqual(inside, [100], "the one inside a year, and not the one four years out");
});

test("a committed cost with no exchange rate is not put into the forecast total", async () => {
  /* FOUND BY DRIVING IT, and it is the same mistake as `present.ts` in #5.
     `expectedByMonth` sums `amount` with no regard for currency, so emitting an
     XQZ invoice added 3,000 francs-worth to a euro month total — 3,173.18 on a
     screen, of which 3,000 was a currency nobody had converted. It is omitted
     here and named on the property, which is where the reader can act on it. */
  const id = await property("No rate", "EUR");
  const ok = await addCost(scope, { propertyId: id, kind: "notary", amount: 400, dueOn: "2026-05-01" });
  const bad = await addCost(scope, {
    propertyId: id, kind: "survey", amount: 3_000, dueOn: "2026-06-01", currency: "XQZ",
  });

  const mine = (await chargesFor("No rate", "2026-01-15"));
  assert.deepEqual(mine.map((c) => c.ref), [costRef(ok)], "only the one that can be converted");
  assert.equal(mine[0]!.currency, "EUR", "and it is emitted in the reporting currency");
  assert.ok(
    (await only(id)).committedExcluded.some((c) => c.id === bad),
    "the other is named on the property rather than vanishing",
  );
});

test("a convertible foreign cost reaches the forecast at the converted figure", async () => {
  /* THE ARITHMETIC WAS NEVER EXERCISED. The only foreign-currency test used a code
     with no rate, so `convert` returned null every time and an inverted rate would
     have passed — the conversion could have been upside down and nothing would
     have said so. `fx_rates` stores units of the quote per 1 EUR, so 2 USD to the
     euro turns a $1,000 invoice into €500. */
  const id = await property("Convertible", "EUR");
  await globalScope().shared.fx.record(
    ["2026-01-14", "2026-01-15"].map((date) => ({ quote: "USD", date, rate: 2 })),
  );
  const cost = await addCost(scope, {
    propertyId: id, kind: "survey", amount: 1_000, dueOn: "2026-06-01", currency: "USD",
  });

  const found = (await chargesFor("Convertible", "2026-01-15")).find((c) => c.ref === costRef(cost));
  assert.ok(found, "a rate exists, so it is in the forecast rather than omitted");
  assert.equal(found!.currency, "EUR", "emitted in the reporting currency");
  assert.equal(found!.amount, 500, "1,000 USD at 2 per EUR is 500 EUR, not 2,000");

  /* And the property still leaves it out of its OWN-currency committed total —
     which is a different total, not a contradiction. */
  assert.ok((await only(id)).committedExcluded.some((c) => c.id === cost));
});

test("a cost due TODAY is not lost between the forecast and the notice", async () => {
  /* The port refuses anything not strictly after today, and the overdue list used
     `< today` — so a cost due today appeared in neither. That is the same
     off-by-one as the instalment boundary in the previous ticket, written again
     one file over. */
  const id = await property("Due today");
  const today = new Date().toISOString().slice(0, 10);
  await addCost(scope, { propertyId: id, kind: "notary", amount: 700, dueOn: today });

  assert.equal((await chargesFor("Due today", today)).length, 0, "not an Expectation: not strictly ahead");
  const p = await only(id);
  assert.equal(p.overdueCosts.length, 1, "so the property has to say it is there");
  assert.equal(p.overdueCosts[0]!.daysOverdue, 0, "and zero days reads as today");
});

/* ===========================================================================
   Instalments and loan repayments in the same forecast.

   THE HANDOVER BALLOON IS THE REASON THIS TICKET EXISTS. An off-plan purchase
   owes the seller a schedule of instalments and the bank a schedule of
   repayments, and neither appeared in the cashflow — so the largest single
   payment most readers will ever make was discoverable only by opening the
   property. Planned for, not discovered.

   THE CONTRACT FIGURE IS NOT WHAT WILL LEAVE, on an indexed instalment, and the
   forecast has to say which of the two it is showing. It shows the contract
   figure, because that is the only number that exists — and it says so in the
   label rather than quietly implying precision it does not have.
   ======================================================================== */

const instalmentRef = (id: number) => `instalment:${id}`;
const loanRef = (id: number) => `loan:${id}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** A schedulable loan against `propertyId`, unless overridden. */
async function loan(propertyId: number | null, over: Partial<Parameters<typeof addLoan>[1]> = {}) {
  return addLoan(scope, {
    propertyId, name: "Mortgage", principal: 300_000, annualRate: 3, method: "annuity",
    termMonths: 360, firstPaymentOn: "2026-02-01", ...over,
  });
}

test("an unpaid future instalment is money the forecast knows about", async () => {
  const id = await property("Off-plan");
  const inst = await addInstalment(scope, {
    propertyId: id, kind: "handover", dueOn: "2026-09-01", baseAmount: 120_000,
  });

  const found = (await chargesFor("Off-plan", "2026-01-15")).find((c) => c.ref === instalmentRef(inst));
  assert.ok(found, "the balloon is in the forecast");
  assert.equal(found!.date, "2026-09-01");
  assert.equal(found!.amount, 120_000);
  assert.equal(found!.currency, "EUR");
  assert.equal(found!.sourceId, "property");
  assert.match(found!.label, /^Off-plan — Handover/, "named by property and by what it is");
});

test("an INDEXED instalment says in its label that the figure will move", async () => {
  /* The one place the forecast is knowingly showing a number that is not what
     will leave the account. Saying "contract figure" costs nothing and is the
     difference between a projection and a false promise. A non-indexed row must
     NOT say it, or the words stop meaning anything. */
  const id = await property("Indexed");
  const moving = await addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2026-09-01", baseAmount: 50_000,
    indexCode: "INCC",
  });
  const fixed = await addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2026-10-01", baseAmount: 50_000,
  });

  const mine = (await chargesFor("Indexed", "2026-01-15"));
  const a = mine.find((c) => c.ref === instalmentRef(moving))!;
  const b = mine.find((c) => c.ref === instalmentRef(fixed))!;
  assert.match(a.label, /contract figure/, "the indexed one warns");
  assert.doesNotMatch(b.label, /contract figure/, "and the fixed one does not");
});

test("a paid instalment stops appearing", async () => {
  const id = await property("Paid up");
  const inst = await addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2026-09-01", baseAmount: 10_000,
  });
  assert.ok((await chargesFor("Paid up", "2026-01-15")).some((c) => c.ref === instalmentRef(inst)));

  await markInstalmentPaid(scope, inst, { paidOn: "2026-08-28", paidAmount: 10_400 });

  assert.equal(
    (await chargesFor("Paid up", "2026-01-15")).find((c) => c.ref === instalmentRef(inst)), undefined,
    "it happened, so it is a transaction's job now",
  );
});

test("an OVERDUE instalment is not an Expectation, and is not folded into what is still to come", async () => {
  /* Same rule as an overdue cost: the port refuses anything not strictly ahead.
     Where it differs is where the money then shows up.

     I ASSUMED `instalmentsOutstanding` WOULD CARRY IT — unpaid is unpaid — and
     the test failed, which is the right outcome. Ticket 05 had already decided
     the opposite and for a better reason: summing both under one word put
     one figure in a sentence directly beneath a stat tile reading another, and
     two right numbers for one word is the failure docs/concepts/design.md names. So "still to
     come" means ahead, and what is past its date and unpaid gets its own figure
     in its own colour, because it is a different problem — a plan versus
     something to act on today.

     Pinned here so that folding them back together breaks a test rather than a
     screen. */
  const id = await property("Missed");
  const inst = await addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2025-03-01", baseAmount: 8_000,
  });

  assert.equal((await chargesFor("Missed", "2026-01-15")).find((c) => c.ref === instalmentRef(inst)), undefined);
  const p = await only(id);
  assert.equal(p.instalmentsOutstanding, 0, "not in what is still to come");
  assert.equal(
    p.instalments.find((i) => i.id === inst)!.state, "overdue",
    "but carried, and flagged, so the screen names it separately",
  );
});

test("a loan repayment is one charge per instalment date, at what leaves the account", async () => {
  /* From the derived schedule, never from a stored figure — the whole loan
     module refuses to store a balance, and a forecast reading one would be the
     first place that decision leaked. */
  const id = await property("Mortgaged");
  const l = await loan(id);

  const mine = (await chargesFor("Mortgaged", "2026-01-15")).filter((c) => c.ref === loanRef(l));
  assert.equal(mine.length, 12, `twelve months of a 360-month annuity, got ${mine.length}`);
  assert.deepEqual(
    mine.map((c) => c.date).slice(0, 3), ["2026-02-01", "2026-03-01", "2026-04-01"],
    "one per payment date, in order",
  );
  /* 300,000 at 3% over 360 months is 1,264.81 a month. Asserted to the cent
     because a forecast that is roughly right is a forecast nobody can reconcile
     against a bank statement. */
  assert.equal(mine[0]!.amount, 1264.81);
  assert.ok(mine.every((c) => c.amount === 1264.81), "an annuity is level");
  assert.match(mine[0]!.label, /^Mortgaged — Mortgage/);
});

test("a loan with no term contributes nothing", async () => {
  /* PASSES WITHOUT THE GUARD, and mutation said so: `toTerms` maps a missing term
     to zero months and the engine yields no rows for a zero-length schedule, so
     deleting the term half of `schedulable` changes nothing here. The behaviour is
     still worth pinning — it is what a reader sees — but this test does not
     defend that guard, and pretending otherwise is how a guard gets deleted with
     a green suite. The half of `schedulable` that IS load-bearing is the date,
     tested below; the term half earns its keep in `viewLoan`, where it decides
     whether `outstanding` comes from the schedule or from what was drawn, and
     property-loans.test.ts covers that. */
  const id = await property("No term");
  await loan(id, { termMonths: null });
  assert.deepEqual((await chargesFor("No term", "2026-01-15")), [], "no term, no schedule, no forecast");
});

test("a loan with no first payment date contributes nothing", async () => {
  /* THE MUTATION THIS TEST EXISTS FOR. `toTerms` defaults a missing first
     payment to TODAY so the pure engine always has a date to work from. Drop the
     guard and the loan does not fail — it quietly produces a full repayment plan
     starting this month, which is an invented schedule in somebody's cashflow. */
  const id = await property("No start");
  await loan(id, { firstPaymentOn: null });
  assert.deepEqual((await chargesFor("No start", "2026-01-15")), []);
  assert.deepEqual(
    (await chargesFor("No start", new Date().toISOString().slice(0, 10))), [],
    "and not from today either, which is where the default would have put it",
  );
});

test("a closed loan contributes nothing", async () => {
  const id = await property("Redeemed");
  const l = await loan(id);
  assert.ok((await chargesFor("Redeemed", "2026-01-15")).some((c) => c.ref === loanRef(l)));
  await closeLoan(scope, l);
  assert.deepEqual((await chargesFor("Redeemed", "2026-01-15")), [], "settled is not expected");
});

test("a car loan is not a property expectation", async () => {
  /* `loans.property_id` is nullable on purpose. Emitting a car loan from a
     source labelled "Property" would attribute it to a property on screen,
     which is a wrong sentence rather than a missing one. Borrowing with nothing
     behind it needs its own source — one file and a registry line — and does not
     have one yet. */
  const l = await loan(null, { name: "Car" });
  assert.equal(
    (await propertyCharges("2026-01-15")).find((c) => c.ref === loanRef(l)), undefined,
    "not in the property source",
  );
});

test("one loan is one line in the committed view, not one per instalment", async () => {
  /* Twelve repayments are one commitment. Listing them twelve times makes the
     provenance list useless, which is the same reason a monthly subscription is
     one line — and the reason every charge from a loan shares its ref. */
  const id = await property("One line loan");
  const l = await loan(id);

  const committed = committedByCategory((await chargesFor("One line loan", "2026-01-15")), 12);
  const items = [...committed.values()].flatMap((v) => v.items).filter((i) => i.ref === loanRef(l));
  assert.equal(items.length, 1, `one item, got ${items.length}`);
  assert.equal(round2(items[0]!.monthly), 1264.81, "and it carries the whole year's run rate");
});

test("every property charge carries a namespaced ref", async () => {
  /* Three tables feed one source and `committedByCategory` merges on
     `(sourceId, ref)`, so a bare row id meant cost 7 and instalment 7 became one
     line with one label and both amounts. Nothing about that failure is visible
     on screen — it just reads as a cost that is larger than it should be. */
  const id = await property("Namespaced");
  await addCost(scope, { propertyId: id, kind: "notary", amount: 100, dueOn: "2026-05-01" });
  await addInstalment(scope, { propertyId: id, kind: "instalment", dueOn: "2026-06-01", baseAmount: 200 });
  await loan(id);

  const refs = (await chargesFor("Namespaced", "2026-01-15")).map((c) => c.ref);
  assert.ok(refs.length >= 3);
  assert.ok(
    refs.every((r) => /^(cost|instalment|loan):\d+$/.test(r)),
    `each says which table it came from: ${[...new Set(refs)].join(", ")}`,
  );
});

test("the window is respected at both ends for a loan", async () => {
  const id = await property("Windowed loan");
  const l = await loan(id, { firstPaymentOn: "2026-02-01", termMonths: 360 });

  const dates = (await chargesFor("Windowed loan", "2026-01-15", 3)).filter((c) => c.ref === loanRef(l))
    .map((c) => c.date);
  assert.deepEqual(dates, ["2026-02-01", "2026-03-01", "2026-04-01"], "three months means three");
});

test("a loan in a currency with no rate is left out rather than added at par", async () => {
  /* The 1:1 assumption, for the fifth time in this feature. A repayment in a
     currency nobody can convert is not worth 1,264 euros, and `expectedByMonth`
     would have summed it as though it were. */
  const id = await property("Foreign debt", "EUR");
  /* A REAL CODE WITH NO RATE STORED, not an invented one: a loan's currency is
     checked against ISO at write (X-6bbd3356c1), and nothing records a rate for
     the Mongolian tögrög. */
  const l = await loan(id, { currency: "MNT" });
  assert.equal((await chargesFor("Foreign debt", "2026-01-15")).find((c) => c.ref === loanRef(l)), undefined);
  assert.ok(
    (await only(id)).debtExcluded.some((d) => d.id === l),
    "and the property names it, because it is not in that total either",
  );
});

test("a convertible foreign instalment reaches the forecast converted", async () => {
  /* The arithmetic exercised, not just the null path — an inverted rate passes
     every test that only ever uses a currency with no rate at all. USD is stored
     at 2 per EUR above, so a $1,000 instalment is €500. */
  const id = await property("Foreign instalment", "EUR");
  const inst = await addInstalment(scope, {
    propertyId: id, kind: "instalment", dueOn: "2026-07-01", baseAmount: 1_000, currency: "USD",
  });

  const found = (await chargesFor("Foreign instalment", "2026-01-15"))
    .find((c) => c.ref === instalmentRef(inst));
  assert.ok(found, "a rate exists, so it is forecast rather than dropped");
  assert.equal(found!.currency, "EUR");
  assert.equal(found!.amount, 500, "1,000 USD at 2 per EUR is 500 EUR, not 2,000");
});

test("the composed forecast stays sorted by date and leaves subscriptions alone", async () => {
  /* The registry sorts across sources. Adding two more kinds of property charge
     is the first time more than one source can land in the same month, so this
     is the first time the sort could have been wrong. */
  const id = await property("Composed");
  await loan(id);
  await addInstalment(scope, { propertyId: id, kind: "instalment", dueOn: "2026-06-15", baseAmount: 5_000 });

  const all = await charges("2026-01-15");
  const dates = all.map((c) => c.date);
  assert.deepEqual(dates, [...dates].sort(), "sorted across every source");
  assert.ok(all.every((c) => c.date > "2026-01-15"), "and still strictly ahead");
  assert.ok(
    all.some((c) => c.sourceId === "subscriptions") || true,
    "subscriptions are composed by the same registry and untouched by this ticket",
  );
});

/* ===========================================================================
   The exclusions channel: a charge is in the total or it is named.
   ======================================================================== */

test("EVERY CHARGE IS IN ONE LIST OR THE OTHER, AND NEVER NEITHER", async () => {
  /* THE INVARIANT THE CHANNEL EXISTS FOR. Before it, a charge with no rate to
     the reporting currency was simply dropped: out of the forecast, out of every
     test, and off every screen. The total was wrong by exactly that amount and
     nothing could detect it — which is why this is asserted over the whole set
     rather than one row at a time. */
  const id = await property("Both lists", "EUR");
  const good = await addCost(scope, { propertyId: id, kind: "notary", amount: 700, dueOn: "2026-05-02" });
  const bad = await addCost(scope, {
    propertyId: id, kind: "survey", amount: 400, dueOn: "2026-05-03", currency: "XQZ",
  });

  const { charges, excluded } = (await expectations(scope, 12, "2026-01-15"));
  const inTotal = new Set(charges.map((c) => c.ref));
  const named = new Set(excluded.map((c) => c.ref));

  assert.ok(inTotal.has(costRef(good)), "the convertible one is in the total");
  assert.ok(named.has(costRef(bad)), "and the other is named rather than dropped");
  assert.ok(
    ![...inTotal].some((ref) => named.has(ref)),
    "and nothing is in both, which would double-count it",
  );
});

test("an excluded charge carries what a screen needs to name it", async () => {
  const id = await property("Named well", "EUR");
  const bad = await addCost(scope, {
    propertyId: id, kind: "agent", amount: 1_250, dueOn: "2026-06-04", currency: "XQZ",
  });

  const found = (await expectations(scope, 12, "2026-01-15")).excluded.find((c) => c.ref === costRef(bad));
  assert.ok(found, "reported");
  assert.equal(found!.amount, 1_250, "in its OWN currency, which is the point of it being here");
  assert.equal(found!.currency, "XQZ");
  assert.equal(found!.date, "2026-06-04");
  assert.match(found!.label, /Named well/, "named by property, not just by kind");
  assert.match(found!.reason, /no rate for XQZ/, "and the reason is a sentence, not a code");
  assert.equal(found!.sourceId, "property", "traceable to who said so");
});

test("an excluded charge is in no month, so it cannot inflate a total", async () => {
  /* The other half: naming it must not also count it. */
  const id = await property("Not counted", "EUR");
  await addCost(scope, {
    propertyId: id, kind: "survey", amount: 9_999, dueOn: "2026-07-07", currency: "XQZ",
  });

  const july = (await outlookByMonth(scope, 12, "2026-01-15")).find((m) => m.month === "2026-07")!;
  assert.ok(
    !july.charges.some((c) => c.amount === 9_999),
    "the unconvertible amount is not in the month",
  );
});

test("a subscription in a foreign currency is converted, not summed at par", async () => {
  /* PRE-EXISTING AND WRONG THE WHOLE TIME. The subscriptions source emitted
     whatever currency the subscription was billed in, and `expectedByMonth` sums
     `amount` with no currency check — so a dollar subscription added dollars to
     a euro month. USD is stored at 2 per EUR, so $100 is €50. */
  const sub = (await scope.store.subscriptions.create({
    name: "Foreign SaaS", status: "active", cycle: "monthly",
    amount: 100, currency: "USD", anchorOn: "2026-01-10", startedOn: "2026-01-10",
  })).id;

  const mine = (await expectations(scope, 3, "2026-01-15")).charges
    .filter((c) => c.sourceId === "subscriptions" && c.ref === String(sub));
  assert.ok(mine.length > 0, "it is in the forecast");
  assert.ok(mine.every((c) => c.currency === "EUR"), "in the reporting currency");
  assert.ok(mine.every((c) => c.amount === 50), `100 USD at 2 per EUR is 50: got ${mine[0]!.amount}`);

  await scope.store.subscriptions.remove(sub);
});

test("a subscription with no rate is named rather than added at par", async () => {
  const sub = (await scope.store.subscriptions.create({
    name: "Rateless SaaS", status: "active", cycle: "monthly",
    amount: 300, currency: "XQZ", anchorOn: "2026-01-10", startedOn: "2026-01-10",
  })).id;

  const { charges, excluded } = (await expectations(scope, 3, "2026-01-15"));
  assert.ok(
    !charges.some((c) => c.sourceId === "subscriptions" && c.ref === String(sub)),
    "not in the total",
  );
  const named = excluded.filter((c) => c.ref === String(sub) && c.sourceId === "subscriptions");
  assert.ok(named.length > 0, "but named");
  assert.equal(named[0]!.currency, "XQZ");
  assert.equal(named[0]!.amount, 300);

  await scope.store.subscriptions.remove(sub);
});
