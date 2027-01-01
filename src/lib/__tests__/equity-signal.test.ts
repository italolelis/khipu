import assert from "node:assert/strict";
import { test } from "node:test";
import { equitySignals } from "@/lib/equity-signal";
import type { Assumption, Grant, GrantState, VestingTerms } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   Employer equity on the overview: a cliff coming up, a Share price gone stale.

   WHAT THIS GUARDS IS SILENCE AS MUCH AS SPEECH. Equity is outside net worth and
   outside "on the table", so a finding that quoted a currency figure would put a
   conditional guess on the page the reader trusts most. Every case that speaks
   also asserts there is no `annualValue` and no money in the words; every case
   that stays quiet is a way the finding could have been wrong about a Grant that
   was over, unscheduled or unpriced.

   LITERAL INPUTS, NOT THE RECORDS: the clock is an argument (`asOf`), so "the
   day before" and "the day after" a boundary are just two strings.
--------------------------------------------------------------------------- */

const ASOF = "2026-08-21";
/** Four years, one-year cliff, quarterly after, and the cliff is a year behind ASOF. */
const TERMS: VestingTerms = {
  start: "2024-10-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 3,
};
const ROUND: Assumption = { sharePrice: 5, currency: "EUR", on: "2026-06-01", source: "round" };

let seq = 0;
function grant(over: Partial<Grant> = {}): Grant {
  seq += 1;
  return {
    id: seq, employerId: 1, employer: "Acme GmbH", kind: "vsop",
    units: 480, grantedOn: "2024-10-01", currency: "EUR", strike: 0, hurdle: null,
    note: null, leftOn: null, vesting: TERMS, stated: [],
    state: "live", stateReason: null, liquidations: [],
    ...over,
  };
}
const employer = (assumption: Assumption | null, id = 1) => ({ id, assumption });
const read = (grants: Grant[], assumption: Assumption | null = ROUND, asOf = ASOF) =>
  equitySignals(grants, [employer(assumption)], asOf);

/** A schedule whose cliff falls `days` after ASOF (2026-08-21). */
const cliffIn = (cliffDate: string): VestingTerms => ({
  start: cliffDate.replace(/^\d{4}/, (y) => String(Number(y) - 1)),
  cliffMonths: 12, totalMonths: 48, intervalMonths: 3,
});

const noMoney = (s: { title: string; detail: string; basedOn: string[]; action?: string }) => {
  const text = [s.title, s.detail, s.action ?? "", ...s.basedOn].join(" ");
  assert.doesNotMatch(text, /[€$£]|\bEUR\b|\bUSD\b|\bGBP\b/, `a currency leaked into: ${text}`);
  assert.doesNotMatch(text, /NaN|undefined|Infinity/, `a placeholder reached: ${text}`);
};

/* --------------------------------- the cliff -------------------------------- */

test("a cliff inside 90 days is one medium finding with its date and Units, no money", () => {
  const g = grant({ vesting: cliffIn("2026-10-15") });
  const [s, ...rest] = read([g], null);

  assert.equal(rest.length, 0);
  assert.equal(s!.id, `equity-cliff-${g.id}`);
  assert.equal(s!.domain, "equity");
  assert.equal(s!.severity, "medium");
  assert.equal(s!.annualValue, undefined);
  assert.equal(s!.href, `/equity/${g.id}`);
  assert.match(s!.title, /2026-10-15/);
  assert.match(s!.detail, /120 Units/);
  assert.match(s!.detail, /Acme GmbH/);
  noMoney(s!);
});

test("the 90th day speaks and the 91st does not", () => {
  // 2026-08-21 + 90 days = 2026-11-19
  assert.equal(read([grant({ vesting: cliffIn("2026-11-19") })], null).length, 1);
  assert.equal(read([grant({ vesting: cliffIn("2026-11-20") })], null).length, 0);
});

test("a cliff that fell today has landed, and is not ahead", () => {
  assert.deepEqual(read([grant({ vesting: cliffIn("2026-08-21") })], null), []);
});

test("a cliff already behind is silent", () => {
  assert.deepEqual(read([grant({ vesting: cliffIn("2026-01-15") })], null), []);
});

test("a plan with no cliff, or no schedule at all, is silent", () => {
  assert.deepEqual(
    read([grant({ vesting: { ...cliffIn("2026-10-15"), cliffMonths: 0 } })], null), []);
  assert.deepEqual(read([grant({ vesting: null })], null), []);
});

test("typed Tranches carry no cliff, so they are silent", () => {
  const g = grant({
    vesting: null,
    stated: [{ vestsOn: "2026-10-15", units: 100 }, { vestsOn: "2027-10-15", units: 380 }],
  });
  assert.deepEqual(read([g], null), []);
});

test("a Grant in any ended state is silent, whatever its cliff", () => {
  for (const state of ["liquidated", "cancelled", "expired"] as GrantState[]) {
    assert.deepEqual(
      read([grant({ vesting: cliffIn("2026-10-15"), state })], null), [], state);
  }
});

test("a partially liquidated Grant is still running, so its cliff speaks", () => {
  const g = grant({ vesting: cliffIn("2026-10-15"), state: "partially-liquidated" });
  assert.equal(read([g], null).length, 1);
});

test("a reader who has left before the cliff never reaches it", () => {
  const g = grant({ vesting: cliffIn("2026-10-15"), leftOn: "2026-09-01" });
  assert.deepEqual(read([g], null), []);
});

test("a leaving date after the cliff does not stop it", () => {
  const g = grant({ vesting: cliffIn("2026-10-15"), leftOn: "2026-12-01" });
  assert.equal(read([g], null).length, 1);
});

test("a cliff that is the whole plan vests every Unit, and says so", () => {
  const g = grant({
    units: 300, vesting: { start: "2025-10-15", cliffMonths: 12, totalMonths: 12, intervalMonths: 12 },
  });
  const [s] = read([g], null);
  assert.match(s!.detail, /300 Units/);
});

test("one Unit is singular", () => {
  const g = grant({
    units: 1, vesting: { start: "2025-10-15", cliffMonths: 12, totalMonths: 12, intervalMonths: 12 },
  });
  const [s] = read([g], null);
  assert.match(s!.detail, /\b1 Unit\b(?!s)/);
});

test("a fractional cliff prints the Unit count the Grant page prints, to two places", () => {
  /* 1,000.05 Units over a quarter of the plan is 250.0125 at the cliff. The Grant's page
     formats every tranche to two places, so the overview must say 250.01, not 250.0125. */
  const [s] = read([grant({ units: 1000.05, vesting: cliffIn("2026-10-15") })], null);
  assert.match(s!.detail, /250\.01 Units/);
  assert.doesNotMatch(s!.detail, /250\.0125/);
  assert.ok(s!.basedOn.includes("250.01 Units at the cliff"));
});

/* ------------------------------ the stale price ----------------------------- */

const priced = (on: string, over: Partial<Assumption> = {}): Assumption =>
  ({ ...ROUND, on, ...over });

test("a price past the default 365 days is one low finding naming its date and source", () => {
  const g = grant();
  const [s, ...rest] = read([g], priced("2025-06-01", { source: "secondary" }));

  assert.equal(rest.length, 0);
  assert.equal(s!.id, `equity-stale-price-${g.id}`);
  assert.equal(s!.domain, "equity");
  assert.equal(s!.severity, "low");
  assert.equal(s!.annualValue, undefined);
  assert.equal(s!.href, `/equity/${g.id}`);
  assert.match(s!.title, /Acme GmbH/);
  assert.match(s!.detail, /2025-06-01/);
  assert.match(s!.detail, /secondary offer/i);
  noMoney(s!);
});

test("each source is named in the reader's words", () => {
  const word = (source: Assumption["source"]) =>
    read([grant()], priced("2025-01-01", { source }))[0]!.detail;
  assert.match(word("round"), /round price/i);
  assert.match(word("estimate"), /estimate/i);
});

test("a price exactly 365 days old is still current; a day over is stale", () => {
  assert.deepEqual(read([grant()], priced("2025-08-21")), []);
  assert.equal(read([grant()], priced("2025-08-20")).length, 1);
});

test("the reader's price age governs the finding, as it governs the Grant page", () => {
  // 2026-05-01 is 112 days before ASOF: current at the default, stale at 90 days.
  const price = priced("2026-05-01");
  assert.deepEqual(read([grant()], price), [], "silent under the 365-day default");
  const [s, ...rest] = equitySignals([grant()], [employer(price)], ASOF, 90);
  assert.equal(rest.length, 0);
  assert.equal(s!.severity, "low");
  assert.match(s!.title, /3 months old/);
  assert.match(s!.detail, /older than the 90 days/);
  assert.ok(s!.basedOn.includes("older than 90 days"));
  noMoney(s!);
  // Exactly the limit is still current, matching `stalenessOf`.
  assert.deepEqual(equitySignals([grant()], [employer(priced("2026-05-23"))], ASOF, 90), []);
  assert.equal(equitySignals([grant()], [employer(priced("2026-05-22"))], ASOF, 90).length, 1);
});

test("a recent price is silent", () => {
  assert.deepEqual(read([grant()], priced("2026-06-01")), []);
});

test("a provisional what-if is silent however old its borrowed date", () => {
  assert.deepEqual(read([grant()], priced("2020-01-01", { provisional: true })), []);
});

test("a Grant with no price is silent: that is a gap in the data, shown elsewhere", () => {
  assert.deepEqual(read([grant()], null), []);
});

test("a Grant in an ended state is silent: no price can make it worth anything", () => {
  for (const state of ["liquidated", "cancelled", "expired"] as GrantState[]) {
    assert.deepEqual(read([grant({ state })], priced("2020-01-01")), [], state);
  }
});

test("a price the Grant cannot use is not one its Scenario rests on", () => {
  // The price is in another currency, so the Scenario is withheld, not stale.
  assert.deepEqual(read([grant()], priced("2020-01-01", { currency: "USD" })), []);
  // No vesting schedule: the Scenario has nothing to multiply the price by.
  assert.deepEqual(read([grant({ vesting: null })], priced("2020-01-01")), []);
});

/* -------------------------------- both, and order --------------------------- */

test("a Grant can have both findings, one per fact", () => {
  const g = grant({ vesting: cliffIn("2026-10-15") });
  const out = read([g], priced("2024-01-01"));
  assert.deepEqual(out.map((s) => s.id).sort(), [`equity-cliff-${g.id}`, `equity-stale-price-${g.id}`]);
});

test("findings come out sorted by id whatever order the Grants arrive in", () => {
  const a = grant({ vesting: cliffIn("2026-10-15") });
  const b = grant({ vesting: cliffIn("2026-10-16") });
  const c = grant({ vesting: cliffIn("2026-10-17") });
  const ids = (gs: Grant[]) => read(gs, null).map((s) => s.id);

  assert.deepEqual(ids([c, a, b]), ids([a, b, c]));
  assert.deepEqual(ids([a, b, c]), [a, b, c].map((g) => `equity-cliff-${g.id}`));
});

test("ids sort by Grant number, not by digit string", () => {
  const low = grant({ id: 9, vesting: cliffIn("2026-10-15") });
  const high = grant({ id: 10, vesting: cliffIn("2026-10-15") });
  assert.deepEqual(read([high, low], null).map((s) => s.id), ["equity-cliff-9", "equity-cliff-10"]);
});

test("each Grant is priced by its own employer", () => {
  const stale = grant({ employerId: 1 });
  const fresh = grant({ employerId: 2, employer: "Beta AG" });
  const out = equitySignals(
    [stale, fresh],
    [employer(priced("2024-01-01"), 1), employer(priced("2026-07-01"), 2)],
    ASOF,
  );
  assert.deepEqual(out.map((s) => s.id), [`equity-stale-price-${stale.id}`]);
});

test("no Grants, no findings", () => {
  assert.deepEqual(equitySignals([], [], ASOF), []);
});
