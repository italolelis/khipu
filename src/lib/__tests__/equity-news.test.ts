import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NEWS_SCHEMA, PRICE_AGES_AT_DAYS, newsFrom, stalenessOf,
  type FinancingEvent,
} from "@/lib/equity-news";
import type { Assumption } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   A financing round is news, not a number.

   THE THING THAT MUST NEVER HAPPEN is a dilution figure. An article stating a
   €400m valuation does not contain a fully-diluted share count, and that count is
   the denominator the whole payout rests on — so a derived one would be the least
   checkable number in the app, produced by the least accountable source in it.
   The first test below asserts the SCHEMA has nowhere to put one, because a rule
   enforced by remembering is a rule that lasts until the next model upgrade.

   EVERYTHING ELSE HERE IS THE SAME VALIDATION khipu-private#52 APPLIES TO A PLAN DOCUMENT: a
   claim survives only with a citation that can be opened and a date that can be
   placed. What differs is that a document is a file the reader handed over, and
   this is the open web — so the citation is a URL and the bar is higher, not
   lower.
--------------------------------------------------------------------------- */

const ASOF = "2026-06-01";

function event(over: Partial<FinancingEvent> = {}): FinancingEvent {
  return {
    id: 1, employerId: 1, event: "Series C", on: "2026-03-12",
    url: "https://example.invalid/series-c", source: "Acme announced a Series C.",
    valuation: null, valuationCurrency: null, foundAt: "2026-06-01",
    ...over,
  };
}

const raw = (...events: Array<Record<string, unknown>>) => ({ events });

/* --------------------------- the figure it refuses -------------------------- */

test("THE SCHEMA HAS NOWHERE TO PUT A SHARE COUNT OR A PERCENTAGE", () => {
  /* The enforcement is structural, not a convention. A model cannot return a
     field the schema does not declare while `strict: true` and
     `additionalProperties: false` hold — and both are asserted here, because
     dropping either would silently reopen the hole. */
  const item = NEWS_SCHEMA.schema.properties.events.items;
  assert.equal(item.additionalProperties, false, "extra properties would be accepted");

  const fields = Object.keys(item.properties);
  for (const forbidden of [
    "shares", "shareCount", "fullyDilutedShares", "dilution", "dilutionPct",
    "sharePrice", "pricePerShare", "ownership",
  ]) {
    assert.ok(!fields.includes(forbidden), `the schema offers "${forbidden}"`);
  }
  assert.deepEqual(fields.sort(),
    ["event", "on", "source", "url", "valuation", "valuationCurrency"],
    "the shape drifted — every added field is a figure the model may now invent");
});

test("a valuation survives, because the article stated it", () => {
  /* Half of a price. The reader supplies the share count, exactly as they do when
     typing a valuation in by hand — which is the whole reason the price on file
     takes a count rather than a haircut. */
  const [e] = newsFrom(raw({
    event: "Series C", on: "2026-03-12", url: "https://example.invalid/a",
    source: "Acme raised at a valuation of 400 million euros.",
    valuation: 400_000_000, valuationCurrency: "eur",
  }), ASOF);
  assert.equal(e!.valuation, 400_000_000);
  assert.equal(e!.valuationCurrency, "EUR", "normalised, so a form can use it");
});

test("A VALUATION WITH NO CURRENCY IS NOT A FIGURE", () => {
  /* "400 million" of what. Guessing the reader's own currency would put a price
     per share out by an exchange rate, silently, on the one input the Scenario
     multiplies by. */
  const [e] = newsFrom(raw({
    event: "Series C", on: "2026-03-12", url: "https://example.invalid/a",
    source: "Acme raised at a valuation of 400 million.",
    valuation: 400_000_000, valuationCurrency: null,
  }), ASOF);
  assert.equal(e!.valuation, null);
  assert.equal(e!.valuationCurrency, null);
  assert.equal(e!.event, "Series C", "and the EVENT still stands — that is the news");
});

test("a nonsense valuation is dropped rather than shown", () => {
  for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, "400m"]) {
    const [e] = newsFrom(raw({
      event: "Series C", on: "2026-03-12", url: `https://example.invalid/${String(bad)}`,
      source: "sentence", valuation: bad, valuationCurrency: "EUR",
    }), ASOF);
    assert.equal(e!.valuation, null, `${String(bad)} was offered as a valuation`);
  }
});

/* ------------------------------- the citation ------------------------------ */

test("AN EVENT NOBODY CAN OPEN IS A RUMOUR WITH A DATE", () => {
  for (const url of ["", "example.invalid", "javascript:alert(1)", "ftp://x/y", "not a url"]) {
    assert.deepEqual(newsFrom(raw({
      event: "Series C", on: "2026-03-12", url,
      source: "sentence", valuation: null, valuationCurrency: null,
    }), ASOF), [], `${JSON.stringify(url)} passed as a citation`);
  }
});

test("and neither is one with no sentence behind it", () => {
  assert.deepEqual(newsFrom(raw({
    event: "Series C", on: "2026-03-12", url: "https://example.invalid/a",
    source: "   ", valuation: null, valuationCurrency: null,
  }), ASOF), []);
});

test("A DATE THAT HAS NOT HAPPENED CANNOT MAKE A PRICE STALE", () => {
  /* A model that guessed the year, or an article about a plan rather than a
     round. Either way it would mark a current price stale against nothing. */
  for (const on of ["2026-06-02", "2027-01-01", "not-a-date", "", "2026-02-31"]) {
    assert.deepEqual(newsFrom(raw({
      event: "Series C", on, url: "https://example.invalid/a",
      source: "sentence", valuation: null, valuationCurrency: null,
    }), ASOF), [], `${JSON.stringify(on)} was accepted as an announcement date`);
  }
});

test("the same article twice is one event", () => {
  const out = newsFrom(raw(
    { event: "Series C", on: "2026-03-12", url: "https://example.invalid/a", source: "s", valuation: null, valuationCurrency: null },
    { event: "Series C round", on: "2026-03-13", url: "https://example.invalid/a", source: "s", valuation: null, valuationCurrency: null },
  ), ASOF);
  assert.equal(out.length, 1);
});

test("newest first, so the notice quotes the thing that changed most recently", () => {
  const out = newsFrom(raw(
    { event: "Seed", on: "2024-01-01", url: "https://example.invalid/seed", source: "s", valuation: null, valuationCurrency: null },
    { event: "Series C", on: "2026-03-12", url: "https://example.invalid/c", source: "s", valuation: null, valuationCurrency: null },
  ), ASOF);
  assert.deepEqual(out.map((e) => e.event), ["Series C", "Seed"]);
});

test("garbage in is an empty list, not a throw", () => {
  for (const bad of [null, undefined, {}, { events: "no" }, { events: [null, 3, "x"] }]) {
    assert.deepEqual(newsFrom(bad, ASOF), []);
  }
});

/* -------------------------------- staleness -------------------------------- */

const price = (on: string): Assumption =>
  ({ sharePrice: 10, currency: "EUR", on, source: "round" });

test("A PRICE DATED BEFORE A ROUND CANNOT ACCOUNT FOR THE ROUND", () => {
  /* The entire test is date against date. How big the round was is the number
     this feature refuses to reason about. */
  const s = stalenessOf(price("2025-06-01"), [event()], ASOF)!;
  assert.equal(s.stale, true);
  assert.equal(s.event?.event, "Series C");
});

test("…and a price set after it is not stale for it", () => {
  const s = stalenessOf(price("2026-04-01"), [event()], ASOF)!;
  assert.equal(s.event, null);
  assert.equal(s.stale, false, "recent, and nothing has happened since");
});

test("the newest missed event is the one named, not whichever came back first", () => {
  const s = stalenessOf(price("2023-01-01"), [
    event({ id: 1, event: "Seed", on: "2024-01-01" }),
    event({ id: 2, event: "Series C", on: "2026-03-12" }),
  ], ASOF)!;
  assert.equal(s.event?.event, "Series C");
});

test("AGE ALONE IS ENOUGH, BECAUSE NOTHING ELSE WILL EVER SAY SO", () => {
  /* There is no feed for a private company. A guess made two years ago is stale
     whether or not a round was announced, and no other part of the app is in a
     position to mention it. */
  const s = stalenessOf(price("2024-01-01"), [], ASOF)!;
  assert.equal(s.event, null, "nothing to blame it on");
  assert.equal(s.stale, true);
  assert.ok(s.priceAgeDays > PRICE_AGES_AT_DAYS);
});

test("a fresh price with no news is not stale, which is the common case", () => {
  const s = stalenessOf(price("2026-05-01"), [], ASOF)!;
  assert.equal(s.stale, false);
  assert.equal(s.priceAgeDays, 31);
});

test("no price is nothing to call stale, rather than a warning about nothing", () => {
  /* The section already withholds the Scenario with its own reason when no price
     is on file; a staleness notice on top would be a second sentence about the
     same absence. */
  assert.equal(stalenessOf(null, [event()], ASOF), null);
});

test("nothing here reads a clock", () => {
  const e = [event()];
  assert.deepEqual(stalenessOf(price("2025-01-01"), e, "2026-03-04"),
    stalenessOf(price("2025-01-01"), e, "2026-03-04"));
});

/* ---------------------------------------------------------------------------
   THE ONE FIGURE THAT MAY BE OFFERED, AND WHAT IT IS NOT.

   khipu-private#53: "A valuation stated in an article may be offered as a Suggested term
   carrying the sentence and the source URL, and it persists only on
   confirmation." So the offer has to survive validation WITH both pieces of
   evidence attached — a valuation whose sentence or link was dropped is a number
   with nothing behind it, which is the same as a derived one for every purpose
   that matters.
--------------------------------------------------------------------------- */

test("AN OFFERED VALUATION ARRIVES WITH ITS SENTENCE AND ITS LINK", () => {
  const [e] = newsFrom(raw({
    event: "Series C", on: "2026-03-12", url: "https://example.invalid/c",
    source: "Acme raised at a valuation of 400 million euros.",
    valuation: 400_000_000, valuationCurrency: "EUR",
  }), ASOF);

  assert.equal(e!.valuation, 400_000_000);
  assert.equal(e!.source, "Acme raised at a valuation of 400 million euros.",
    "the citation the form shows beside the figure");
  assert.equal(e!.url, "https://example.invalid/c", "and the source it can be checked against");
  assert.equal(e!.on, "2026-03-12",
    "which is the date the price would take — a valuation is a fact about the day it was stated");
});

test("and it is still only half a price, because the count is not in the article", () => {
  /* The offer fills a valuation and a date. It cannot fill a fully-diluted share
     count, because no article contains one — and that count is the denominator.
     Nothing in the shape below could supply it. */
  const [e] = newsFrom(raw({
    event: "Series C", on: "2026-03-12", url: "https://example.invalid/c",
    source: "s", valuation: 400_000_000, valuationCurrency: "EUR",
  }), ASOF);
  assert.deepEqual(Object.keys(e!).sort(),
    ["event", "on", "source", "url", "valuation", "valuationCurrency"]);
});
