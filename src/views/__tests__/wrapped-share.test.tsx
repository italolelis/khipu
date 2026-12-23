import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SHARE_ALLOW_LIST } from "@/lib/wrapped/facts";
import { shareInputs } from "@/lib/wrapped/share";
import { design2026 } from "@/wrapped/designs/2026";
import { text } from "./render";
import { BEAVER, known, wrapped } from "./wrapped-fixture";

/* ---------------------------------------------------------------------------
   THE SHARE IMAGE, AS DRAWN (#160, proposal § 11).

   The whole chain a shared PNG comes from, short of Satori: a snapshot with a
   name or an amount in every corner, cut down by `shareInputs`, drawn by the 2026
   design's `Image`. The markup is what Satori turns into pixels, so a string that
   is not in it is not on the image.
--------------------------------------------------------------------------- */

const Image = design2026.share!.Image;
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
const drawn = (on: string[], size: "story" | "square" = "story") =>
  text(renderToStaticMarkup(<Image inputs={shareInputs(poisoned(), on)} size={size} />));

const NEVER = ["Secret Merchant", "Secret subscription", "Second secret category", "Secret Bank",
  "Spain", "Portugal", "ES", "PT", "987", "876", "765", "654", "321", "210", "€", "EUR"];

for (const size of ["story", "square"] as const) {
  test(`${size}: with every item ticked, the image says the rates, the return, the count and the top Category, and nothing else`, () => {
    const t = drawn(ALL, size);
    for (const s of ["My 2026 in money", "The Beaver", "Keeper · Steady · Grower", "28%", "15%", "saved in 2025", "+6.4%", "at least 5", "countries I paid in", "Secret category", "Khipu Wrapped"]) {
      assert.ok(t.includes(s), `${s} is missing from: ${t}`);
    }
    for (const s of NEVER) assert.ok(!t.includes(s), `${s} reached the image: ${t}`);
  });
}

test("with the sheet's defaults, the top Category and the country count are not on the image", () => {
  const t = drawn(DEFAULT);
  assert.ok(t.includes("28%") && t.includes("+6.4%"));
  for (const s of [...NEVER, "Secret category", "countries I paid in"]) assert.ok(!t.includes(s), `${s} reached the image: ${t}`);
});

test("the animal is drawn inline, still and without components, and the Egg is named when there is no animal", () => {
  const html = renderToStaticMarkup(<Image inputs={shareInputs(poisoned(), DEFAULT)} size="story" />);
  assert.match(html, /<svg width="560" height="560" viewBox="0 0 100 100">/);
  assert.match(html, /clip-path="url\(#share-animal-body\)"/, "the beaver's parts, under the image's fixed ids");
  assert.doesNotMatch(html, /class="wr-/, "no motion classes on a still image");
  const egg = shareInputs(wrapped({ personality: { ...BEAVER, result: { kind: "egg", missing: ["spendChange"] } } }), DEFAULT);
  assert.ok(text(renderToStaticMarkup(<Image inputs={egg} size="square" />)).includes("The Egg"));
});

test("every value hangs from a cord of the same length, whatever its size", () => {
  const html = renderToStaticMarkup(<Image inputs={shareInputs(poisoned(), ALL)} size="story" />);
  /* A pendant is `M12 y Q 50 y+5 86 y`: from the upright to x = 86, whatever the value. */
  const pendants = [...html.matchAll(/d="M(\d+) ([\d.]+) Q (\d+) ([\d.]+) (\d+) ([\d.]+)"/g)]
    .map((m) => m.slice(1).map(Number)).map(([x0, y0, qx, qy, x1, y1]) => [x0, qx, x1, qy! - y0!, y1! - y0!]);
  assert.equal(pendants.length, 5);
  for (const p of pendants) assert.deepEqual(p, [12, 50, 86, 5, 0]);
});

test("the sheet's labels: one per allow-listed path, in the proposal's order", () => {
  assert.deepEqual(Object.entries(design2026.share!.items), [
    ["money.savingsRate.value", "Savings rate"],
    ["money.lastYearSavingsRate.value", "Savings rate last year"],
    ["portfolio.twr", "Investment return"],
    ["travel.countries.count", "Countries"],
    ["categories.top.0.name", "Top category"],
  ]);
  assert.deepEqual(Object.keys(design2026.share!.items).sort(), [...ALL].sort());
});

/* ---- the sheet ---------------------------------------------------------- */

const { mockNavigation, render: renderView, element, attr, all } = await import("./render");
mockNavigation("/insights/wrapped/2026");
const { ShareSheet } = await import("@/components/wrapped/ShareSheet");
const { WrappedStory } = await import("@/views/Wrapped");

/* In the design's order, ticked as the allow-list says: how `WrappedStory` builds them. */
const ITEMS = Object.entries(design2026.share!.items)
  .map(([fact, label]) => ({ fact, label, ticked: SHARE_ALLOW_LIST.find((s) => s.fact === fact)!.ticked }));

test("the sheet lists the five items, the top Category and the country count unticked", () => {
  const html = renderView(<ShareSheet year={2026} items={ITEMS} onClose={() => {}} />);
  const boxes = all(html, "share-item").map((li) => ({
    label: text(li), checked: /<input[^>]*checked=""/.test(li),
  }));
  assert.deepEqual(boxes, [
    { label: "Savings rate", checked: true },
    { label: "Savings rate last year", checked: true },
    { label: "Investment return", checked: true },
    { label: "Countries", checked: false },
    { label: "Top category", checked: false },
  ]);
  assert.match(html, /<dialog[^>]*aria-labelledby="wr-sheet-title"/);
});

test("the preview is the server's image of exactly what is ticked, at the chosen size", () => {
  const html = renderView(<ShareSheet year={2026} items={ITEMS} onClose={() => {}} />);
  const src = attr(element(html, 'data-slot="share-preview"')!, "src")!.replace(/&amp;/g, "&");
  const url = new URL(src, "http://khipu.test");
  assert.equal(url.pathname, "/insights/wrapped/2026/share");
  assert.equal(url.searchParams.get("size"), "story");
  assert.deepEqual(url.searchParams.get("on")!.split(","), ["money.savingsRate.value", "money.lastYearSavingsRate.value", "portfolio.twr"]);
});

test("where the browser cannot share files, the sheet offers Copy image and Download, and never a link", () => {
  const html = renderView(<ShareSheet year={2026} items={ITEMS} onClose={() => {}} />);
  const t = text(html);
  assert.match(t, /Copy image/);
  assert.match(t, /Download/);
  assert.doesNotMatch(t, /Share…|link|URL/i);
  assert.doesNotMatch(html, /<a [^>]*href="http/);
});

test("the story offers Share only when the design draws an image, and only the items this year has", () => {
  const s = wrapped({ personality: BEAVER, travel: undefined });
  const html = renderView(<WrappedStory snapshot={s} />);
  const button = element(html, 'data-slot="wrapped-share"');
  assert.ok(button, "a Share button");
  /* The first card is the intro, which is not shareable: the button is there, hidden. */
  assert.notEqual(attr(button, "hidden"), null);
  assert.match(html, /data-share-items="[^"]*money\.savingsRate\.value/);
  assert.doesNotMatch(html, /data-share-items="[^"]*travel\.countries\.count/, "no travel card, no country count to offer");
});

test("every animal draws on the share image through Satori, which refuses what a browser forgives", async () => {
  const { shareImage } = await import("@/app/insights/wrapped/[year]/share/image");
  const animals = ["beaver", "squirrel", "owl", "camel", "bee", "otter", "fox", "dolphin"] as const;
  for (const animal of animals) {
    const s = wrapped({ personality: { ...BEAVER, result: { kind: "animal", animal, traits: ["keeper", "steady", "grower"] } } });
    const res = (await shareImage({ designVersion: "2026", inputs: shareInputs(s, DEFAULT) }, "square"))!;
    const png = Buffer.from(await res.arrayBuffer());
    assert.equal(png.subarray(1, 4).toString("latin1"), "PNG", animal);
  }
});

test("an exact country count is shared without 'at least'", () => {
  const exact = wrapped({ personality: BEAVER, travel: { countries: { count: 3, atLeast: false } } });
  const t = text(renderToStaticMarkup(<Image inputs={shareInputs(exact, ["travel.countries.count"])} size="story" />));
  assert.ok(t.includes("3") && t.includes("countries I paid in"), t);
  assert.ok(!t.includes("at least"), t);
});
