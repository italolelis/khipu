import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SHARE_ALLOW_LIST } from "@/lib/wrapped/facts";
import { shareInputs, type ShareCard } from "@/lib/wrapped/share";
import { shareFor } from "@/wrapped/share";
import { text } from "./render";
import { BEAVER, known, wrapped } from "./wrapped-fixture";

/* ---------------------------------------------------------------------------
   THE SHARE IMAGE, AS DRAWN (#160, proposal § 11).

   The whole chain a shared PNG comes from, short of Satori: a snapshot with a
   name or an amount in every corner, cut down by `shareInputs` for one card, drawn
   by the 2026 `Image` (`src/wrapped/share/`). The markup is what Satori turns into pixels, so a string that
   is not in it is not on the image.
--------------------------------------------------------------------------- */

const DRAWING = shareFor("2026")!;
const Image = DRAWING.Image;
const ALL = SHARE_ALLOW_LIST.map((s) => s.fact);
const DEFAULT = SHARE_ALLOW_LIST.filter((s) => s.ticked).map((s) => s.fact);

const poisoned = () => wrapped({
  personality: BEAVER,
  money: { moneyIn: 987654.32, spent: 876543.21, invested: 765432.1 },
  categories: {
    top: [{ name: "Secret category", amount: 654321.09, share: 35 }, { name: "Second secret category", amount: 1, share: 1 }],
    biggestChange: { kind: "known", name: "Second secret category", rise: 9 },
  },
  merchant: { mostVisited: { name: "Secret Merchant GmbH", days: 148 }, mostSpent: { kind: "known", name: "Secret Merchant GmbH", amount: 321098.76 } },
  subscriptions: { newest: { name: "Secret subscription", since: "2026-03-03" }, costPerYear: known(210987.65) },
  travel: { home: "ES", days: [{ country: "ES", days: 180 }, { country: "PT", days: 3 }], noCountry: ["Secret Bank"] },
});

/** The image's words. */
const drawn = (on: string[], size: "story" | "square" = "story", card: ShareCard = "summary") =>
  text(renderToStaticMarkup(<Image inputs={shareInputs(poisoned(), card, on)} size={size} />));

const NEVER = ["Secret Merchant", "Secret subscription", "Second secret category", "Secret Bank",
  "Spain", "Portugal", "ES", "PT", "987", "876", "765", "654", "321", "210", "€", "EUR"];

for (const size of ["story", "square"] as const) {
  test(`${size}: with every item ticked, the summary's image says every allow-listed figure, and nothing else`, () => {
    const t = drawn(ALL, size);
    for (const s of ["My 2026 in money", "The Beaver", "Keeper · Steady · Grower", "28%", "15%", "saved in 2025",
      "10 of 11", "months I spent no more than I earned", "August", "my biggest month", "November", "my quietest month",
      "+6.4%", "17%", "my spending moved month to month", "9", "subscriptions",
      "at least 5", "countries I paid in", "Secret category", "Khipu Wrapped"]) {
      assert.ok(t.includes(s), `${s} is missing from: ${t}`);
    }
    for (const s of NEVER) assert.ok(!t.includes(s), `${s} reached the image: ${t}`);
  });
}

test("with the sheet's defaults, the top Category, the counts and the ranked months are not on the image", () => {
  const t = drawn(DEFAULT);
  assert.ok(t.includes("28%") && t.includes("+6.4%") && t.includes("10 of 11"));
  for (const s of [...NEVER, "Secret category", "countries I paid in", "subscriptions", "my biggest month"]) {
    assert.ok(!t.includes(s), `${s} reached the image: ${t}`);
  }
});

for (const size of ["story", "square"] as const) {
  test(`${size}: the money card's image is the money, with no animal on it`, () => {
    const html = renderToStaticMarkup(<Image inputs={shareInputs(poisoned(), "money", ALL)} size={size} />);
    const t = text(html);
    for (const s of ["My year in money", "2026", "28%", "saved in 2025", "10 of 11", "August", "Khipu Wrapped"]) assert.ok(t.includes(s), `${s} is missing from: ${t}`);
    for (const s of [...NEVER, "The Beaver", "Keeper", "+6.4%", "17%", "Secret category", "subscriptions"]) assert.ok(!t.includes(s), `${s} reached the image: ${t}`);
    assert.doesNotMatch(html, /share-animal/);
  });

  test(`${size}: the portfolio card's image is the return, and the personality's is the animal and its axes`, () => {
    const p = drawn(ALL, size, "portfolio");
    assert.ok(p.includes("My year in investments") && p.includes("+6.4%"), p);
    for (const s of ["The Beaver", "28%", "10 of 11"]) assert.ok(!p.includes(s), `${s} on the portfolio image: ${p}`);
    const m = drawn(ALL, size, "personality");
    for (const s of ["My 2026 money personality", "The Beaver", "Keeper · Steady · Grower", "28%", "17%"]) assert.ok(m.includes(s), `${s} is missing from: ${m}`);
    for (const s of ["+6.4%", "saved in 2025", "10 of 11"]) assert.ok(!m.includes(s), `${s} on the personality image: ${m}`);
  });
}


test("the animal is drawn inline, still and without components, and the Egg is named when there is no animal", () => {
  const html = renderToStaticMarkup(<Image inputs={shareInputs(poisoned(), "personality", DEFAULT)} size="story" />);
  assert.match(html, /<svg width="560" height="560" viewBox="0 0 100 100">/);
  assert.match(html, /clip-path="url\(#share-animal-body\)"/, "the beaver's parts, under the image's fixed ids");
  assert.doesNotMatch(html, /class="wr-/, "no motion classes on a still image");
  const egg = shareInputs(wrapped({ personality: { ...BEAVER, result: { kind: "egg", missing: ["spendChange"] } } }), "summary", DEFAULT);
  assert.ok(text(renderToStaticMarkup(<Image inputs={egg} size="square" />)).includes("The Egg"));
});

test("every value hangs from a cord of the same length, whatever its size", () => {
  const html = renderToStaticMarkup(<Image inputs={shareInputs(poisoned(), "summary", ALL)} size="story" />);
  /* A pendant is `M12 y Q 50 y+5 86 y`: from the upright to x = 86, whatever the value. */
  const pendants = [...html.matchAll(/d="M(\d+) ([\d.]+) Q (\d+) ([\d.]+) (\d+) ([\d.]+)"/g)]
    .map((m) => m.slice(1).map(Number)).map(([x0, y0, qx, qy, x1, y1]) => [x0, qx, x1, qy! - y0!, y1! - y0!]);
  assert.equal(pendants.length, 10);
  for (const p of pendants) assert.deepEqual(p, [12, 50, 86, 5, 0]);
});

test("the sheet's labels: one per allow-listed path, in the story's order", () => {
  assert.deepEqual(Object.entries(DRAWING.items), [
    ["money.savingsRate.value", "Savings rate"],
    ["money.lastYearSavingsRate.value", "Savings rate last year"],
    ["money.monthsWithData", "Months within income"],
    ["months.ranked.biggest", "Biggest and quietest month"],
    ["portfolio.twr", "Investment return"],
    ["personality.spendChange.value", "Spending change"],
    ["subscriptions.count", "Subscriptions"],
    ["travel.countries.count", "Countries"],
    ["categories.top.0.name", "Top category"],
  ]);
  assert.deepEqual(Object.keys(DRAWING.items).sort(), [...ALL].sort());
});

/* ---- the sheet ---------------------------------------------------------- */

const { mockNavigation, render: renderView, element, attr, all } = await import("./render");
mockNavigation("/insights/wrapped/2026");
const { ShareSheet } = await import("@/components/wrapped/ShareSheet");
const { WrappedStory } = await import("@/views/Wrapped");
const { shareCardsFor } = await import("@/wrapped/share");
const { cardsFor, designFor } = await import("@/wrapped/designs");

/** What the story hands each card's sheet, as `WrappedStory` builds it. */
const sheets = (s = poisoned()) => shareCardsFor(s, cardsFor(designFor("2026")!, s))!.cards;
const ITEMS = sheets().money!;

test("the money card's sheet lists its own items, the ranked months unticked", () => {
  const html = renderView(<ShareSheet year={2026} card="money" items={ITEMS} onClose={() => {}} />);
  const boxes = all(html, "share-item").map((li) => ({
    label: text(li), checked: /<input[^>]*checked=""/.test(li),
  }));
  assert.deepEqual(boxes, [
    { label: "Savings rate", checked: true },
    { label: "Savings rate last year", checked: true },
    { label: "Months within income", checked: true },
    { label: "Biggest and quietest month", checked: false },
  ]);
  assert.match(html, /<dialog[^>]*aria-labelledby="wr-sheet-title"/);
  assert.match(text(html), /Share this card/);
});

test("each shareable card gets a sheet of its own, the summary's with every item this year has", () => {
  const all = sheets();
  assert.deepEqual(Object.keys(all).sort(), ["money", "personality", "portfolio", "summary"]);
  assert.deepEqual(all.portfolio!.map((i) => i.fact), ["portfolio.twr"]);
  assert.deepEqual(all.personality!.map((i) => i.fact), ["money.savingsRate.value", "personality.spendChange.value"]);
  assert.deepEqual(all.summary!.map((i) => i.fact), Object.keys(DRAWING.items));
});

test("a card with nothing to draw offers no Share, and a withheld figure is not offered", () => {
  const s = poisoned();
  s.facts.portfolio = { kind: "withheld", reason: "nothing held" };
  const all = sheets(s);
  assert.equal(all.portfolio, undefined, "a withheld return leaves the portfolio image empty");
  assert.ok(!all.summary!.some((i) => i.fact === "portfolio.twr"));
  /* The personality's image always has its animal, even with no item to tick. */
  const egg = wrapped({ personality: { ...BEAVER, savingsRate: { kind: "withheld", reason: "no income" }, spendChange: { kind: "withheld", reason: "too few months" } } });
  assert.deepEqual(sheets(egg).personality, []);
});

test("the preview is the server's image of exactly what is ticked, at the chosen size", () => {
  const html = renderView(<ShareSheet year={2026} card="money" items={ITEMS} onClose={() => {}} />);
  const src = attr(element(html, 'data-slot="share-preview"')!, "src")!.replace(/&amp;/g, "&");
  const url = new URL(src, "http://khipu.test");
  assert.equal(url.pathname, "/insights/wrapped/2026/share");
  assert.equal(url.searchParams.get("card"), "money");
  assert.equal(url.searchParams.get("size"), "story");
  assert.deepEqual(url.searchParams.get("on")!.split(","), ["money.savingsRate.value", "money.lastYearSavingsRate.value", "money.monthsWithData"]);
});

test("where the browser cannot share files, the sheet offers Copy image and Download, and never a link", () => {
  const html = renderView(<ShareSheet year={2026} card="money" items={ITEMS} onClose={() => {}} />);
  const t = text(html);
  assert.match(t, /Copy image/);
  assert.match(t, /Download/);
  assert.doesNotMatch(t, /Share…|link|URL/i);
  assert.doesNotMatch(html, /<a [^>]*href="http/);
});

test("the story offers Share only on a card with an image, and only the items this year has", () => {
  const s = wrapped({ personality: BEAVER, travel: undefined });
  const html = renderView(<WrappedStory snapshot={s} />);
  const button = element(html, 'data-slot="wrapped-share"');
  assert.ok(button, "a Share button");
  /* The first card is the intro, which is not shareable: the button is there, hidden. */
  assert.notEqual(attr(button, "hidden"), null);
  assert.ok(!sheets(s).summary!.some((i) => i.fact === "travel.countries.count"), "no travel card, no country count to offer");
});

test("every animal draws on the share image through Satori, which refuses what a browser forgives", async () => {
  const { shareImage } = await import("@/app/insights/wrapped/[year]/share/image");
  const animals = ["beaver", "squirrel", "owl", "camel", "bee", "otter", "fox", "dolphin"] as const;
  for (const animal of animals) {
    const s = wrapped({ personality: { ...BEAVER, result: { kind: "animal", animal, traits: ["keeper", "steady", "grower"] } } });
    const res = (await shareImage({ designVersion: "2026", inputs: shareInputs(s, "summary", DEFAULT) }, "square"))!;
    const png = Buffer.from(await res.arrayBuffer());
    assert.equal(png.subarray(1, 4).toString("latin1"), "PNG", animal);
  }
  for (const card of ["money", "portfolio", "personality"] as const) {
    const res = (await shareImage({ designVersion: "2026", inputs: shareInputs(poisoned(), card, ALL) }, "story"))!;
    assert.equal(Buffer.from(await res.arrayBuffer()).subarray(1, 4).toString("latin1"), "PNG", card);
  }
});

test("an exact country count is shared without 'at least'", () => {
  const exact = wrapped({ personality: BEAVER, travel: { countries: { count: 3, atLeast: false } } });
  const t = text(renderToStaticMarkup(<Image inputs={shareInputs(exact, "summary", ["travel.countries.count"])} size="story" />));
  assert.ok(t.includes("3") && t.includes("countries I paid in"), t);
  assert.ok(!t.includes("at least"), t);
});

test("months within income are counted out of the months with data, never a gap in the data", () => {
  const drawnMoney = (s: ReturnType<typeof wrapped>) => text(renderToStaticMarkup(<Image inputs={shareInputs(s, "money", ALL)} size="story" />));
  assert.ok(drawnMoney(wrapped({ money: { monthsSpentOverIncome: [] } })).includes("11 of 11"));
  /* Three months with no rows at all: not three more months within income. */
  const gaps = wrapped({ money: { monthsSpentOverIncome: ["2026-02"], monthsWithData: ["2026-01", "2026-02", "2026-03", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"] } });
  assert.ok(drawnMoney(gaps).includes("7 of 8"), drawnMoney(gaps));
  /* No month with data, or a row wrapped before the field: nothing said, and nothing offered. */
  const none = wrapped({ money: { monthsSpentOverIncome: [], monthsWithData: [] } });
  assert.ok(!drawnMoney(none).includes("months I spent"));
  assert.ok(!sheets(none).money!.some((i) => i.fact === "money.monthsWithData"));
  const before = wrapped();
  delete (before.facts.money as { monthsWithData?: string[] }).monthsWithData;
  assert.ok(!drawnMoney(before).includes("months I spent"));
  assert.ok(!sheets(before).money!.some((i) => i.fact === "money.monthsWithData"));
});
