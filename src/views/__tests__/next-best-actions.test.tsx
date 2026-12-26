import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { element, mockNavigation, reading, render } from "./render";

mockNavigation("/");

const { Attention } = await import("@/components/overview/Cockpit");
const { Insights } = await import("@/views/Insights");
const { scopeFor } = await import("@/lib/scope");
const { saveProfile } = await import("@/lib/profile");
const { computeSignals } = await import("@/lib/signals");
const { createPension } = await import("@/services/pensions");
const { getOverview } = await import("@/services/overview");
const { sessionContext } = await import("@/services/operation");
const { createToken } = await import("@/services/tokens");
const { addCost, addLoan, createProperty } = await import("@/lib/property");
const { createEmployer, createGrant } = await import("@/lib/equity-records");
const { addDays } = await import("@/lib/subscriptions/cadence");
const { addMonths } = await import("@/lib/holding-period");
const { callApi } = await import("@/api/__tests__/harness");

/* ---------------------------------------------------------------------------
   NEXT BEST ACTIONS, PROVEN END TO END (spec khipu-private#360, close-out khipu-private#365).

   Each area's own file proves its judgement over literals and its wiring on the
   test store. What none of them can say is the promise the spec made to the
   reader: that one household with a late bill, a rate about to reset and an
   employer cliff gets ALL of it, on the three surfaces
   that carry findings, with the overview's ranking exactly as it was. So this is
   one store, read through the real Operation, drawn by the real components and
   fetched over the real API.

   THE RANKING IS ASSERTED AGAINST LITERALS, NOT AGAINST THE RULE RESTATED: a
   cash finding worth money, two critical late-bill findings and a high rate
   reset fill the four cards in that order. Equity's findings are medium and
   low, so they must NOT be cards and must still be on `/insights`: the
   overview's rule did not move to make room for a new area.

   THE HOUSEHOLD ALSO HAS A RETIREMENT GAP, and no finding may come of it. The
   retirement signal left core with Goals and the Retirement reading (#173); a
   pension and a retirement target are still recorded, so this is the store on
   which a leftover producer would show.

   Dates are relative to the real clock because `buildSignals` reads it. All
   figures are invented.
--------------------------------------------------------------------------- */

const today = new Date().toISOString().slice(0, 10);
const scope = scopeFor(randomUUID());
const ctx = sessionContext(scope);
await scope.store.users.ensure({ email: `nba-closeout-${scope.userId}@example.invalid` });

/* Cash worth money: a balance earning nothing is the one finding that carries an `annualValue`.
   The rate is STATED as 0: an account with no rate entered claims no forgone yield. */
const account = await scope.store.accounts.create({
  sourceKey: `manual-main-${scope.userId}`, name: "Everyday", institution: null, kind: "checking", currency: "EUR",
  interestRate: 0,
});
await scope.store.balances.record({ accountId: account.id, date: today, balance: 5_000 });

/* Property: one flat with two late bills and a rate ending in four months, one with a late bill. */
const flat = await createProperty(scope, {
  name: "Closeout Flat", countryCode: "DE", purchasePrice: 400_000,
  contractDate: addMonths(today, -30), currency: "EUR",
});
await addCost(scope, { propertyId: flat, kind: "notary", amount: 1_800, dueOn: addDays(today, -12) });
await addCost(scope, { propertyId: flat, kind: "registry", amount: 200, dueOn: addDays(today, -3) });
const mortgage = await addLoan(scope, {
  propertyId: flat, name: "Closeout Mortgage", principal: 250_000, annualRate: 3.1,
  method: "annuity", termMonths: 300, firstPaymentOn: addMonths(today, -24),
  fixedUntil: addMonths(today, 4),
});
const cabin = await createProperty(scope, {
  name: "Closeout Cabin", countryCode: "DE", purchasePrice: 150_000,
  contractDate: addMonths(today, -20), currency: "EUR",
});
await addCost(scope, { propertyId: cabin, kind: "notary", amount: 900, dueOn: addDays(today, -5) });

/* Retirement: 100k against 2,000 a month, 30 years out, is under half the target. This
   was a high finding while the retirement signal existed (#173 removed it). */
await saveProfile(scope, {
  preferences: { targetRetirementIncome: 2_000, withdrawalRate: 4, expectedRealReturn: 0, retirementDate: "2099-01-01" },
});
await createPension(ctx, { name: "Policy", currentValue: 100_000, valueDate: "2025-03-31" });

/* Equity: a cliff on the first of a month between one and two months ahead, behind a 13-month-old price. */
const cliffDay = addMonths(`${today.slice(0, 7)}-01`, 2);
const staleDay = addMonths(today, -13);
const employerId = await createEmployer(scope, {
  name: "Closeout GmbH", price: { sharePrice: 5, currency: "EUR", on: staleDay, source: "round" },
});
const grantId = await createGrant(scope, {
  employerId, kind: "vsop", units: 480, grantedOn: addMonths(cliffDay, -12), currency: "EUR",
  vesting: { start: addMonths(cliffDay, -12), cliffMonths: 12, totalMonths: 48, intervalMonths: 3 },
});

const NEW_IDS = [
  `property-${flat}-overdue`, `property-${cabin}-overdue`, `loan-${mortgage}-fixed-rate`,
  `equity-cliff-${grantId}`, `equity-stale-price-${grantId}`,
];

const overview = await getOverview(ctx, undefined);
const report = overview.signals;

test("every new area's findings are in the report, and none of them is worth money", () => {
  const found = report.worthAttention.filter((s) => ["property", "equity"].includes(s.domain));
  assert.deepEqual(found.map((s) => s.id).sort(), [...NEW_IDS].sort());
  for (const s of found) assert.equal(s.annualValue, undefined, `${s.id} carries a value`);
  assert.deepEqual(report.worthMoney.map((s) => s.id), ["idle-cash"], "something new reached the money group");
  assert.equal(report.totalOnTheTable, report.worthMoney[0]!.annualValue, "the headline total moved");
});

test("NO GOAL OR RETIREMENT FINDING IS PRODUCED, though a pension and a retirement target are recorded", () => {
  const all = [...report.worthMoney, ...report.worthAttention];
  assert.deepEqual(all.filter((s) => /retirement|goal/i.test(`${s.id} ${s.domain}`)).map((s) => s.id), []);
});

test("A CRITICAL PROPERTY FINDING IS AN ATTENTION CARD WITH THE PROPERTY ICON, and the ranking is unchanged", () => {
  const html = render(<Attention data={overview} />);
  const cards = [...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1]!);

  /* Money first; then critical before high; four at most. The two late bills are
     critical and tie, so they come in id order. */
  assert.equal(cards.length, 4, "more or fewer than four cards");
  assert.deepEqual(cards.slice(0, 3), [
    "idle-cash", ...[`property-${flat}-overdue`, `property-${cabin}-overdue`].sort(),
  ]);
  assert.equal(cards[3], `loan-${mortgage}-fixed-rate`, "the fourth card is not the high finding");
  assert.ok(!cards.some((id) => id.startsWith("equity-")), "a medium or low finding took a card");

  const card = element(html, `data-card="property-${flat}-overdue"`) ?? "";
  assert.match(card, /critical priority/);
  assert.equal(card.match(/data-domain="([^"]*)"/)?.[1], "property");
  const svg = card.match(/<svg[^>]*role="img"[^>]*>/)?.[0] ?? "";
  assert.equal(svg.match(/aria-label="([^"]*)"/)?.[1], "Property");
  assert.ok(svg.match(/lucide-[a-z0-9-]+/), "the card drew no icon");
  assert.match(reading(html), /4 things worth your attention/);
});

test("EVERY NEW FINDING IS ON /insights, each marked with its area", () => {
  const html = render(<Insights report={report} advice={null} aiConnected={false} />);
  const read = reading(html);
  for (const s of report.worthAttention.filter((x) => NEW_IDS.includes(x.id))) {
    assert.ok(read.includes(s.title), `${s.id} is not on /insights`);
  }
  /* The areas are counted as the accessible names their icons carry: three
     property findings, two equity. */
  const named = (label: string) => [...html.matchAll(new RegExp(`role="img"[^>]*aria-label="${label}"`, "g"))].length;
  assert.equal(named("Property"), 3);
  assert.equal(named("Equity"), 2);
});

test("GET /signals RETURNS THE NEW AREAS FOR THE SAME DATA, as upper-case enum values", async () => {
  const token = await createToken(ctx, { signIn: { auth: "off" }, name: "agent", permissions: ["khipu.read"] });
  const r = await callApi("GET", "/api/signals", { headers: { authorization: `Bearer ${token.secret}` } });
  assert.equal(r.status, 200);
  const wire = r.body as {
    worth_money: Array<{ id: string }>;
    worth_attention: Array<{ id: string; domain: string; annual_value?: unknown }>;
  };
  const byId = new Map(wire.worth_attention.map((s) => [s.id, s]));
  assert.deepEqual(
    NEW_IDS.map((id) => [id, byId.get(id)?.domain]),
    [
      [NEW_IDS[0], "PROPERTY"], [NEW_IDS[1], "PROPERTY"], [NEW_IDS[2], "PROPERTY"],
      [NEW_IDS[3], "EQUITY"], [NEW_IDS[4], "EQUITY"],
    ],
  );
  for (const id of NEW_IDS) assert.equal(byId.get(id)?.annual_value, undefined);
  assert.deepEqual(wire.worth_attention.map((s) => s.id), report.worthAttention.map((s) => s.id), "wire order is the page's");
  assert.deepEqual(wire.worth_money.map((s) => s.id), ["idle-cash"]);

  const again = await computeSignals(scope);
  assert.deepEqual(again.worthAttention.map((s) => s.id), report.worthAttention.map((s) => s.id), "ordering shuffled between loads");
});
