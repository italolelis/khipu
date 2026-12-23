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

/** The image's words, without the embedded drawing (a base64 SVG that spells nothing). */
const drawn = (on: string[], size: "story" | "square" = "story") =>
  text(renderToStaticMarkup(<Image inputs={shareInputs(poisoned(), on)} size={size} />).replace(/src="data:[^"]*"/g, ""));

const NEVER = ["Secret Merchant", "Secret subscription", "Second secret category", "Secret Bank",
  "Spain", "Portugal", "ES", "PT", "987", "876", "765", "654", "321", "210", "€", "EUR"];

for (const size of ["story", "square"] as const) {
  test(`${size}: with every item ticked, the image says the rates, the return, the count and the top Category, and nothing else`, () => {
    const t = drawn(ALL, size);
    for (const s of ["My 2026 in money", "The Beaver", "Keeper · Steady · Grower", "18%", "15%", "saved in 2025", "+6.4%", "5", "countries I paid in", "Secret category", "Khipu Wrapped"]) {
      assert.ok(t.includes(s), `${s} is missing from: ${t}`);
    }
    for (const s of NEVER) assert.ok(!t.includes(s), `${s} reached the image: ${t}`);
  });
}

test("with the sheet's defaults, the top Category and the country count are not on the image", () => {
  const t = drawn(DEFAULT);
  assert.ok(t.includes("18%") && t.includes("+6.4%"));
  for (const s of [...NEVER, "Secret category", "countries I paid in"]) assert.ok(!t.includes(s), `${s} reached the image: ${t}`);
});

test("the animal is drawn as an image, and the Egg is named when there is no animal", () => {
  const html = renderToStaticMarkup(<Image inputs={shareInputs(poisoned(), DEFAULT)} size="story" />);
  assert.match(html, /<img[^>]*src="data:image\/svg\+xml;base64,/);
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
