import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ANLAGE_V_LINES, decliningBalanceAmount, decliningBalanceOffered, depreciationMonths, lossSetOff,
  specialDepreciationPossible, straightLineRate,
} from "../germany-property";
import { geographyOf, meetsCondition } from "../geography";
import type { FormInput, PropertyTaxFact, TaxFacts } from "../types";

/* ---------------------------------------------------------------------------
   ANLAGE V'S STATUTE ARITHMETIC, AS PURE FUNCTIONS (#48): facts in, Form inputs
   out. Depreciation by month and by completion band, the windows of the
   declining-balance and special depreciation and their geographic conditions,
   and what each line does with a property it should not touch. Invented
   figures only.
--------------------------------------------------------------------------- */

const prop = (over: Partial<PropertyTaxFact> = {}): PropertyTaxFact => ({
  id: 1, name: "Flat", countryCode: "DE", use: "investment", ownershipShare: 1,
  contractDate: "2024-01-10", completionDate: "2020-06-01", handoverDate: "2025-03-15", soldDate: null,
  landSharePct: 25, landShareSource: "contract", purchasePrice: 400_000, acquisitionCosts: 0,
  paidCosts: [], interest: { claimed: [], schedule: null, found: [] }, fxGap: null, ...over,
});

const factsOf = (props: PropertyTaxFact[], year = 2025): TaxFacts => ({
  year, from: `${year}-01-01`, to: `${year}-12-31`, currency: "EUR", residence: "DE",
  /* Anlage V is one form per property: the rules read the first one given. */
  subject: props[0] ? { kind: "property", id: String(props[0].id), name: props[0].name } : null,
  subjects: async () => props.map((p) => ({ kind: "property" as const, id: String(p.id), name: p.name })),
  properties: async () => props,
  workExpenses: () => Promise.reject(new Error("a property line read work expenses")),
  /* --- #47 --- no property line reads investments; one that did would fail here */
  investments: () => Promise.reject(new Error("a property line read investments")),
  /* --- end #47 --- */
});

const derive = (key: string, props: PropertyTaxFact[], year = 2025): Promise<FormInput> => {
  const line = ANLAGE_V_LINES.find((l) => l.key === key);
  assert.ok(line, key);
  return Promise.resolve(line.rule.derive(factsOf(props, year)));
};

const known = (i: FormInput) => {
  assert.equal(i.kind, "known", JSON.stringify(i));
  return i as Extract<FormInput, { kind: "known" }>;
};

test("the straight-line rate follows the completion date, at each band's edge", () => {
  assert.equal(straightLineRate("2023-01-01").pct, 3);
  assert.equal(straightLineRate("2022-12-31").pct, 2);
  assert.equal(straightLineRate("1925-01-01").pct, 2);
  assert.equal(straightLineRate("1924-12-31").pct, 2.5);
});

test("the first year counts the month of acquisition whole, and a year before counts none", () => {
  assert.equal(depreciationMonths(2025, "2025-01-31"), 12);
  assert.equal(depreciationMonths(2025, "2025-03-15"), 10);
  assert.equal(depreciationMonths(2025, "2025-12-01"), 1);
  assert.equal(depreciationMonths(2026, "2025-12-01"), 12);
  assert.equal(depreciationMonths(2024, "2025-01-01"), 0);
});

test("depreciation is the building share x the band's rate x months / 12, in the first year", async () => {
  // 400,000 less 25% land is 300,000; completed 2020 is the 2% band; March is 10 months.
  const v = known(await derive("v-afa-linear", [prop()]));
  assert.equal(v.value, 5000);
  assert.match(v.workings.join(" "), /10 of 12 months/);
  assert.match(v.workings.join(" "), /land is 25% of it \(source: the purchase contract\)/);
});

test("each completion band gives its own rate to the same building", async () => {
  const at = async (completionDate: string) =>
    known(await derive("v-afa-linear", [prop({ completionDate, handoverDate: "2025-01-01" })])).value;
  assert.equal(await at("2023-06-01"), 9000);
  assert.equal(await at("2000-06-01"), 6000);
  assert.equal(await at("1900-06-01"), 7500);
});

test("acquisition costs join the cost base before the land share is taken off", async () => {
  const v = known(await derive("v-afa-linear", [prop({ acquisitionCosts: 40_000, handoverDate: "2025-01-01" })]));
  assert.equal(v.value, 6600);
});

test("a missing land share withholds depreciation and says to enter it", async () => {
  const v = await derive("v-afa-linear", [prop({ landSharePct: null })]);
  assert.equal(v.kind, "withheld");
  assert.ok(v.kind === "withheld" && /land share/.test(v.causes.map((c) => c.text).join(" ")) && /land share on the property/.test(v.causes[0]?.fix?.label ?? ""));
});

test("declining balance: 5% of the book value, the first year by months", () => {
  assert.equal(decliningBalanceAmount(100_000, "2024-07-10", 2024), 2500);
  assert.equal(decliningBalanceAmount(100_000, "2024-07-10", 2025), 4875);
});

test("declining balance is offered only inside its contract window, at its edges", () => {
  const base = { countryCode: "DE", completionDate: "2025-01-01", acquiredOn: "2025-02-01" };
  assert.equal(decliningBalanceOffered({ ...base, contractDate: "2023-09-30" }).offered, false);
  assert.equal(decliningBalanceOffered({ ...base, contractDate: "2023-10-01" }).offered, true);
  assert.equal(decliningBalanceOffered({ ...base, contractDate: "2029-09-30" }).offered, true);
  assert.equal(decliningBalanceOffered({ ...base, contractDate: "2029-10-01" }).offered, false);
});

test("declining balance needs the EU or EEA, a building completed after 2022, and acquisition by the completion year", () => {
  const ok = { countryCode: "DE", completionDate: "2025-01-01", contractDate: "2024-05-01", acquiredOn: "2025-02-01" };
  assert.equal(decliningBalanceOffered(ok).offered, true);
  assert.equal(decliningBalanceOffered({ ...ok, countryCode: "NO" }).offered, true, "the EEA counts");
  assert.equal(decliningBalanceOffered({ ...ok, countryCode: "BR" }).offered, false);
  assert.equal(decliningBalanceOffered({ ...ok, completionDate: "2022-12-31" }).offered, false);
  assert.equal(decliningBalanceOffered({ ...ok, acquiredOn: "2026-01-02" }).offered, false);
});

test("special depreciation needs an EU member state, which the EEA is not", () => {
  const ok = { countryCode: "DE", completionDate: "2024-06-01", acquiredOn: "2024-07-01" };
  assert.equal(specialDepreciationPossible(ok, 2025).offered, true);
  assert.equal(specialDepreciationPossible({ ...ok, countryCode: "NO" }, 2025).offered, false);
  assert.equal(specialDepreciationPossible({ ...ok, countryCode: "BR" }, 2025).offered, false);
});

test("special depreciation runs for the acquisition year and the three after it", () => {
  const ok = { countryCode: "DE", completionDate: "2024-06-01", acquiredOn: "2024-07-01" };
  assert.equal(specialDepreciationPossible(ok, 2027).offered, true);
  assert.equal(specialDepreciationPossible(ok, 2028).offered, false);
  assert.equal(specialDepreciationPossible({ ...ok, completionDate: "2018-06-01" }, 2025).offered, false);
});

test("special depreciation is never a figure: it is withheld with what would fill it", async () => {
  const v = await derive("v-afa-special", [prop({ completionDate: "2024-06-01", handoverDate: "2024-07-01" })]);
  assert.equal(v.kind, "withheld");
  assert.ok(v.kind === "withheld" && /Effizienzhaus 40/.test(v.causes.map((c) => c.text).join(" ")) && /building permit/.test(v.causes.map((c) => c.text).join(" ")));
});

test("a third state has no declining balance and no special depreciation line at all", async () => {
  const br = prop({ countryCode: "BR", completionDate: "2025-01-01", contractDate: "2024-05-01", handoverDate: "2025-02-01" });
  assert.equal((await derive("v-afa-declining", [br])).kind, "absent");
  assert.equal((await derive("v-afa-special", [br])).kind, "absent");
  assert.equal((await derive("v-afa-linear", [br])).kind, "known", "straight line is not geographic");
});

test("the geography rules: three-way, and an unknown country is a third state", () => {
  assert.equal(geographyOf("de"), "EU");
  assert.equal(geographyOf("IS"), "EEA");
  assert.equal(geographyOf("BR"), "THIRD");
  assert.equal(geographyOf(null), "THIRD");
  assert.equal(meetsCondition("EU_EEA", "NO"), true);
  assert.equal(meetsCondition("NON_EU_EEA", "NO"), false);
  assert.equal(meetsCondition(undefined, null), true);
});

test("a home has no letting lines, and a mixed property withholds them", async () => {
  const claimed = [{ amount: 100, paidOn: "2025-02-01", linked: false }];
  assert.equal((await derive("v-interest", [prop({ use: "home", interest: { claimed, schedule: null, found: [] } })])).kind, "absent");
  const mixed = await derive("v-interest", [prop({ use: "mixed", interest: { claimed, schedule: null, found: [] } })]);
  assert.equal(mixed.kind, "withheld");
});

test("a property sold before the year, or bought after it, is not on the year's form", async () => {
  const claimed = [{ amount: 100, paidOn: "2025-02-01", linked: false }];
  const interest = { claimed, schedule: null, found: [] };
  assert.equal((await derive("v-interest", [prop({ soldDate: "2024-12-31", interest })])).kind, "absent");
  assert.equal((await derive("v-interest", [prop({ contractDate: "2026-01-02", handoverDate: null, interest })])).kind, "absent");
});

test("a missing exchange rate withholds the property's figures and names the gap", async () => {
  const claimed = [{ amount: 100, paidOn: "2025-02-01", linked: false }];
  const v = await derive("v-interest", [prop({ interest: { claimed, schedule: null, found: [] }, fxGap: "no exchange rate is stored for BRL on 2025-02-01" })]);
  assert.equal(v.kind, "withheld");
  assert.ok(v.kind === "withheld" && /BRL/.test(v.causes.map((c) => c.text).join(" ")));
});

test("depreciation stops short in the year of a sale rather than guess the month rule", async () => {
  const v = await derive("v-afa-linear", [prop({ handoverDate: "2024-01-01", soldDate: "2025-06-30" })]);
  assert.equal(v.kind, "withheld");
});

/* ------------------- the non-EU/EEA loss restriction (§2a) ------------------- */

test("A THIRD-STATE LETTING'S LOSS IS SET ONLY AGAINST LETTINGS IN THE SAME STATE; ANY OTHER'S AGAINST EVERY LETTING", () => {
  const de = prop({ id: 1, name: "Berlin Flat", countryCode: "DE" });
  const at = prop({ id: 2, name: "Vienna Flat", countryCode: "AT" });
  const br1 = prop({ id: 3, name: "Rio Flat", countryCode: "BR" });
  const br2 = prop({ id: 4, name: "Recife Flat", countryCode: "BR" });
  const us = prop({ id: 5, name: "Austin Flat", countryCode: "US" });
  const all = [de, at, br1, br2, us];

  const rio = lossSetOff(br1, all);
  assert.equal(rio.restricted, true);
  assert.deepEqual(rio.against, ["Recife Flat"], "only the other letting in Brazil, never Germany, Austria or the US");
  assert.match(rio.authority, /§2a Abs\. 1 Satz 1 Nr\. 6 Buchst\. a EStG/);

  const austin = lossSetOff(us, all);
  assert.equal(austin.restricted, true);
  assert.deepEqual(austin.against, [], "nothing else is in the US: the loss waits for later US income");

  const berlin = lossSetOff(de, all);
  assert.equal(berlin.restricted, false, "§2a restricts only a loss from a third state");
  assert.deepEqual(berlin.against, ["Vienna Flat", "Rio Flat", "Recife Flat", "Austin Flat"]);

  const unknown = lossSetOff(prop({ id: 6, name: "Somewhere", countryCode: null }), [...all, prop({ id: 7, name: "Elsewhere", countryCode: null })]);
  assert.equal(unknown.restricted, true, "a property with no country recorded gets no relief on a guess");
  assert.deepEqual(unknown.against, [], "two unknown countries are not the same state");
});

test("the restriction is in a third-state Anlage V's workings, naming what its loss may meet, and absent from an EU one", async () => {
  const br1 = prop({ id: 3, name: "Rio Flat", countryCode: "BR" });
  const br2 = prop({ id: 4, name: "Recife Flat", countryCode: "BR" });
  const de = prop({ id: 1, name: "Berlin Flat", countryCode: "DE" });
  const rioInput = known(await derive("v-afa-linear", [br1, br2, de]));
  const rio = rioInput.workings.join(" ");
  assert.ok(rioInput.authorities?.includes("§2a Abs. 1 Satz 1 Nr. 6 Buchst. a EStG"), "the statute is under Authority");
  assert.match(rio, /only against rental income from Brazil: Recife Flat/);
  assert.doesNotMatch(rio, /Berlin Flat/);
  const alone = known(await derive("v-afa-linear", [br1, de])).workings.join(" ");
  assert.match(alone, /no other letting in Brazil/);
  assert.match(alone, /later years/);
  const berlin = known(await derive("v-afa-linear", [de, br1])).workings.join(" ");
  assert.doesNotMatch(berlin, /§2a/);
});
