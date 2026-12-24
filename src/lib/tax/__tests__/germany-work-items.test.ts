import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ANLAGE_N_LINES, GERMAN_WORK_ITEM_KINDS, standardVatRateOn,
} from "../germany/work-items";
import type { FormInput, TaxFacts, WorkExpenseFact } from "../types";

/* ---------------------------------------------------------------------------
   ANLAGE N'S WORK-ITEM LINES, AS PURE FUNCTIONS (#60, ADR-0037): facts in, Form
   inputs out. The low-value test on the NET price and the deduction on what was
   PAID (R 9.12 LStR), the limit by the year of purchase, the one-year life of
   computer items (BMF 22.02.2022), the monthly pro rata of everything else, each
   later year's slice, the reader's useful life and work share, and every way a
   figure is withheld. Invented figures only.
--------------------------------------------------------------------------- */

const item = (over: Partial<WorkExpenseFact> = {}): WorkExpenseFact => ({
  transactionId: 1, name: "Item", date: "2025-03-10", amount: 450, workShare: 1,
  itemKind: "furniture", usefulLifeYears: null, fxGap: null, ...over,
});

const factsOf = (items: WorkExpenseFact[], year = 2025): TaxFacts => ({
  year, from: `${year}-01-01`, to: `${year}-12-31`, currency: "EUR", residence: "DE", subject: null,
  subjects: async (kind) => kind === "work-expense"
    ? items.map((i) => ({ kind: "work-expense" as const, id: String(i.transactionId), name: i.name })) : [],
  properties: () => Promise.reject(new Error("a work-item line read properties")),
  investments: () => Promise.reject(new Error("a work-item line read investments")),
  workExpenses: async () => items.filter((i) => i.date <= `${year}-12-31`),
});

const derive = (key: string, items: WorkExpenseFact[], year = 2025): Promise<FormInput> => {
  const line = ANLAGE_N_LINES.find((l) => l.key === key);
  assert.ok(line, key);
  return Promise.resolve(line.rule.derive(factsOf(items, year)));
};
const full = (items: WorkExpenseFact[], year = 2025) => derive("n-work-items-full", items, year);
const spread = (items: WorkExpenseFact[], year = 2025) => derive("n-work-items-depreciation", items, year);

const known = (i: FormInput) => {
  assert.equal(i.kind, "known", JSON.stringify(i));
  return i as Extract<FormInput, { kind: "known" }>;
};
const withheld = (i: FormInput) => {
  assert.equal(i.kind, "withheld", JSON.stringify(i));
  return i as Extract<FormInput, { kind: "withheld" }>;
};
const causeText = (i: FormInput) => withheld(i).causes.map((c) => c.text).join(" ");

/* ------------------------------ the VAT rate ------------------------------ */

test("the standard VAT rate follows the purchase date, including the six months of 2020 at 16%", () => {
  assert.equal(standardVatRateOn("2020-06-30")?.pct, 19);
  assert.equal(standardVatRateOn("2020-07-01")?.pct, 16);
  assert.equal(standardVatRateOn("2020-12-31")?.pct, 16);
  assert.equal(standardVatRateOn("2021-01-01")?.pct, 19);
  assert.equal(standardVatRateOn("2025-03-10")?.pct, 19);
  assert.equal(standardVatRateOn("2016-12-31"), null, "no rate is declared before the first year with a limit");
});

/* ----------------------- under the limit: the year bought ----------------------- */

test("an item at or under the limit is taken in full, at the work share, in the year it was bought only", async () => {
  const bought = item({ amount: 450, workShare: 0.8 });
  const y2025 = known(await full([bought], 2025));
  assert.equal(y2025.value, 360);
  assert.match(y2025.workings.join(" "), /450[,.]00/);
  assert.match(y2025.workings.join(" "), /80%/);
  assert.equal((await full([bought], 2026)).kind, "absent", "a low-value item has no later slice");
  assert.equal((await full([bought], 2024)).kind, "absent", "and none before it was bought");
  assert.equal((await spread([bought], 2025)).kind, "absent", "it is not on the depreciation line");
});

test("exactly the limit is under it, and a price just over is judged on its net amount", async () => {
  assert.equal(known(await full([item({ amount: 800 })])).value, 800);
  const over = known(await full([item({ amount: 800.01 })]));
  assert.equal(over.value, 800.01, "the deduction is what was paid, not the net");
  assert.match(over.workings.join(" "), /19%/, "the rate used is named");
  assert.match(over.workings.join(" "), /672[,.]28/, "the net amount is shown");
  assert.match(over.workings.join(" "), /receipt/i, "and the assumption that the price carried VAT is said");
});

test("the net test depends on the rate in force on the purchase date", async () => {
  /* 940 gross is 790.08 net at 19% (under 800) but 810.34 net at 16% (over). */
  const may = known(await full([item({ amount: 940, date: "2020-05-15" })], 2020));
  assert.equal(may.value, 940);
  assert.equal((await spread([item({ amount: 940, date: "2020-05-15" })], 2020)).kind, "absent");
  const sep = item({ amount: 940, date: "2020-09-01" });
  assert.equal((await full([sep], 2020)).kind, "absent");
  assert.equal((await spread([sep], 2020)).kind, "withheld", "over the limit, and furniture has no verified life");
});

test("a book in the VAT band is withheld, because books are taxed at the reduced rate", async () => {
  const book = item({ amount: 900, itemKind: "literature", name: "Reference set" });
  assert.match(causeText(await full([book])), /reduced/i);
  assert.match(causeText(await spread([book])), /reduced/i);
});

test("the limit is the one of the year of purchase: 410 for 2017, 800 from 2018", async () => {
  assert.equal(known(await full([item({ amount: 400, date: "2017-05-05" })], 2017)).value, 400);
  /* 480 is over 410 gross but 403.36 net at 19%. */
  assert.equal(known(await full([item({ amount: 480, date: "2017-05-05" })], 2017)).value, 480);
  /* 700 is over 410 and over its band (487.90), and 800 would have covered it in 2018. */
  assert.equal((await full([item({ amount: 700, date: "2017-12-31" })], 2017)).kind, "absent");
  assert.equal(known(await full([item({ amount: 700, date: "2018-01-01" })], 2018)).value, 700);
});

test("a purchase from before the first declared limit is withheld, not compared against today's", async () => {
  const r = await full([item({ amount: 100, date: "2016-12-31" })], 2016);
  assert.match(causeText(r), /no low-value limit is declared for purchases in 2016/i);
});

/* ---------------------- over the limit: computer items ---------------------- */

test("a computer item over the limit is taken in full in the purchase year at the one-year life", async () => {
  const laptop = item({ amount: 1500, itemKind: "computer-hardware", date: "2024-11-20", name: "Notebook" });
  const y2024 = known(await spread([laptop], 2024));
  assert.equal(y2024.value, 1500, "no one-twelfth reduction for the months before November");
  assert.match(y2024.workings.join(" "), /one-year/i);
  assert.match(y2024.authorities?.join(" ") ?? "", /22\.02\.2022/);
  assert.equal((await spread([laptop], 2025)).kind, "absent", "the life is over");
  assert.equal((await full([laptop], 2024)).kind, "absent", "and it is not on the in-year line");
  const part = known(await spread([{ ...laptop, workShare: 0.8 }], 2024));
  assert.equal(part.value, 1200);
});

test("peripherals and software take the one-year life too, a desk does not", async () => {
  for (const itemKind of ["peripheral", "software"]) {
    assert.equal(known(await spread([item({ amount: 1000, itemKind })])).value, 1000, itemKind);
  }
  assert.equal((await spread([item({ amount: 1000, itemKind: "furniture" })])).kind, "withheld");
});

test("a peripheral or software is not tested against the limit: it takes the one-year life at every price, and is withheld before 2021", async () => {
  for (const itemKind of ["peripheral", "software"]) {
    const cheap = item({ amount: 30, itemKind, name: "Mouse" });
    assert.equal(known(await spread([cheap])).value, 30, itemKind);
    assert.equal((await full([cheap])).kind, "absent", `${itemKind} is not on the low-value line`);
    const early = item({ amount: 30, itemKind, date: "2019-05-05", name: "Old mouse" });
    assert.match(causeText(await spread([early], 2019)), /from 2021/, itemKind);
  }
});

test("a computer item bought before 2021 has no verified life, so it is withheld", async () => {
  const old = item({ amount: 1500, itemKind: "computer-hardware", date: "2020-11-20", name: "Old notebook" });
  const r = await spread([old], 2020);
  assert.match(causeText(r), /from 2021/);
  assert.match(causeText(r), /Old notebook/);
});

test("the reader's useful life moves a computer item onto the monthly pro rata", async () => {
  const laptop = item({ amount: 1500, itemKind: "computer-hardware", date: "2022-02-10", usefulLifeYears: 3 });
  /* 11 months of 36 in 2022, then 12 a year, and the remainder in 2025. */
  const slices = await Promise.all([2021, 2022, 2023, 2024, 2025, 2026].map((y) => spread([laptop], y)));
  assert.equal(slices[0]!.kind, "absent");
  assert.equal(known(slices[1]!).value, 458.33);
  assert.equal(known(slices[2]!).value, 500);
  assert.equal(known(slices[3]!).value, 500);
  assert.equal(known(slices[4]!).value, 41.67);
  assert.equal(slices[5]!.kind, "absent");
});

/* ------------------ over the limit: the useful life and the pro rata ------------------ */

test("each later year shows its slice until the useful life ends, and the slices add to the cost", async () => {
  const desk = item({ amount: 1200, date: "2024-07-15", usefulLifeYears: 5, name: "Desk" });
  const years = [2023, 2024, 2025, 2026, 2027, 2028, 2029, 2030];
  const got = await Promise.all(years.map((y) => spread([desk], y)));
  assert.equal(got[0]!.kind, "absent");
  /* July counts whole: six months of sixty. */
  assert.deepEqual(got.slice(1, 7).map((g) => known(g).value), [120, 240, 240, 240, 240, 120]);
  assert.equal(got[7]!.kind, "absent");
  assert.match(known(got[2]!).workings.join(" "), /2024/, "a later slice says when it was bought");
});

test("the work share applies to every slice", async () => {
  const desk = item({ amount: 1200, date: "2024-07-15", usefulLifeYears: 5, workShare: 0.5 });
  assert.equal(known(await spread([desk], 2024)).value, 60);
  assert.equal(known(await spread([desk], 2025)).value, 120);
});

test("a purchase in January counts all twelve months, one in December counts one", async () => {
  assert.equal(known(await spread([item({ amount: 1200, date: "2025-01-31", usefulLifeYears: 4 })], 2025)).value, 300);
  assert.equal(known(await spread([item({ amount: 1200, date: "2025-12-01", usefulLifeYears: 4 })], 2025)).value, 25);
});

test("an item over the limit with no verified life is withheld, naming the item and where to give a life", async () => {
  const desk = item({ amount: 1200, name: "Desk" });
  const r = withheld(await spread([desk]));
  assert.match(causeText(r), /Desk/);
  assert.match(causeText(r), /no useful life/i);
  const fix = r.causes[0]!.fix;
  assert.equal(fix?.kind, "link");
  assert.match(fix?.kind === "link" ? fix.href : "", /\/tax\/2025\/employment/);
});

test("a kind the pack does not list is withheld over the limit, and counted under it", async () => {
  const odd = item({ amount: 1200, itemKind: "spaceship" });
  assert.match(causeText(await spread([odd])), /spaceship/);
  assert.equal(known(await full([item({ amount: 100, itemKind: "spaceship" })])).value, 100);
  assert.equal((await spread([item({ amount: 1200, itemKind: null })])).kind, "withheld");
});

/* ------------------------------- sums and withholding ------------------------------- */

test("several items add up, each named in the sources", async () => {
  const k = known(await full([
    item({ transactionId: 1, name: "Mouse", amount: 50 }),
    item({ transactionId: 2, name: "Gloves", amount: 40, workShare: 0.5 }),
  ]));
  assert.equal(k.value, 70);
  assert.deepEqual(k.sources.map((s) => [s.label, s.amount]), [["Mouse", 50], ["Gloves", 20]]);
});

test("one withheld item withholds the line it would be summed on, rather than part of a total", async () => {
  const r = await spread([
    item({ transactionId: 1, name: "Notebook", amount: 1500, itemKind: "computer-hardware" }),
    item({ transactionId: 2, name: "Desk", amount: 1200 }),
  ]);
  assert.match(causeText(r), /Desk/);
  assert.doesNotMatch(causeText(r), /Notebook/);
});

test("an item whose amount could not be converted withholds both lines, naming the gap", async () => {
  const gap = item({ amount: 0, fxGap: "no exchange rate is stored for USD on 2025-03-10, so its amount cannot be stated in EUR" });
  assert.match(causeText(await full([gap])), /no exchange rate is stored for USD/);
  assert.match(causeText(await spread([gap])), /no exchange rate is stored for USD/);
});

test("a withheld item still has its receipt listed, and so does a known one with a slice", async () => {
  const subjects = (i: FormInput) => (i.kind === "absent" ? [] : (i.documentSubjects ?? []).map((s) => s.id));
  const items = [
    item({ transactionId: 7, amount: 50 }),
    item({ transactionId: 8, amount: 1200, name: "Desk" }),
    item({ transactionId: 9, amount: 1200, date: "2018-01-10", usefulLifeYears: 2, name: "Old desk" }),
  ];
  assert.deepEqual(subjects(await full(items, 2025)), ["7"]);
  assert.deepEqual(subjects(await spread(items, 2025)), ["8"], "the withheld one; the 2018 desk's life ended in 2019");
  assert.deepEqual(subjects(await spread(items, 2018)), ["9"]);
});

test("an item that is not a purchase of the year or an earlier one does not count", async () => {
  const later = item({ date: "2026-02-01" });
  assert.equal((await full([later], 2025)).kind, "absent");
});

/* ------------------------------ the wage lines ------------------------------ */

test("the wage lines are never derived: they wait for the Lohnsteuerbescheinigung, and only when Anlage N is in play", async () => {
  const none = await derive("n-wages-gross", []);
  assert.equal(none.kind, "absent", "no work item, nothing to say about Anlage N");
  const r = withheld(await derive("n-wages-gross", [item()]));
  assert.match(causeText(r), /Lohnsteuerbescheinigung/);
  assert.equal(ANLAGE_N_LINES.find((l) => l.key === "n-wages-gross")?.figureFrom, "lohnsteuerbescheinigung");
  assert.equal(withheld(await derive("n-wage-tax", [item()])).kind, "withheld");
});

/* ------------------------------- the closed list ------------------------------- */

test("the item kinds are a closed list, and only the computer kinds carry a verified life", () => {
  const lives = Object.fromEntries(GERMAN_WORK_ITEM_KINDS.map((k) => [k.key, k.usefulLifeYears]));
  assert.equal(lives["computer-hardware"], 1);
  assert.equal(lives["peripheral"], 1);
  assert.equal(lives["software"], 1);
  for (const k of ["furniture", "work-clothing", "literature", "tools", "other"]) {
    assert.equal(lives[k], null, `${k} has no verified life`);
  }
  assert.equal(new Set(GERMAN_WORK_ITEM_KINDS.map((k) => k.key)).size, GERMAN_WORK_ITEM_KINDS.length);
});

/* ------------------- a withheld purchase does not haunt later years ------------------- */

const ANLAGE_N_WAGE_KEYS = ["n-wages-gross", "n-wage-tax"];
const nothingIn = async (items: WorkExpenseFact[], year: number) => {
  assert.equal((await full(items, year)).kind, "absent", `the full line in ${year}`);
  assert.equal((await spread(items, year)).kind, "absent", `the depreciation line in ${year}`);
  for (const key of ANLAGE_N_WAGE_KEYS) {
    assert.equal((await derive(key, items, year)).kind, "absent", `${key} in ${year}: Anlage N is not in play`);
  }
};

test("a purchase withheld in its own year says nothing in the years after it, whatever withheld it", async () => {
  /* A 50 USD mouse with no stored rate: the amount is unknown, and so is whether it ever had a slice. */
  const mouse = item({ name: "Mouse", date: "2022-05-05", amount: 0, itemKind: "peripheral", fxGap: "no exchange rate is stored for USD on 2022-05-05" });
  assert.equal(withheld(await full([mouse], 2022)).kind, "withheld", "its own year still withholds");
  for (const y of [2023, 2024, 2025, 2026]) await nothingIn([mouse], y);

  const book = item({ name: "Reference set", date: "2022-05-05", amount: 900, itemKind: "literature" });
  assert.match(causeText(await spread([book], 2022)), /reduced/i);
  for (const y of [2023, 2026]) await nothingIn([book], y);

  const oldBook = item({ name: "Old notebook", date: "2020-11-20", amount: 1500, itemKind: "computer-hardware" });
  assert.match(causeText(await spread([oldBook], 2020)), /from 2021/);
  for (const y of [2021, 2026]) await nothingIn([oldBook], y);

  const early = item({ name: "Early", date: "2016-12-31", amount: 100 });
  assert.match(causeText(await full([early], 2016)), /no low-value limit/i);
  for (const y of [2017, 2026]) await nothingIn([early], y);
});

test("a purchase withheld for want of a useful life keeps asking for it in every later year, because that is where its slices would be", async () => {
  const desk = item({ name: "Desk", date: "2022-05-05", amount: 1200 });
  for (const y of [2022, 2023, 2026]) assert.match(causeText(await spread([desk], y)), /Desk/);
  const odd = item({ name: "Odd", date: "2022-05-05", amount: 1200, itemKind: "spaceship" });
  assert.match(causeText(await spread([odd], 2023)), /Odd/);
});

test("an amount that could not be converted still withholds the years a declared useful life spreads into, and no others", async () => {
  const gap = item({ name: "Chair", date: "2022-05-05", amount: 0, usefulLifeYears: 3, fxGap: "no exchange rate is stored for USD on 2022-05-05" });
  /* Bought in May: 8 months in 2022, then 2023, 2024 and 4 months of 2025. */
  for (const y of [2022, 2023, 2024, 2025]) assert.match(causeText(await spread([gap], y)), /no exchange rate/);
  await nothingIn([gap], 2026);
});
