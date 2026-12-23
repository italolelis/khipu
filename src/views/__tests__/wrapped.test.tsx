import assert from "node:assert/strict";
import { test } from "node:test";
import { all, attr, element, FORBIDDEN, mockNavigation, privacyContract, reading, render, text } from "./render";
import { wrapped, withheld } from "./wrapped-fixture";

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
  const html = render(<PreWrap year={2026} today="2026-12-23" sources={[]} />);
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
    "December, to 22 December: €2,000",
    "You spent the most in August and the least in November",
  ]);
  assert.match(face(card), /You spent the most in August and the least in November\./);
  assert.match(face(card), /December is counted to 22 December, so it is not ranked\./);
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
  assert.deepEqual(srList(card), ["November: €2,400", "December, to 22 December: €2,000"]);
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

/* --- #158 --- */
const { BEAVER, OTTER, CAMEL, EGG, GERMAN_BENCHMARKS } = await import("./wrapped-fixture");
const { design2026 } = await import("@/wrapped/designs/2026");

test("the personality card plays after the money card: the reveal, then the Beaver, its sentence and three traits", () => {
  const html = render(<WrappedStory snapshot={wrapped({ personality: BEAVER })} />);
  const ids = [...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(ids.at(-1), "personality", "second to last once the summary (#160) lands; last until then");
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
  assert.match(howOf(card), /fewer than four whole months/);
  assert.doesNotMatch(face(card), /—|–/);
});

test("a year on an undrawn animal is named and described, drawn as the Egg until its drawing lands", () => {
  const card = cardOf(render(<WrappedStory snapshot={wrapped({ personality: CAMEL })} />), "personality")!;
  assert.ok(element(card, 'data-art="egg"'), "the Egg's drawing stands in");
  assert.match(face(card), /The Camel/);
  assert.match(face(card), /You save a lot, spend more in some months than others and keep most of your savings in cash\./);
  assert.equal(srList(card)[0], "Your money personality is the Camel");
});

test("a snapshot without a personality plays no personality card", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  assert.equal(cardOf(html, "personality"), null);
});

test("the population line: Germany's figure under the money card, with its source and date, and none without a pack figure", () => {
  const de = cardOf(render(<WrappedStory snapshot={{ ...wrapped(), benchmarks: GERMAN_BENCHMARKS }} />), "money")!;
  const line = "Households in Germany saved 10.1% of their disposable income in 2025, according to Destatis";
  assert.ok(face(de).includes(`${line}.`), face(de));
  assert.ok(srList(de).includes(line));
  assert.match(howOf(de), /published 25 August 2026/);
  assert.match(howOf(de), /rough comparison/);

  const none = cardOf(render(<WrappedStory snapshot={wrapped()} />), "money")!;
  assert.doesNotMatch(face(none), /Households/);
  assert.ok(!srList(none).some((l) => l.includes("Households")));
  assert.doesNotMatch(howOf(none), /Destatis/);
});
/* --- end #158 --- */
