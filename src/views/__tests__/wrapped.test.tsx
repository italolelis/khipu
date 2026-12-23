import assert from "node:assert/strict";
import { test } from "node:test";
import { all, attr, element, FORBIDDEN, mockNavigation, privacyContract, reading, render, text } from "./render";
import { wrapped, withheld } from "./wrapped-fixture";
/* --- #157 --- */
import { SHARE_ALLOW_LIST } from "@/lib/wrapped/facts";
/* --- end #157 --- */

mockNavigation("/insights/wrapped/2026");

const { WrappedStory, PreWrap } = await import("@/views/Wrapped");

/* ---------------------------------------------------------------------------
   The story, drawn from a frozen snapshot (#152).

   WHAT A CARD SAYS IS A FACT FROM THE SNAPSHOT OR NOTHING. These tests read the
   markup the server sends: every card is in it (the player shows one at a time,
   the rest are `hidden`), each with its own screen-reader list, so the story is
   whole to a reader who never sees an animation.

   A LEFT-OUT LINE IS NOT A DASH (proposal § 6). The Stat contract puts a reason
   in a withheld tile; a story is not a row of tiles, so a figure it cannot
   defend is left off the card's face and its reason sits behind "How we know".
   The test that matters most here is the one that asserts the ABSENCE: no
   "In 2025" line, no "—", and the reason one tap away.

   A LATER CARD TICKET adds a `card(html, id)` assertion block like the two below
   and a fixture section in `wrapped-fixture.ts`; nothing here needs to change.
--------------------------------------------------------------------------- */

const cardOf = (html: string, id: string) => element(html, `data-card="${id}"`);
const srList = (card: string) => {
  const list = card.match(/<ul class="sr-only"[^>]*>([\s\S]*?)<\/ul>/)?.[1] ?? "";
  return [...list.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => text(m[1] ?? ""));
};
const howOf = (card: string) => text(element(card, "data-how") ?? "");
/** What a sighted reader sees on the card's face: not its sr-only list, not "How we know". */
const face = (card: string) => reading(card.replace(/<ul class="sr-only"[\s\S]*?<\/ul>/g, "")
  .replace(/<div[^>]*data-how[\s\S]*?<\/div>/, ""));

test("the story plays the intro and the money card, in that order, each with its own list", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  assert.deepEqual([...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1]), ["intro", "money", "travel"]);

  const intro = cardOf(html, "intro")!;
  assert.deepEqual(srList(intro), [
    "Your 2026 in money",
    "1,284 transactions from 3 sources",
    "Counted from 1 January to 22 December 2026",
  ]);
  assert.match(face(intro), /Your year in money\./);
  assert.match(face(intro), /Based on 1,284 transactions from 3 sources\./);

  const money = cardOf(html, "money")!;
  assert.deepEqual(srList(money), [
    "Money in: €52,400",
    "Spent: €38,900",
    "You saved 18% of what you earned",
    "In 2025 it was 15%",
    "February was the only month you spent more than you earned",
  ]);
  assert.match(face(money), /You earned €52,400 and spent €38,900\./);
  assert.match(face(money), /In 2025 it was 15%\./);
  assert.match(howOf(money), /divided by/);
});

test("only the first card is showing before the player starts; the others are hidden, not missing", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  const panels = all(html, "wrapped-card");
  assert.equal(panels.length, 3);
  assert.equal(attr(panels[0]!, "hidden"), null);
  assert.notEqual(attr(panels[1]!, "hidden"), null);
});

test("the player: a tab per card, a polite live region, a close that leads back to Insights", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map((m) => m[0]);
  assert.equal(tabs.length, 3);
  assert.match(tabs[0]!, /aria-selected="true"/);
  assert.match(tabs[1]!, /aria-selected="false"/);
  assert.match(html, /role="tablist"/);
  assert.match(html, /aria-live="polite"[^>]*>Card 1 of 3: Your year in money</);
  const close = element(html, 'aria-label="Close Wrapped"')!;
  assert.equal(attr(close, "href"), "/insights");
  assert.match(html, /aria-label="Pause"/);
});

test("last year's rate, when it is not like for like, is left out of the face and its reason is behind How we know", () => {
  const reason = "ING (DE) has no transactions on or before 1 January 2025, so last year cannot be compared like for like";
  const html = render(<WrappedStory snapshot={wrapped({ money: { lastYearSavingsRate: withheld(reason) } })} />);
  const money = cardOf(html, "money")!;
  assert.doesNotMatch(face(money), /2025/);
  assert.doesNotMatch(face(money), /—|–/, "a left-out line is not a dash");
  assert.ok(!srList(money).some((l) => l.includes("2025")));
  assert.match(howOf(money), new RegExp(reason.slice(0, 40).replace(/[()]/g, "\\$&")));
  assert.match(face(money), /You saved/);
});

test("this year's rate withheld: no percentage on the face, the reason behind How we know, and no last year to compare with", () => {
  const reason = "no income landed in this month, so a share of it cannot be stated (this is not a savings rate of zero)";
  const html = render(<WrappedStory snapshot={wrapped({
    money: { moneyIn: 0, savingsRate: withheld(reason) },
  })} />);
  const money = cardOf(html, "money")!;
  assert.doesNotMatch(face(money), /You saved|%/);
  assert.doesNotMatch(face(money), /—|–/);
  assert.ok(!srList(money).some((l) => /%/.test(l)));
  assert.match(howOf(money), /no income landed/);
});

test("a left-out partial month is the intro's one caveat, on its face and in its list", () => {
  const html = render(<WrappedStory snapshot={wrapped({
    window: { partialMonth: null },
    intro: { partialMonthLeftOut: { month: "2026-12", coveredBy: ["ING (DE)", "American Express"] } },
  })} />);
  const intro = cardOf(html, "intro")!;
  const caveat = "December is left out: ING (DE) and American Express give it as one monthly total, which cannot be cut at 22 December.";
  assert.ok(face(intro).includes(caveat), face(intro));
  assert.ok(srList(intro).includes(caveat.replace(/\.$/, "")));
  assert.ok(srList(intro).includes("Counted from 1 January to 30 November 2026"));
});

test("the months spent over income are named plainly, however many there are", () => {
  const line = (months: string[]) => {
    const html = render(<WrappedStory snapshot={wrapped({ money: { monthsSpentOverIncome: months } })} />);
    return srList(cardOf(html, "money")!).at(-1);
  };
  assert.equal(line([]), "You spent no more than you earned in every month from January to November");
  assert.equal(line(["2026-02", "2026-08"]), "You spent more than you earned in February and August");
  assert.equal(line(["2026-02", "2026-05", "2026-08"]), "You spent more than you earned in February, May and August");
  assert.equal(line(["2026-01", "2026-02", "2026-05", "2026-08"]), "You spent more than you earned in 4 months");
});

test("no NaN, undefined or Infinity reaches any card, on any of the fixtures", () => {
  for (const snapshot of [
    wrapped(),
    wrapped({ money: { moneyIn: 0, spent: 0, invested: 0, savingsRate: withheld("x"), lastYearSavingsRate: withheld("y") } }),
    wrapped({ money: { moneyIn: 1_250_000, spent: 9_000_000 } }),
    wrapped({ intro: { transactions: 0, sources: 0 } }),
  ]) {
    const html = render(<WrappedStory snapshot={snapshot} />);
    assert.doesNotMatch(html, FORBIDDEN);
  }
});

test("before the reader wraps, the page says what pressing Wrap does and offers the button", () => {
  const html = render(<PreWrap year={2026} />);
  assert.match(html, /<button[^>]*>Wrap 2026<\/button>/);
  assert.match(reading(html), /stays as it is/);
  assert.match(html, /href="\/insights"/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("privacy mode masks every amount on every card, and the reader's own setting turns it on", (t) => {
  privacyContract(t, "/insights/wrapped/[year]", () => render(<WrappedStory snapshot={wrapped()} />));
  const html = render(<WrappedStory snapshot={wrapped()} privacy />);
  assert.match(html, /<main data-privacy=""/);
  assert.match(html, /data-slot="money" tabindex="0"/);
});

/* --- #157 --- */
/* THE TRAVEL CARD. Three versions, chosen by the facts: abroad (a recorded country
   that is not home), home (every recorded country is home), and none at all (no
   travel section, because no payment had a recorded country). */

test("travel, abroad: the counts lead, the country abroad with the most days is named, and 'at least' when a Source cannot record one", () => {
  const travel = cardOf(render(<WrappedStory snapshot={wrapped()} />), "travel")!;
  assert.match(face(travel), /You paid in at least 5 countries and 3 currencies\./);
  assert.match(face(travel), /Outside Germany, you paid on the most days in Spain: 11\./);
  assert.match(face(travel), /Some of your Sources do not record where you paid, so there may be more\./);
  assert.deepEqual(srList(travel), [
    "You paid in at least 5 countries and 3 currencies",
    "Germany, home: 180 days with a payment",
    "Spain: 11 days with a payment",
    "Portugal: 6 days with a payment",
    "United Kingdom: 4 days with a payment",
    "Switzerland: 2 days with a payment",
    "Outside Germany, you paid on the most days in Spain: 11",
    "Some of your Sources do not record where you paid, so there may be more",
  ]);
  assert.match(howOf(travel), /ING \(DE\) does not record where a payment was made/);
  assert.match(howOf(travel), /bunq does not record what a payment in another currency charged/);
  assert.match(howOf(travel), /never works it out from a shop's name/);
});

test("travel, exact: no 'at least' and no caveat when every Source records a country, and 'at least' sits where it belongs", () => {
  const exact = cardOf(render(<WrappedStory snapshot={wrapped({
    travel: { countries: { count: 5, atLeast: false }, currencies: { codes: ["CHF", "EUR", "GBP"], atLeast: false }, noCountry: [], noOriginalAmount: [] },
  })} />), "travel")!;
  assert.match(face(exact), /You paid in 5 countries and 3 currencies\./);
  assert.doesNotMatch(face(exact), /at least|may be more/);
  assert.doesNotMatch(howOf(exact), /does not record/);

  const heading = (countries: boolean, currencies: boolean) => srList(cardOf(render(<WrappedStory snapshot={wrapped({
    travel: { countries: { count: 5, atLeast: countries }, currencies: { codes: ["CHF", "EUR", "GBP"], atLeast: currencies } },
  })} />), "travel")!)[0];
  assert.equal(heading(false, true), "You paid in 5 countries and at least 3 currencies");
  assert.equal(heading(true, false), "You paid in 3 currencies and at least 5 countries");
});

test("travel, home: every recorded country is home, said plainly, with the caveat when a Source cannot record one", () => {
  const travel = cardOf(render(<WrappedStory snapshot={wrapped({
    travel: {
      countries: { count: 1, atLeast: true }, currencies: { codes: ["EUR"], atLeast: true },
      days: [{ country: "DE", days: 212 }],
    },
  })} />), "travel")!;
  assert.match(face(travel), /1\s*country all year: Germany\./);
  assert.doesNotMatch(face(travel), /Outside|abroad|currenc/, "one currency at home is not worth a line");
  assert.deepEqual(srList(travel), [
    "1 country all year: Germany",
    "Germany: 212 days with a payment",
    "Some of your Sources do not record where you paid, so there may be more",
  ]);
});

test("travel, home with a second currency: the currencies get their own line, with 'at least' when it is a floor", () => {
  const travel = cardOf(render(<WrappedStory snapshot={wrapped({
    travel: { countries: { count: 1, atLeast: false }, currencies: { codes: ["EUR", "USD"], atLeast: true }, days: [{ country: "DE", days: 40 }] },
  })} />), "travel")!;
  assert.match(face(travel), /You paid in at least 2 currencies\./);
  assert.doesNotMatch(face(travel), /may be more/, "every Source records a country");
});

test("travel, absent: no recorded country leaves the card out of the story", () => {
  const snapshot = wrapped();
  delete (snapshot.facts as { travel?: unknown }).travel;
  const html = render(<WrappedStory snapshot={snapshot} />);
  assert.equal(cardOf(html, "travel"), null);
  assert.ok(!/data-card="travel"/.test(html));
});

test("travel, residence not set: no country is called home or abroad, and none is named as the most visited", () => {
  const travel = cardOf(render(<WrappedStory snapshot={wrapped({ travel: { home: null } })} />), "travel")!;
  assert.match(face(travel), /You paid in at least 5 countries and 3 currencies\./);
  assert.doesNotMatch(face(travel), /home|Outside|most days/);
  assert.ok(srList(travel).includes("Germany: 180 days with a payment"));
  assert.match(howOf(travel), /country of residence is not set/);
});

test("travel: no NaN, undefined or Infinity on any version", () => {
  for (const travel of [
    {}, { home: null }, { days: [{ country: "DE", days: 1 }], countries: { count: 1, atLeast: false } },
    { days: [{ country: "ES", days: 1 }], countries: { count: 1, atLeast: false } },
  ]) {
    assert.doesNotMatch(render(<WrappedStory snapshot={wrapped({ travel })} />), FORBIDDEN);
  }
});

test("the share allow-list carries the country count, unticked, and never a country", () => {
  const facts = wrapped().facts as unknown as Record<string, unknown>;
  const at = (path: string) => path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], facts);
  const travel = SHARE_ALLOW_LIST.filter((s) => s.fact.startsWith("travel."));
  assert.deepEqual(travel, [{ fact: "travel.countries.count", ticked: false }]);
  for (const s of SHARE_ALLOW_LIST) {
    assert.equal(typeof at(s.fact), "number", `${s.fact} is a figure, not a name`);
  }
});
/* --- end #157 --- */
