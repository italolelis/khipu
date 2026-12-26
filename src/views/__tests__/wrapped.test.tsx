import assert from "node:assert/strict";
import { test } from "node:test";
import { all, attr, element, FORBIDDEN, mockNavigation, privacyContract, reading, render, text } from "./render";
/* --- #157 --- */
import { SHARE_ALLOW_LIST } from "@/lib/wrapped/facts";
import { NO_BENCHMARKS } from "@/lib/wrapped/benchmarks";
/* --- end #157 --- */
import { known, wrapped, withheld } from "./wrapped-fixture";

mockNavigation("/account/wrapped/2026");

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
const cardIds = (html: string) => [...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1]!);
const STORY_ORDER = ["intro", "money", "categories", "merchant", "travel", "months", "subscriptions", "portfolio", "personality", "summary"];
const howOf = (card: string) => text(element(card, "data-how") ?? "");
/** What a sighted reader sees on the card's face: not its sr-only list, not "How we know". */
const face = (card: string) => reading(card.replace(/<ul class="sr-only"[\s\S]*?<\/ul>/g, "")
  .replace(/<div[^>]*data-how[\s\S]*?<\/div>/, ""));

test("the story plays the intro and the money card, in that order, each with its own list", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  /* The story's order (proposal § 4); a later card ticket adds its id to STORY_ORDER. */
  assert.deepEqual(cardIds(html), STORY_ORDER.filter((id) => cardIds(html).includes(id)));
  assert.deepEqual(cardIds(html).slice(0, 2), ["intro", "money"]);
  // The first two in story order; each later card's own test places it (a card ticket adds one without editing this line).
  assert.deepEqual([...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1]).slice(0, 2), ["intro", "money"]);

  const intro = cardOf(html, "intro")!;
  assert.deepEqual(srList(intro), [
    "Your 2026 in money",
    "1,284 transactions from 3 sources",
    "Counted from 1 January to the Wrapped cutoff",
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
  assert.equal(panels.length, cardIds(html).length);
  assert.ok(panels.length >= 2);
  assert.equal(attr(panels[0]!, "hidden"), null);
  assert.notEqual(attr(panels[1]!, "hidden"), null);
});

test("the player: a tab per card, a polite live region, a close that leads back to Insights", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map((m) => m[0]);
  assert.equal(tabs.length, cardIds(html).length);
  assert.match(tabs[0]!, /aria-selected="true"/);
  assert.match(tabs[1]!, /aria-selected="false"/);
  assert.match(html, /role="tablist"/);
  assert.match(html, new RegExp(`aria-live="polite"[^>]*>Card 1 of ${cardIds(html).length}: Your year in money<`));
  const cards = [...html.matchAll(/data-card="/g)].length;
  assert.equal(tabs.length, cards, "one tab per card");
  assert.match(tabs[0]!, /aria-selected="true"/);
  assert.match(tabs[1]!, /aria-selected="false"/);
  assert.match(html, /role="tablist"/);
  assert.match(html, new RegExp(`aria-live="polite"[^>]*>Card 1 of ${cards}: Your year in money<`));
  const close = element(html, 'aria-label="Close Wrapped"')!;
  assert.equal(attr(close, "href"), "/account/wrapped", "closing goes back to the list of years on Account (#172)");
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
  const caveat = "December is left out: ING (DE) and American Express give it as one monthly total, which cannot be cut at the Wrapped cutoff.";
  assert.ok(face(intro).includes(caveat), face(intro));
  assert.ok(srList(intro).includes(caveat.replace(/\.$/, "")));
  assert.ok(srList(intro).includes("Counted from 1 January to the end of November"));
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
  const html = render(<PreWrap year={2026} today="2026-12-23" sources={[]} />);
  assert.match(html, /<button[^>]*>Wrap 2026<\/button>/);
  assert.match(reading(html), /stays as it is/);
  assert.match(html, /href="\/account\/wrapped"/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("privacy mode masks every amount on every card, and the reader's own setting turns it on", (t) => {
  privacyContract(t, "/account/wrapped/[year]", () => render(<WrappedStory snapshot={wrapped()} />));
  const html = render(<WrappedStory snapshot={wrapped()} privacy />);
  assert.match(html, /<main data-privacy=""/);
  assert.match(html, /data-slot="money" tabindex="0"/);
});

/* --- #153 --- */
test("a Source whose last sync failed is named on the intro, on its face and in its list", () => {
  const caveat = (names: string[]) => {
    const intro = cardOf(render(<WrappedStory snapshot={{ ...wrapped(), syncFailures: names }} />), "intro")!;
    return { face: face(intro), list: srList(intro) };
  };
  const one = caveat(["bunq"]);
  const said = "bunq could not be synced when you wrapped your year, so it is counted up to its last sync.";
  assert.ok(one.face.includes(said), one.face);
  assert.ok(one.list.includes(said.replace(/\.$/, "")));
  const two = caveat(["bunq", "N26"]);
  assert.ok(two.face.includes("bunq and N26 could not be synced when you wrapped your year, so they are counted up to their last sync."), two.face);
  assert.doesNotMatch(caveat([]).face, /could not be synced/);
});

test("before the reader wraps: each Source and how fresh it is, in plain words, and nothing from the story", () => {
  const html = render(<PreWrap year={2026} today="2026-12-23" sources={[
    { name: "bunq", route: "sync", willSync: true, lastSynced: "2026-12-23", latest: "2026-12-22" },
    { name: "N26", route: "sync", willSync: true, lastSynced: "2026-12-22", latest: "2026-12-21" },
    { name: "Trade Republic", route: "sync", willSync: true, lastSynced: "2026-11-30", latest: "2026-11-29" },
    { name: "Wise", route: "sync", willSync: true, lastSynced: null, latest: null },
    { name: "Example Bank", route: "sync", willSync: false, lastSynced: "2026-10-02", latest: "2026-10-01" },
    { name: "American Express", route: "file", willSync: false, lastSynced: null, latest: "2026-11-28" },
    { name: "ING (DE)", route: "file", willSync: false, lastSynced: null, latest: null },
  ]} />);
  const items = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => reading(m[1] ?? ""));
  assert.deepEqual(items, [
    "bunq Last synced today.",
    "N26 Last synced yesterday.",
    "Trade Republic Last synced on 30 November.",
    "Wise Not synced yet.",
    "Example Bank Last synced on 2 October. It is not connected, so wrapping cannot sync it.",
    "American Express Imported from files. The newest transaction is from 28 November.",
    "ING (DE) Imported from files. No transactions yet.",
  ]);
  assert.match(reading(html), /syncs your sources one last time/);
  assert.match(html, /<button[^>]*>Wrap 2026<\/button>/);
  assert.doesNotMatch(html, /data-card=/, "no card of the story before it is wrapped");
  assert.doesNotMatch(html, FORBIDDEN);
});
/* --- end #153 --- */

/* --- #154 --- */
test("the categories card: the top five with their shares, and the biggest rise against last year", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  const card = cardOf(html, "categories")!;
  assert.deepEqual(srList(card), [
    "1. Housing, 35% of what you spent",
    "2. Groceries, 15% of what you spent",
    "3. Travel, 10% of what you spent",
    "4. Eating out, 8% of what you spent",
    "5. Transport, 5% of what you spent",
    "You spent 42% more on Travel than in 2025",
  ]);
  assert.match(face(card), /You spent the most on Housing\./);
  assert.match(face(card), /You spent 42% more on Travel than in 2025\./);
  assert.match(howOf(card), /share of everything you spent/);
  assert.match(howOf(card), /no category/, "the uncategorised spending is named in How we know");
});

test("the categories card: a change that is not like for like is left out, its reason behind How we know", () => {
  const reason = "ING (DE) has no transactions on or before 1 January 2025, so last year cannot be compared like for like";
  const html = render(<WrappedStory snapshot={wrapped({ categories: { biggestChange: withheld(reason) } })} />);
  const card = cardOf(html, "categories")!;
  assert.doesNotMatch(face(card), /2025|more on/);
  assert.doesNotMatch(face(card), /—|–/, "a left-out line is not a dash");
  assert.ok(!srList(card).some((l) => l.includes("2025")));
  assert.ok(howOf(card).includes(reason), howOf(card));
});

test("the categories card: when nothing rose the face says nothing about last year, and How we know says why", () => {
  const html = render(<WrappedStory snapshot={wrapped({ categories: { biggestChange: { kind: "none-rose" } } })} />);
  const card = cardOf(html, "categories")!;
  assert.doesNotMatch(face(card), /2025/);
  assert.match(howOf(card), /None of your top five that you also spent on in 2025 cost more/);
});

test("the categories card is skipped when no spending had a Category, and when the snapshot predates it", () => {
  for (const snapshot of [
    wrapped({ categories: { top: [], biggestChange: { kind: "none-rose" } } }),
    wrapped({ categories: undefined }),
  ]) {
    const html = render(<WrappedStory snapshot={snapshot} />);
    assert.equal(cardOf(html, "categories"), null);
    assert.ok(cardIds(html).includes("money"));
  }
});

test("the months card: every month's spending, December drawn unfinished and never ranked", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  const card = cardOf(html, "months")!;
  assert.deepEqual(srList(card), [
    "January: €3,100", "February: €4,400", "March: €2,900", "April: €3,000", "May: €3,200", "June: €3,300",
    "July: €3,600", "August: €5,200", "September: €2,800", "October: €3,000", "November: €2,400",
    "December, to the Wrapped cutoff: €2,000",
    "You spent the most in August and the least in November",
  ]);
  assert.match(face(card), /You spent the most in August and the least in November\./);
  assert.match(face(card), /December was not over at the Wrapped cutoff, so it is not ranked\./);
  assert.match(howOf(card), /frayed/);
});

test("the months card: with fewer than two whole months it names no biggest or quietest, and says why", () => {
  const reason = "fewer than two whole months were counted, so no month is named the biggest or the quietest";
  const html = render(<WrappedStory snapshot={wrapped({
    months: {
      spend: [{ month: "2026-11", amount: 2400, partial: false }, { month: "2026-12", amount: 2000, partial: true }],
      ranked: withheld(reason),
    },
  })} />);
  const card = cardOf(html, "months")!;
  assert.doesNotMatch(face(card), /the most|the least|biggest|quietest/);
  assert.doesNotMatch(face(card), /—|–/);
  assert.deepEqual(srList(card), ["November: €2,400", "December, to the Wrapped cutoff: €2,000"]);
  assert.ok(howOf(card).includes(reason), howOf(card));
});

test("the months card is skipped when there is no month to draw, and when the snapshot predates it", () => {
  for (const snapshot of [
    wrapped({ months: { spend: [], ranked: withheld("fewer than two whole months were counted") } }),
    wrapped({ months: undefined }),
  ]) {
    assert.equal(cardOf(render(<WrappedStory snapshot={snapshot} />), "months"), null);
  }
});

test("no NaN, undefined or Infinity on the categories and months cards, at their edges", () => {
  for (const snapshot of [
    wrapped({ categories: { top: [{ name: "Rent", amount: 0, share: 0 }], uncategorised: 0 } }),
    wrapped({ months: { spend: [{ month: "2026-01", amount: 0, partial: false }, { month: "2026-02", amount: 0, partial: false }], ranked: withheld("x") } }),
    wrapped({ months: { spend: [{ month: "2026-01", amount: 1_250_000, partial: false }, { month: "2026-02", amount: 3, partial: false }], ranked: { kind: "known", biggest: "2026-01", quietest: "2026-02" } } }),
  ]) {
    assert.doesNotMatch(render(<WrappedStory snapshot={snapshot} />), FORBIDDEN);
  }
});
/* --- end #154 --- */
/* --- #157 --- */
/* THE TRAVEL CARD. Three versions, chosen by the facts: abroad (a recorded country
   that is not home), home (every recorded country is home), and none at all (no
   travel section, because no payment had a recorded country). */

test("travel, abroad: the counts lead, the country abroad with the most days is named, and 'at least' when a Source cannot record one", () => {
  const travel = cardOf(render(<WrappedStory snapshot={wrapped()} />), "travel")!;
  assert.match(face(travel), /You paid in at least 5 countries and 3 currencies\./);
  assert.match(face(travel), /Outside Germany, you paid on the most days in Spain: 11\./);
  assert.match(face(travel), /Some of your Sources did not record where every payment was made, so there may be more\./);
  assert.deepEqual(srList(travel), [
    "You paid in at least 5 countries and 3 currencies",
    "Germany, home: 180 days with a payment",
    "Spain: 11 days with a payment",
    "Portugal: 6 days with a payment",
    "United Kingdom: 4 days with a payment",
    "Switzerland: 2 days with a payment",
    "Outside Germany, you paid on the most days in Spain: 11",
    "Some of your Sources did not record where every payment was made, so there may be more",
  ]);
  assert.match(howOf(travel), /ING \(DE\) did not record where every payment was made/);
  assert.match(howOf(travel), /bunq did not record what every payment in another currency charged/);
  assert.match(howOf(travel), /never works it out from a shop's name/);
});

test("travel, exact: no 'at least' and no caveat when every Source records a country, and 'at least' sits where it belongs", () => {
  const exact = cardOf(render(<WrappedStory snapshot={wrapped({
    travel: { countries: { count: 5, atLeast: false }, currencies: { codes: ["CHF", "EUR", "GBP"], atLeast: false }, noCountry: [], noOriginalAmount: [] },
  })} />), "travel")!;
  assert.match(face(exact), /You paid in 5 countries and 3 currencies\./);
  assert.doesNotMatch(face(exact), /at least|may be more/);
  assert.doesNotMatch(howOf(exact), /did not record/);

  const heading = (countries: boolean, currencies: boolean) => srList(cardOf(render(<WrappedStory snapshot={wrapped({
    travel: { countries: { count: 5, atLeast: countries }, currencies: { codes: ["CHF", "EUR", "GBP"], atLeast: currencies } },
  })} />), "travel")!)[0];
  assert.equal(heading(false, true), "You paid in 5 countries and at least 3 currencies");
  assert.equal(heading(true, false), "You paid in 3 currencies and at least 5 countries");
});

test("travel, home as a floor: every recorded country is home, with no claim about the whole year, and the caveat", () => {
  const travel = cardOf(render(<WrappedStory snapshot={wrapped({
    travel: {
      countries: { count: 1, atLeast: true }, currencies: { codes: ["EUR"], atLeast: true },
      days: [{ country: "DE", days: 212 }],
    },
  })} />), "travel")!;
  /* A Source that did not record every payment may have paid abroad: "all year" is not known. */
  assert.match(face(travel), /You paid in at least 1 country: Germany\./);
  assert.doesNotMatch(travel, /all year/);
  assert.doesNotMatch(face(travel), /Outside|abroad|currenc/, "one currency at home is not worth a line");
  assert.deepEqual(srList(travel), [
    "You paid in at least 1 country: Germany",
    "Germany: 212 days with a payment",
    "Some of your Sources did not record where every payment was made, so there may be more",
  ]);
});

test("travel, home with a second currency: the currencies get their own line, with 'at least' when it is a floor", () => {
  const travel = cardOf(render(<WrappedStory snapshot={wrapped({
    travel: { countries: { count: 1, atLeast: false }, currencies: { codes: ["EUR", "USD"], atLeast: true }, days: [{ country: "DE", days: 40 }] },
  })} />), "travel")!;
  assert.match(face(travel), /You paid in at least 2 currencies\./);
  assert.doesNotMatch(face(travel), /may be more/, "every Source records a country");
  assert.match(face(travel), /1\s*country all year: Germany\./, "an exact home year is the whole year");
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
  const facts = wrapped({ personality: BEAVER }).facts as unknown as Record<string, unknown>;
  const at = (path: string) => path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], facts);
  const travel = SHARE_ALLOW_LIST.filter((s) => s.fact.startsWith("travel."));
  /* Its "at least" rides with it (review fix), a boolean that names no place. */
  assert.deepEqual(travel, [{ fact: "travel.countries.count", ticked: false, cards: ["summary"], with: ["travel.countries.atLeast"] }]);
  assert.equal(typeof at("travel.countries.atLeast"), "boolean");
  for (const s of SHARE_ALLOW_LIST) {
    /* #160: the top Category is the one name on the list, opt-in (`lib/wrapped/__tests__/share.test.ts`). */
    if (s.fact === "categories.top.0.name") continue;
    /* A month is a `YYYY-MM` key, never what was spent in it; everything else is a figure. */
    const v = at(s.fact);
    const month = (x: unknown) => typeof x === "string" && /^\d{4}-\d{2}$/.test(x);
    assert.ok(typeof v === "number" || month(v) || (Array.isArray(v) && v.every(month)), `${s.fact} is a figure or a month, not a name`);
  }
});
/* --- end #157 --- */
/* --- #156 --- */
test("the portfolio card: the year's return, every month as a cord, the best and worst month, the dividends", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  const ids = [...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.indexOf("portfolio") > ids.indexOf("money"), "investments come after the money card");
  const card = cardOf(html, "portfolio")!;
  assert.deepEqual(srList(card), [
    "Your investments returned +6.4% from 1 January to the Wrapped cutoff",
    "January: +2.1%", "February: −3.4%", "March: +1.2%", "April: +0.8%", "May: +2.5%", "June: −1.1%",
    "July: +3.2%", "August: −0.6%", "September: +1.4%", "October: +0.9%", "November: −0.4%",
    "Your best month was July, +3.2%",
    "Your worst month was February, −3.4%",
    "You received 14 dividend payments, €612 in total",
  ]);
  assert.match(face(card), /Your investments returned/);
  assert.match(face(card), /\+6\.4%/);
  assert.match(face(card), /Your best month was July \(\+3\.2%\) and your worst was February \(−3\.4%\)\./);
  assert.match(face(card), /You received 14 dividend payments, €612 in total\./);
  assert.match(howOf(card), /time-weighted/);
  assert.match(howOf(card), /paid in/);
  assert.equal([...card.matchAll(/class="wr-cord"/g)].length, 12, "the primary cord and one pendant per month");
});

test("a withheld or absent portfolio leaves the card out of the story, never shown empty", () => {
  const reason = "on 40 days up to 1 of your investments had no price, so a return would describe only part of the portfolio";
  for (const portfolio of [withheld(reason), undefined]) {
    const html = render(<WrappedStory snapshot={wrapped({ portfolio })} />);
    assert.equal(cardOf(html, "portfolio"), null);
    assert.doesNotMatch(html, /Your investments returned/);
  }
});

test("withheld dividends, no dividends, and one month held: each line says only what it can", () => {
  const base = wrapped().facts.portfolio as Extract<NonNullable<ReturnType<typeof wrapped>["facts"]["portfolio"]>, { kind: "known" }>;
  const reason = "2 dividend payments have no exchange rate on its day, so the year's total would be short by an amount Khipu cannot know";
  const card = (over: Partial<typeof base>) =>
    cardOf(render(<WrappedStory snapshot={wrapped({ portfolio: { ...base, ...over } })} />), "portfolio")!;

  const short = card({ dividends: withheld(reason) });
  assert.doesNotMatch(face(short), /dividend/i);
  assert.ok(!srList(short).some((l) => /dividend/i.test(l)));
  assert.match(howOf(short), /no exchange rate/);

  const none = card({ dividends: { kind: "known", count: 0, total: 0 } });
  assert.ok(srList(none).includes("You received no dividends"));

  const one = card({ months: [{ month: "2026-11", pct: 1.5 }], bestMonth: null, worstMonth: null });
  assert.doesNotMatch(face(one), /best month|worst/);
  assert.ok(srList(one).includes("November: +1.5%"));
});

test("the portfolio card: no NaN, undefined or Infinity, and a flat year reads 0.0%", () => {
  const base = wrapped().facts.portfolio as Extract<NonNullable<ReturnType<typeof wrapped>["facts"]["portfolio"]>, { kind: "known" }>;
  for (const over of [
    { twr: 0, months: [], bestMonth: null, worstMonth: null },
    { months: base.months.map((m) => ({ ...m, pct: 0 })) },
    { twr: -0.04 },
  ]) {
    const html = render(<WrappedStory snapshot={wrapped({ portfolio: { ...base, ...over } })} />);
    assert.doesNotMatch(html, FORBIDDEN);
    if (over.twr !== undefined) assert.ok(srList(cardOf(html, "portfolio")!)[0]!.includes(" 0.0% "), "no signed zero");
  }
});
/* --- end #156 --- */

/* --- #158 --- */
const { BEAVER, OTTER, CAMEL, EGG, GERMAN_BENCHMARKS } = await import("./wrapped-fixture");
const { design2026 } = await import("@/wrapped/designs/2026");

test("the personality card plays after the money card: the reveal, then the Beaver, its sentence and three traits", () => {
  const html = render(<WrappedStory snapshot={wrapped({ personality: BEAVER })} />);
  const ids = [...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1]);
  /* #160: the summary closes the story, so the personality is second to last. */
  assert.deepEqual(ids.slice(-2), ["personality", "summary"]);
  assert.ok(ids.indexOf("money") < ids.indexOf("personality"));
  const card = cardOf(html, "personality")!;
  assert.match(card, /Your money personality is…/);
  assert.match(face(card), /The Beaver/);
  assert.match(face(card), /You save a lot, spend evenly and invest most of your savings\./);
  assert.match(face(card), /Keeper[\s\S]*Steady[\s\S]*Grower/);
  assert.deepEqual(srList(card), [
    "Your money personality is the Beaver",
    "Keeper, Steady and Grower",
    "You save a lot, spend evenly and invest most of your savings",
  ]);
  /* The drawing is decoration to a screen reader; the list says what it shows. */
  const art = element(card, 'data-art="beaver"')!;
  assert.match(art, /aria-hidden="true"/);
  assert.match(howOf(card), /You saved 28% of your income/);
  assert.match(howOf(card), /50\/30\/20/);
  assert.match(howOf(card), /JPMorgan Chase Institute/);
  assert.match(howOf(card), /ECB/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("the Otter: its own drawing, sentence and traits", () => {
  const card = cardOf(render(<WrappedStory snapshot={wrapped({ personality: OTTER })} />), "personality")!;
  assert.ok(element(card, 'data-art="otter"'));
  assert.match(face(card), /The Otter/);
  assert.match(face(card), /You save a little, spend evenly and keep most of your savings in cash\./);
  assert.deepEqual(srList(card).slice(1), ["Flow, Steady and Holder",
    "You save a little, spend evenly and keep most of your savings in cash"]);
  assert.match(howOf(card), /69% of what was left after spending stayed in cash/);
});

test("the Beaver and the Otter breathe, blink and make one signature move, and all of it stops under reduced motion", () => {
  const beaver = cardOf(render(<WrappedStory snapshot={wrapped({ personality: BEAVER })} />), "personality")!;
  const otter = cardOf(render(<WrappedStory snapshot={wrapped({ personality: OTTER })} />), "personality")!;
  for (const [name, card, breathe, move] of [["beaver", beaver, "wr-breathe", "wr-slap"], ["otter", otter, "wr-float", "wr-tap"]] as const) {
    const art = element(card, `data-art="${name}"`)!;
    assert.match(art, new RegExp(`class="${breathe}"`), `${name} breathes`);
    assert.match(art, /class="wr-eye"/, `${name} blinks`);
    assert.match(art, new RegExp(`class="${move}"`), `${name}'s signature move`);
    for (const cls of [breathe, "wr-eye", move]) {
      assert.match(design2026.css, new RegExp(`\\.wr-animal \\.${cls}[^{]*\\{[^}]*animation:`), `${cls} is animated`);
    }
  }
  const reduced = design2026.css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\}\s*\}/g) ?? [];
  assert.ok(reduced.some((r) => /\.wr-animal[^{]*\*[^{]*\{\s*animation: none/.test(r)), "the animals hold still under reduced motion");
});

test("the Egg: not enough of the year to tell, naming the missing measure, its reason behind How we know", () => {
  const card = cardOf(render(<WrappedStory snapshot={wrapped({ personality: EGG })} />), "personality")!;
  assert.ok(element(card, 'data-art="egg"'));
  assert.match(face(card), /Not enough of the year to tell yet\./);
  assert.match(face(card), /how much your spending changed from month to month/);
  assert.doesNotMatch(face(card), /Keeper|Flow|Steady|Seasonal|Grower|Holder/);
  assert.deepEqual(srList(card), [
    "Your money personality is not ready yet",
    "Not enough of the year to tell yet",
    "There is no measure of how much your spending changed from month to month",
  ]);
  assert.match(howOf(card), /fewer than three whole months can be compared/);
  assert.doesNotMatch(face(card), /—|–/);
});

test("a snapshot without a personality plays no personality card", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  assert.equal(cardOf(html, "personality"), null);
});

/* FROZEN MEANS FROZEN (#177, ADR-0042). A year wrapped while the Tax pack was in core stored
   Germany's figure and keeps drawing it; a year wrapped since stores `NO_BENCHMARKS` and draws
   no population line. */
test("the population line: a frozen year draws the figure it stored, with its source and date; a new year stores none and draws none", () => {
  const de = cardOf(render(<WrappedStory snapshot={{ ...wrapped(), benchmarks: GERMAN_BENCHMARKS }} />), "money")!;
  const line = "Households in Germany saved 10.1% of their disposable income in 2025, according to Destatis";
  assert.ok(face(de).includes(`${line}.`), face(de));
  assert.ok(srList(de).includes(line));
  assert.match(howOf(de), /published 25 August 2026/);
  assert.match(howOf(de), /rough comparison/);

  const none = cardOf(render(<WrappedStory snapshot={{ ...wrapped(), benchmarks: NO_BENCHMARKS }} />), "money")!;
  assert.doesNotMatch(face(none), /Households/);
  assert.ok(!srList(none).some((l) => l.includes("Households")));
  assert.doesNotMatch(howOf(none), /Destatis/);
});
/* --- end #158 --- */

/* --- #159 --- */
const { SQUIRREL, OWL, BEE, FOX, DOLPHIN } = await import("./wrapped-fixture");

/* The six animals #159 draws, each with the sentence its traits make (proposal § 8)
   and the classes of its three loops: breathing, the blink, its signature act. */
const SIX = [
  { animal: "squirrel", p: SQUIRREL, name: "The Squirrel", traits: "Keeper, Steady and Holder",
    line: "You save a lot, spend evenly and keep most of your savings in cash", breathe: "wr-breathe", move: "wr-flick" },
  { animal: "owl", p: OWL, name: "The Owl", traits: "Keeper, Seasonal and Grower",
    line: "You save a lot, spend more in some months than others and invest most of your savings", breathe: "wr-breathe", move: "wr-turn" },
  { animal: "camel", p: CAMEL, name: "The Camel", traits: "Keeper, Seasonal and Holder",
    line: "You save a lot, spend more in some months than others and keep most of your savings in cash", breathe: "wr-breathe", move: "wr-chew" },
  { animal: "bee", p: BEE, name: "The Bee", traits: "Flow, Steady and Grower",
    line: "You save a little, spend evenly and invest most of your savings", breathe: "wr-hover", move: "wr-buzz" },
  { animal: "fox", p: FOX, name: "The Fox", traits: "Flow, Seasonal and Grower",
    line: "You save a little, spend more in some months than others and invest most of your savings", breathe: "wr-breathe", move: "wr-twitch" },
  { animal: "dolphin", p: DOLPHIN, name: "The Dolphin", traits: "Flow, Seasonal and Holder",
    line: "You save a little, spend more in some months than others and keep most of your savings in cash", breathe: "wr-bob", move: "wr-leap" },
] as const;

for (const a of SIX) {
  test(`${a.name}: its own drawing, hidden from a screen reader, with its name, sentence and traits`, () => {
    const card = cardOf(render(<WrappedStory snapshot={wrapped({ personality: a.p })} />), "personality")!;
    const art = element(card, `data-art="${a.animal}"`);
    assert.ok(art, `${a.animal} is drawn, not the Egg`);
    assert.match(art!, /aria-hidden="true"/);
    assert.match(art!, /viewBox="0 0 240 240"/);
    assert.match(face(card), new RegExp(a.name));
    assert.ok(face(card).includes(`${a.line}.`), face(card));
    assert.deepEqual(srList(card), [`Your money personality is the${a.name.slice(3)}`, a.traits, a.line]);
    assert.doesNotMatch(card, FORBIDDEN);
  });

  test(`${a.name} breathes, blinks and makes one signature move, each of them animated`, () => {
    const art = element(cardOf(render(<WrappedStory snapshot={wrapped({ personality: a.p })} />), "personality")!, `data-art="${a.animal}"`)!;
    for (const cls of [a.breathe, "wr-eye", a.move]) {
      assert.match(art, new RegExp(`class="${cls}"`), `${a.animal}: ${cls}`);
      assert.match(design2026.css, new RegExp(`\\.wr-animal \\.${cls}[^{]*\\{[^}]*animation:`), `${cls} is animated`);
    }
  });
}

test("the eight animals each have a drawing of their own, so only a missing personality draws the Egg", () => {
  const arts = [BEAVER, OTTER, ...SIX.map((a) => a.p)].map((p) =>
    attr(element(cardOf(render(<WrappedStory snapshot={wrapped({ personality: p })} />), "personality")!, "data-art=")!, "data-art"));
  assert.deepEqual(arts, ["beaver", "otter", "squirrel", "owl", "camel", "bee", "fox", "dolphin"]);
  /* Two drawings on one page keep their clip paths apart: every id is the drawing's own. */
  const ids = [...render(<>{SIX.map((a) => <WrappedStory key={a.animal} snapshot={wrapped({ personality: a.p })} />)}</>)
    .matchAll(/<clipPath id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, "no clip path id repeats");
});
/* --- end #159 --- */

/* --- #155 --- */
test("the merchant card: the place paid on the most days, how often, and the place with the most spend", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  const card = cardOf(html, "merchant")!;
  assert.ok(card, "the fixture's year has a merchant card");
  assert.deepEqual(srList(card), [
    "Your most visited place was Baeckerei Kraus",
    "You paid there on 148 days, about three a week",
    "You spent the most at Rewe Markt: €2,310",
  ]);
  assert.match(face(card), /Your most visited place was Baeckerei Kraus\./);
  assert.match(face(card), /148/);
  assert.match(face(card), /You spent the most at Rewe Markt: €2,310\./);
  assert.match(howOf(card), /A visit is a day you paid there/);
  assert.match(howOf(card), /1 hundred, 4 tens and 8 ones/);
});

test("the merchant card: one place both ways is said once; a withheld amount leaves the face and its reason is behind How we know", () => {
  const same = cardOf(render(<WrappedStory snapshot={wrapped({
    merchant: { mostSpent: { kind: "known", name: "Baeckerei Kraus", amount: 900 } },
  })} />), "merchant")!;
  assert.ok(srList(same).includes("It is also where you spent the most: €900"));

  const reason = "3 of your payments are in a currency with no exchange rate into EUR on their day, so no place can be named as the one you spent the most at";
  const card = cardOf(render(<WrappedStory snapshot={wrapped({
    merchant: { mostSpent: { kind: "withheld", reason }, unconverted: 3 },
  })} />), "merchant")!;
  assert.doesNotMatch(face(card), /spent the most|—/);
  assert.ok(!srList(card).some((l) => /spent the most/.test(l)));
  assert.match(howOf(card), /no exchange rate into EUR/);
});

test("the merchant card is skipped when the year has no spending; the subscriptions card when none are tracked", () => {
  const html = render(<WrappedStory snapshot={wrapped({ merchant: undefined, subscriptions: undefined })} />);
  assert.equal(cardOf(html, "merchant"), null);
  assert.equal(cardOf(html, "subscriptions"), null);
  assert.ok(cardOf(html, "intro") && cardOf(html, "money"), "the rest of the story still plays");
});

test("the subscriptions card: how many, what they cost a year, and the newest", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  const card = cardOf(html, "subscriptions")!;
  assert.ok(card);
  assert.deepEqual(srList(card), [
    "9 subscriptions were active in 2026",
    "Together they cost €1,240 a year",
    "The newest is Cloud storage, since 3 March",
  ]);
  assert.match(face(card), /subscriptions were active in 2026\./);
  assert.match(face(card), /Together they cost €1,240 a year\./);
  assert.match(face(card), /The newest is Cloud storage, since 3 March\./);
  assert.match(howOf(card), /a year, not what you paid/);
});

test("the subscriptions card: one with no price is named as left out; a withheld cost leaves the face; an older start says its year", () => {
  const unpriced = cardOf(render(<WrappedStory snapshot={wrapped({
    subscriptions: { count: 1, unpriced: 1, costPerYear: withheld("none of them has a price yet"), newest: { name: "Phone", since: "2024-05-02" } },
  })} />), "subscriptions")!;
  assert.deepEqual(srList(unpriced), [
    "1 subscription was active in 2026",
    "1 has no price yet",
    "The newest is Phone, since 2 May 2024",
  ]);
  assert.doesNotMatch(face(unpriced), /cost|—/);
  assert.match(howOf(unpriced), /none of them has a price yet/);

  const some = cardOf(render(<WrappedStory snapshot={wrapped({ subscriptions: { unpriced: 2 } })} />), "subscriptions")!;
  assert.ok(srList(some).includes("That leaves out 2 with no price yet"));
});

test("no NaN, undefined or Infinity on the merchant and subscriptions cards, at their edges", () => {
  for (const snapshot of [
    wrapped({ merchant: { mostVisited: { name: "A", days: 1 }, mostSpent: { kind: "known", name: "A", amount: 0.5 } } }),
    wrapped({ merchant: { mostVisited: { name: "A", days: 366 } } }),
    wrapped({ subscriptions: { count: 140, costPerYear: known(0) } }),
  ]) {
    assert.doesNotMatch(render(<WrappedStory snapshot={snapshot} />), FORBIDDEN);
  }
});
/* --- end #155 --- */
/* --- #160 --- */
test("the summary closes the story: the animal, the top Categories, the year in counts, the savings rate and the return", () => {
  const html = render(<WrappedStory snapshot={wrapped({ personality: BEAVER })} />);
  assert.equal(cardIds(html).at(-1), "summary");
  const card = cardOf(html, "summary")!;
  assert.deepEqual(srList(card), [
    "Your 2026, wrapped: the Beaver",
    "Your top categories: Housing, Groceries, Travel, Eating out and Transport",
    "You saved 28% of what you earned",
    "Your investments returned +6.4%",
    "You paid in at least 5 countries",
    "You had 9 subscriptions",
    "You paid at Baeckerei Kraus on 148 days",
  ]);
  const f = face(card);
  for (const s of ["The Beaver", "2026", "Housing", "Transport", "28%", "+6.4%", "at least 5", "9", "148", "Baeckerei Kraus"]) {
    assert.ok(f.includes(s), `${s} is not on the face: ${f}`);
  }
  assert.match(card, /data-art="beaver"/);
  assert.match(howOf(card), /appears earlier in the story/);
});

test("the summary is skipped on a snapshot without a personality, since it opens with the animal", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  assert.equal(cardOf(html, "summary"), null);
});

test("the summary leaves out a line whose figure is withheld or whose card is absent, with no dash in its place", () => {
  const s = wrapped({
    personality: EGG, money: { savingsRate: withheld("no income") },
    travel: undefined, categories: undefined, merchant: undefined, subscriptions: undefined,
  });
  s.facts.portfolio = { kind: "withheld", reason: "nothing held" };
  const card = cardOf(render(<WrappedStory snapshot={s} />), "summary")!;
  assert.deepEqual(srList(card), ["Your 2026, wrapped: the Egg"]);
  assert.doesNotMatch(face(card), /—|–|%|countries|subscriptions|categories/);
  assert.doesNotMatch(card, FORBIDDEN);
});

test("one country, one subscription and one day are singular; an exact country count says no 'at least'", () => {
  const card = cardOf(render(<WrappedStory snapshot={wrapped({
    personality: OTTER, travel: { countries: { count: 1, atLeast: false } }, subscriptions: { count: 1 },
    merchant: { mostVisited: { name: "Kiosk", days: 1 } },
  })} />), "summary")!;
  const list = srList(card);
  assert.ok(list.includes("You paid in 1 country"), list.join(" | "));
  assert.ok(list.includes("You had 1 subscription"));
  assert.ok(list.includes("You paid at Kiosk on 1 day"));
});

test("the money, portfolio, personality and summary cards can be shared, and no other", () => {
  const html = render(<WrappedStory snapshot={wrapped({ personality: BEAVER })} />);
  const shareable = [...html.matchAll(/data-card="([^"]+)"[^>]*data-shareable=""/g)].map((m) => m[1]);
  assert.deepEqual(shareable, ["money", "portfolio", "personality", "summary"]);
});
/* --- end #160 --- */

/* --- review fixes --- */
test("lines with no exchange rate are the intro's caveat, on its face and in its list, and the money card's How names them", () => {
  const html = render(<WrappedStory snapshot={wrapped({ intro: { unconverted: 3 } })} />);
  const intro = cardOf(html, "intro")!;
  const said = "3 transactions are in a currency with no exchange rate on their day, so every amount leaves them out.";
  assert.ok(face(intro).includes(said), face(intro));
  assert.ok(srList(intro).includes(said.replace(/\.$/, "")));
  assert.match(howOf(cardOf(html, "money")!), /leave out 3 transactions in a currency with no exchange rate/);

  const one = cardOf(render(<WrappedStory snapshot={wrapped({ intro: { unconverted: 1 } })} />), "intro")!;
  assert.ok(face(one).includes("1 transaction is in a currency with no exchange rate on its day, so every amount leaves it out."), face(one));
  const none = render(<WrappedStory snapshot={wrapped({ intro: { unconverted: 0 } })} />);
  assert.doesNotMatch(none, /no exchange rate/);
});

test("a year wrapped without a sync says so on the intro, on its face and in its list", () => {
  const intro = cardOf(render(<WrappedStory snapshot={wrapped({ intro: { syncSkipped: true } })} />), "intro")!;
  const said = "Your sources were not synced when you wrapped your year, so each is counted up to its last sync.";
  assert.ok(face(intro).includes(said), face(intro));
  assert.ok(srList(intro).includes(said.replace(/\.$/, "")));
  assert.doesNotMatch(render(<WrappedStory snapshot={wrapped({ intro: { syncSkipped: false } })} />), /were not synced/);
});

test("no card names the day of the cutoff, on its face, in its list or behind How we know: the cutoff is stored, not shown", () => {
  /* Proposal decision 7. The story is about the year, not the day it was cut; a
     window that has to be described is "to the Wrapped cutoff". */
  for (const snapshot of [
    wrapped(),
    wrapped({ window: { partialMonth: null }, intro: { partialMonthLeftOut: { month: "2026-12", coveredBy: ["ING (DE)"] } } }),
  ]) {
    const html = render(<WrappedStory snapshot={snapshot} />);
    assert.ok(cardIds(html).length >= 8, "the fixture plays most of the story");
    assert.doesNotMatch(text(html), /22 December/);
  }
  const intro = cardOf(render(<WrappedStory snapshot={wrapped()} />), "intro")!;
  assert.match(face(intro), /Counted from 1 January to the Wrapped cutoff\./);
  assert.match(howOf(intro), /from 1 January to the Wrapped cutoff/);
});

test("the big figures count up, and the server's markup is already the final figure", () => {
  /* Proposal § 10. The count is drawn on the client over the text the server sent;
     a reader with no script or with reduced motion reads the real value. */
  const html = render(<WrappedStory snapshot={wrapped()} />);
  const counts = (id: string) => [...(cardOf(html, id) ?? "").matchAll(/<span data-count-up="">([^<]*)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(counts("money"), ["18%"]);
  assert.deepEqual(counts("portfolio"), ["+6.4%"]);
  assert.equal(counts("merchant").length, 1);
  assert.equal(counts("subscriptions").length, 1);
});

test("the frame takes its colours from the design, before and after the wrap, and the shared stage names none", async () => {
  /* Review of #160: the stage's sheet named the 2026 dyes outside the pinned folder. */
  const { readFileSync } = await import("node:fs");
  const { STAGE } = await import("@/wrapped/designs/2026/surfaces");
  for (const html of [render(<WrappedStory snapshot={wrapped()} />), render(<PreWrap year={2026} today="2026-12-23" sources={[]} />)]) {
    const stage = html.match(/<div class="wr-stage" style="([^"]*)"/)?.[1] ?? "";
    assert.ok(stage.includes(`--wr-stage-paper:${STAGE.paper}`), stage);
    assert.ok(stage.includes(`--wr-stage-backdrop:${STAGE.backdrop}`), stage);
  }
  assert.doesNotMatch(readFileSync("src/wrapped/stage.ts", "utf8"), /#[0-9a-f]{6}\b|rgba?\((?!0,0,0)/i);
});
