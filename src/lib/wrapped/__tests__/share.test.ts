import assert from "node:assert/strict";
import { test } from "node:test";
import { READER_NAMED, SHARE_ALLOW_LIST } from "@/lib/wrapped/facts";
import { SHARE_FRAME, shareInputs, readerNamed } from "@/lib/wrapped/share";
import { BEAVER, known, withheld, wrapped } from "@/views/__tests__/wrapped-fixture";

/* ---------------------------------------------------------------------------
   WHAT A SHARE IMAGE MAY CARRY (#160, proposal § 11).

   THE IMAGE IS BUILT FROM PATHS, NOT FROM A SNAPSHOT. `shareInputs` copies the
   value at each allow-listed path, and nothing else, into what the image is drawn
   from; so these tests poison every other corner of a snapshot with a name or an
   amount nobody would write twice, and assert that none of it comes out. A field
   a later card adds to the facts is out of the image until someone puts its path
   on the list, which is the direction a privacy rule has to fail in.
--------------------------------------------------------------------------- */

const MERCHANT = "Secret Merchant GmbH";
const SUBSCRIPTION = "Secret subscription";
const CATEGORY = "Secret category";
const OTHER_CATEGORY = "Second secret category";
const SOURCE = "Secret Bank";
const COUNTRY = "ZZ";

/** A year with every name and amount the image must never carry, each one unlikely enough to grep for. */
const poisoned = () => wrapped({
  money: { moneyIn: 987654.32, spent: 876543.21, invested: 765432.1, savingsRate: known(18), lastYearSavingsRate: known(15) },
  categories: {
    top: [{ name: CATEGORY, amount: 654321.09, share: 35 }, { name: OTHER_CATEGORY, amount: 543210.98, share: 15 }],
    uncategorised: 432109.87,
    biggestChange: { kind: "known", name: OTHER_CATEGORY, rise: 42 },
  },
  merchant: { mostVisited: { name: MERCHANT, days: 148 }, mostSpent: { kind: "known", name: MERCHANT, amount: 321098.76 }, unconverted: 0 },
  subscriptions: { count: 9, costPerYear: known(210987.65), unpriced: 0, newest: { name: SUBSCRIPTION, since: "2026-03-03" } },
  travel: {
    home: COUNTRY, countries: { count: 5, atLeast: true }, currencies: { codes: ["EUR", "XTS"], atLeast: true },
    days: [{ country: COUNTRY, days: 180 }, { country: "YY", days: 2 }], noCountry: [SOURCE], noOriginalAmount: [SOURCE],
  },
  intro: { transactions: 1284, sources: 3, partialMonthLeftOut: { month: "2026-12", coveredBy: [SOURCE] } },
  personality: BEAVER,
});

const NEVER = [MERCHANT, SUBSCRIPTION, OTHER_CATEGORY, SOURCE, COUNTRY, "YY", "XTS",
  "987654", "876543", "765432", "654321", "543210", "432109", "321098", "210987"];
const ALL = SHARE_ALLOW_LIST.map((s) => s.fact);

test("the sheet's five items, in the proposal's order: the three rates ticked, the country count and the top Category not", () => {
  assert.deepEqual(SHARE_ALLOW_LIST.map((s) => [s.fact, s.ticked]).sort(), [
    ["categories.top.0.name", false],
    ["money.lastYearSavingsRate.value", true],
    ["money.savingsRate.value", true],
    ["portfolio.twr", true],
    ["travel.countries.count", false],
  ]);
});

test("everything ticked: the image carries the allow-listed values and the animal, and no amount, merchant, account, country or other Category", () => {
  const inputs = shareInputs(poisoned(), ALL);
  assert.deepEqual(inputs, {
    year: 2026,
    facts: {
      "money.savingsRate.value": 18,
      "money.lastYearSavingsRate.value": 15,
      "portfolio.twr": 6.4,
      "travel.countries.count": 5,
      "travel.countries.atLeast": true,
      "categories.top.0.name": CATEGORY,
      "personality.result.kind": "animal",
      "personality.result.animal": "beaver",
      "personality.result.traits": ["keeper", "steady", "grower"],
    },
  });
  const json = JSON.stringify(inputs);
  for (const s of NEVER) assert.ok(!json.includes(s), `${s} reached the image`);
});

test("the defaults: the top Category's name and the country count stay off until the reader ticks them", () => {
  const ticked = SHARE_ALLOW_LIST.filter((s) => s.ticked).map((s) => s.fact);
  const json = JSON.stringify(shareInputs(poisoned(), ticked));
  for (const s of [...NEVER, CATEGORY]) assert.ok(!json.includes(s), `${s} reached the image`);
  assert.ok(!("travel.countries.count" in shareInputs(poisoned(), ticked).facts));
});

test("a path the request names that is not on the list is ignored, however it is spelled", () => {
  const inputs = shareInputs(poisoned(), ["money.moneyIn", "merchant.mostVisited.name", "categories.top.1.name",
    "travel.days", "categories", "", "constructor", "__proto__"]);
  assert.deepEqual(Object.keys(inputs.facts).sort(), [...SHARE_FRAME].sort());
});

test("a path that leads to a whole section rather than one value is never copied", () => {
  /* A list entry pointing at an object would hand the image a subtree; the copy takes leaves only. */
  const s = poisoned();
  (s.facts as unknown as { money: { savingsRate: unknown } }).money.savingsRate = { value: { name: MERCHANT } };
  const json = JSON.stringify(shareInputs(s, ALL));
  assert.ok(!json.includes(MERCHANT));
  assert.ok(!("money.savingsRate.value" in shareInputs(s, ALL).facts));
});

test("a withheld figure is left off the image rather than drawn as a dash or a zero", () => {
  const s = wrapped({
    money: { savingsRate: withheld("no income"), lastYearSavingsRate: withheld("not like for like") },
    personality: BEAVER,
  });
  /* Whole, not merged: the fixture merges one level, and a withheld portfolio has no `twr` left over. */
  s.facts.portfolio = { kind: "withheld", reason: "nothing held" };
  const facts = shareInputs(s, ALL).facts;
  for (const p of ["money.savingsRate.value", "money.lastYearSavingsRate.value", "portfolio.twr"]) assert.ok(!(p in facts), p);
  assert.equal(facts["travel.countries.count"], 5);
});

test("a year wrapped before the personality existed has no animal to put on the image", () => {
  const facts = shareInputs(wrapped(), ALL).facts;
  assert.ok(!Object.keys(facts).some((k) => k.startsWith("personality.")));
});

test("Category names are the reader's: on READER_NAMED, and the top one is the only reader-named path on the list, unticked", () => {
  assert.ok(READER_NAMED.includes("categories.top.*.name"));
  assert.ok(READER_NAMED.includes("categories.biggestChange.name"));
  const named = [...ALL, ...SHARE_FRAME].filter(readerNamed);
  assert.deepEqual(named, ["categories.top.0.name"]);
  assert.equal(SHARE_ALLOW_LIST.find((s) => s.fact === "categories.top.0.name")?.ticked, false);
});

test("the country count carries its 'at least' with it, so a floor is never shared as an exact count", () => {
  const ticked = shareInputs(poisoned(), ["travel.countries.count"]).facts;
  assert.equal(ticked["travel.countries.count"], 5);
  assert.equal(ticked["travel.countries.atLeast"], true);
  const exact = wrapped({ travel: { countries: { count: 2, atLeast: false } } });
  assert.equal(shareInputs(exact, ["travel.countries.count"]).facts["travel.countries.atLeast"], false);
  /* It rides with the count and is never an item of its own. */
  assert.ok(!("travel.countries.atLeast" in shareInputs(poisoned(), ["travel.countries.atLeast"]).facts));
  assert.ok(!("travel.countries.atLeast" in shareInputs(poisoned(), []).facts));
});
