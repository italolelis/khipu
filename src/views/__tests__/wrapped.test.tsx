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
const howOf = (card: string) => text(element(card, "data-how") ?? "");
/** What a sighted reader sees on the card's face: not its sr-only list, not "How we know". */
const face = (card: string) => reading(card.replace(/<ul class="sr-only"[\s\S]*?<\/ul>/g, "")
  .replace(/<div[^>]*data-how[\s\S]*?<\/div>/, ""));

test("the story plays the intro and the money card, in that order, each with its own list", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  // The first two in story order; each later card's own test places it (a card ticket adds one without editing this line).
  assert.deepEqual([...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1]).slice(0, 2), ["intro", "money"]);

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
  assert.ok(panels.length >= 2);
  assert.equal(attr(panels[0]!, "hidden"), null);
  assert.notEqual(attr(panels[1]!, "hidden"), null);
});

test("the player: a tab per card, a polite live region, a close that leads back to Insights", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map((m) => m[0]);
  const cards = [...html.matchAll(/data-card="/g)].length;
  assert.equal(tabs.length, cards, "one tab per card");
  assert.match(tabs[0]!, /aria-selected="true"/);
  assert.match(tabs[1]!, /aria-selected="false"/);
  assert.match(html, /role="tablist"/);
  assert.match(html, new RegExp(`aria-live="polite"[^>]*>Card 1 of ${cards}: Your year in money<`));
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

/* --- #156 --- */
test("the portfolio card: the year's return, every month as a cord, the best and worst month, the dividends", () => {
  const html = render(<WrappedStory snapshot={wrapped()} />);
  const ids = [...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.indexOf("portfolio") > ids.indexOf("money"), "investments come after the money card");
  const card = cardOf(html, "portfolio")!;
  assert.deepEqual(srList(card), [
    "Your investments returned +6.4% from 1 January to 22 December",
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
