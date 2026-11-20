import assert from "node:assert/strict";
import { test } from "node:test";
import { heroOf, mockNavigation, pageContract, privacyContract, reading, render, tiles } from "./render";

mockNavigation("/equity/grant/1");

const { GrantDetail } = await import("@/views/GrantDetail");
const { scenarioOf } = await import("@/lib/equity");
import type { Assumption, Grant } from "@/lib/equity";
import type { ScenarioRow } from "@/lib/equity-present";
import type { EmployerRow } from "@/lib/equity-records";

/* ---------------------------------------------------------------------------
   One grant, and every rule the section is built on, on one page.

   THE BROWSER TEST FOR THIS ROUTE COULD NOT REACH IT WITHOUT A GRANT. It walked
   `/equity`, clicked the first record and skipped when there was none — so on CI
   it never ran, and locally it ran against whichever grant happened to be first.
   A grant with no vesting schedule, a grant priced in a currency with no rate, a
   grant whose price predates a funding round: three states that decide what this
   page is allowed to claim, none of them arrangeable by clicking.

   THE SCENARIO IS COMPUTED BY THE REAL FUNCTION. `scenarioOf(grant, assumption,
   asOf)` is pure, so the fixture is a grant and a price and the figure under test
   is the one the app would produce — a hand-written `Scenario` would let this
   file agree with itself about a number the app computes differently.

   AND THE WORD "value" NEVER APPEARS WITHOUT "Scenario" IN FRONT OF IT. That was
   its own browser test, sweeping the rendered text of two routes; it is a claim
   about a string, so it is here, where the withheld case can be asserted too.
--------------------------------------------------------------------------- */

const assumption = (over: Partial<Assumption> = {}): Assumption => ({
  sharePrice: 12.5, currency: "EUR", on: "2026-03-31", source: "round",
  fullyDilutedShares: 20_000_000,
  ...over,
});

const grant = (over: Partial<Grant> = {}): Grant => ({
  id: 1, employerId: 1, employer: "Acme GmbH", kind: "vsop",
  units: 4_000, grantedOn: "2023-07-01", currency: "EUR",
  strike: null, hurdle: null, note: null, leftOn: null,
  vesting: { start: "2023-07-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 1 },
  state: "live", stateReason: null, liquidations: [], stated: [],
  ...over,
});

const employer = (over: Partial<EmployerRow> = {}): EmployerRow => ({
  id: 1, name: "Acme GmbH", where: "Berlin", note: null, grants: 1,
  leftOn: null, website: "acme.example",
  price: {
    sharePrice: 12.5, valuation: null, fullyDilutedShares: 20_000_000,
    currency: "EUR", on: "2026-03-31", source: "round",
  },
  assumption: assumption(),
  news: { watching: false, checkedAt: null, events: [] },
  ...over,
});

const ASOF = "2026-08-29";

const row = (g: Grant, a: Assumption | null): ScenarioRow => {
  const scenario = scenarioOf(g, a, ASOF);
  return {
    grant: g, scenario,
    baseValue: scenario.value, baseIfYouStay: scenario.ifYouStay,
  };
};

const draw = (opts: { grant?: Grant; employer?: EmployerRow; priceAgeDays?: number } = {}) => {
  const g = opts.grant ?? grant();
  const e = opts.employer ?? employer();
  return render(
    <GrantDetail
      data={{
        row: row(g, e.assumption), employer: e, baseCurrency: "EUR", asOf: ASOF,
        employers: [e], candidates: [], aiConnected: false,
        priceAgeDays: opts.priceAgeDays ?? 365,
      }}
      currencies={[]}
    />,
  );
};

test("THE PAGE CONTRACT: with a figure and with none", () => {
  pageContract(draw(), "/equity/grant/1");
  pageContract(
    draw({ employer: employer({ assumption: null, price: { sharePrice: null, valuation: null, fullyDilutedShares: null, currency: null, on: null, source: null } }) }),
    "/equity/grant/1, no price on file",
  );
});

test("THE HERO IS A SCENARIO VALUE, and the word 'value' never appears without it", () => {
  const html = draw();
  const read = reading(html);
  const hero = heroOf(html);
  assert.ok(hero);

  assert.match(read, /Scenario value/);
  for (const m of read.matchAll(/\bvalues?\b/gi)) {
    const before = read.slice(Math.max(0, m.index - 40), m.index);
    assert.match(before, /Scenario\s*$|Scenario [^.]*$/i,
      `"${m[0]}" appears without "Scenario" in front of it: …${before}${m[0]}`);
  }
  assert.notEqual(hero.value, "");
});

test("AND THE ASSUMPTION IS UNDER THE FIGURE, WITH ITS DATE AND ITS PROVENANCE", () => {
  /* This is the number a reader would screenshot, so the guess it rests on has to
     be in the same glance. */
  const read = reading(draw());

  assert.match(read, /IF a share were worth €12\.50/);
  assert.match(read, /as at 2026-03-31/);
  assert.match(read, /Not part of net worth/);
});

test("WITH NO PRICE THE HERO IS THE EMPLOYER'S NAME AND A REASON, never a bare figure", () => {
  /* `scenarioOf` withholds and says why; the label falls back to the company, so
     the page never sets the word "value" over a dash. */
  const html = draw({
    employer: employer({
      assumption: null,
      price: { sharePrice: null, valuation: null, fullyDilutedShares: null, currency: null, on: null, source: null },
    }),
  });
  const hero = heroOf(html);
  assert.ok(hero);

  assert.ok(hero.withheld);
  assert.ok(hero.reason.length > 8, "a withheld hero owes the reader a sentence");
  assert.match(reading(html), /Acme GmbH/);
  assert.doesNotMatch(reading(html), /Scenario value/);
});

test("A PRICE IN ANOTHER CURRENCY IS WITHHELD RATHER THAN SUBTRACTED FROM", () => {
  /* Subtracting a strike in one currency from a price in another produces a
     number that means nothing and looks entirely fine. */
  const html = draw({
    grant: grant({ currency: "USD", strike: 2 }),
    employer: employer({ assumption: assumption({ currency: "EUR" }) }),
  });
  const hero = heroOf(html);
  assert.ok(hero);

  assert.ok(hero.withheld);
  assert.doesNotMatch(hero.value, /\d/);
});

test("VESTED AND UNVESTED ARE COUNTS, AND THE UNVESTED ONE CARRIES ITS CONDITION", () => {
  /* "Unvested" alone is a promise. The label says "if you stay" and the note says
     it again, because the tile is read on its own. */
  const byLabel = new Map(tiles(draw()).map((t) => [t.label, t]));

  const vested = byLabel.get("Vested");
  assert.ok(vested);
  assert.match(vested.value, /units$/);
  assert.match(vested.reason, /^$/);

  const unvested = byLabel.get("Unvested if you stay");
  assert.ok(unvested);
  assert.match(unvested.value, /units$/);
  assert.match(reading(draw()), /conditional on staying employed/);
});

test("NO SCHEDULE MEANS NO COUNTS, and both tiles say so rather than showing zero units", () => {
  const byLabel = new Map(tiles(draw({ grant: grant({ vesting: null }) })).map((t) => [t.label, t]));

  const vested = byLabel.get("Vested");
  assert.ok(vested);
  assert.ok(vested.withheld);
  assert.match(vested.reason, /no vesting schedule on file/);
  assert.ok(byLabel.get("Unvested if you stay")?.withheld);
});

test("OWNERSHIP IS DERIVED FROM THE SHARE COUNT, and withheld in a sentence that fits the tile", () => {
  /* The first version of this reason ran past the edge and was clipped mid-word —
     a withheld reason nobody can read is the dash it was written to replace. */
  const withCount = new Map(tiles(draw()).map((t) => [t.label, t]));
  assert.equal(withCount.get("Of the company")?.withheld, false);
  assert.match(reading(draw()), /derived from the share count/);

  const without = new Map(tiles(draw({
    employer: employer({ assumption: assumption({ fullyDilutedShares: null }) }),
  })).map((t) => [t.label, t]));
  const tile = without.get("Of the company");
  assert.ok(tile);
  assert.ok(tile.withheld);
  assert.equal(tile.reason, "needs a fully-diluted share count");
  assert.ok(tile.reason.length < 40, "a reason that does not fit is a reason nobody reads");
});

test("IF YOU STAY IS APART FROM THE FIGURE ABOVE, AND ASSUMES NO GROWTH", () => {
  /* The comparable's "estimated value by end of vesting" implies a share price
     4.25× the one on file, applied silently. This is the same units at the same
     price, and the difference between the two numbers IS somebody's growth
     model. */
  const read = reading(draw());

  assert.match(read, /If you stay/);
  assert.match(read, /Every unit, vested or not, at the price on file/);
  assert.match(read, /The second assumption — that you stay — is why this is apart from the figure above/);
  assert.match(read, /nothing here assumes the company grows/);
});

test("and the count it is figured over is what is still held, not the grant's total", () => {
  /* Those differ the moment anything is liquidated, and two numbers labelled
     "all N units" on one card is the failure this section has made four times. */
  const read = reading(draw({
    grant: grant({
      liquidations: [{
        id: 1, units: 1_000, amount: 12_000, gross: 15_000, currency: "EUR",
        receivedOn: "2026-05-01", dueOn: null, transactionId: null, note: null,
      }],
    }),
  }));

  assert.match(read, /3,000 units still held/);
  assert.doesNotMatch(read, /4,000 units still held/);
});

test("A PRICE THAT PREDATES A FUNDING ROUND SAYS WHICH ROUND AND HOW OLD IT IS", () => {
  /* "May be stale" with no date is interesting rather than actionable — and the
     notice belongs directly under the figure it qualifies, not beside the card
     that found the round. */
  const read = reading(draw({
    employer: employer({
      news: {
        watching: true, checkedAt: "2026-08-20",
        events: [{
          id: 1, employerId: 1, on: "2026-06-15", event: "a Series C",
          url: "https://example.com/acme-series-c",
          /* THE SENTENCE THE CLAIM CAME FROM, verbatim and required — an event
             nobody can open is a rumour with a date. */
          source: "Acme has closed a €40m Series C led by Example Ventures.",
          valuation: null, valuationCurrency: null, foundAt: "2026-08-20",
        }],
      },
    }),
  }));

  assert.match(read, /Acme GmbH announced a Series C/);
  assert.match(read, /the price this page is figured\s*from is from/);
  assert.match(read, /so it cannot account\s*for it/);
  assert.match(read, /Nothing here has been changed/);
});

test("and an old price with no news says only what it can — that nothing refreshes it", () => {
  const read = reading(draw({
    employer: employer({ assumption: assumption({ on: "2024-01-15" }) }),
    priceAgeDays: 365,
  }));

  assert.match(read, /The price this page is figured from is from/);
  assert.match(read, /Nothing refreshes it and nothing can/);
  assert.doesNotMatch(read, /announced/);
});

test("A GRANT THAT ENDED WITH NOTHING SAYS WHICH NOTHING IT IS", () => {
  /* The figure is nought whatever the share price is, and a reader whose plan was
     wound up does not want to be shown what it WOULD have come to. */
  const html = draw({
    grant: grant({ state: "cancelled", stateReason: "bad leaver" }),
  });
  const read = reading(html);

  assert.match(read, /bad leaver/i);
  assert.doesNotMatch(read, /€50,000/, "the figure it would have come to is not shown");
});

/* PRIVACY MODE (khipu-private#369): the populated fixture, read with privacy on. */
test("PRIVACY: every amount is behind <Money>", (t) => privacyContract(t, "/equity/[id]", () => draw()));
