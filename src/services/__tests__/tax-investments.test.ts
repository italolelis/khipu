import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { ingest } from "@/lib/sources/importer";
import type { RawAccount, RawHolding, RawTransaction } from "@/lib/sources/types";
import type { PackLine } from "@/lib/tax/pack";
import { sessionContext } from "@/services/operation";
import { updateAccount } from "@/services/accounts";
import { getTaxPack, setTaxResidence } from "@/services/tax";
import {
  confirmTaxClassifications, getTaxClassifications, setTaxClassification,
} from "@/services/tax-classification";

/* ---------------------------------------------------------------------------
   ANLAGE KAP AND KAP-INV THROUGH THE TAX SERVICE (#47, ADR-0036). Rows go in
   through the importer, as a Source would put them; what is asserted is what the
   reader sees on the pack: a line's figure, its withheld reason and the
   editors it asks for. Expected figures are worked by hand in each test from the
   statute's arithmetic. Invented securities, prices and amounts throughout.
--------------------------------------------------------------------------- */

const YEAR = 2025;

async function reader() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `ti-${scope.userId}@example.invalid` });
  await saveProfile(scope, { residence: "DE" });
  const ctx = sessionContext(scope);
  await setTaxResidence(ctx, { year: YEAR, country: "DE", changedResidence: false });
  return ctx;
}
type Ctx = Awaited<ReturnType<typeof reader>>;

/** A fresh, well-formed ISIN, so no two tests share a Security in the shared store. */
const isin = (country: string) => `${country}${randomUUID().replace(/-/g, "").slice(0, 9).toUpperCase()}7`;

const account = (externalId: string, name: string, over: Partial<RawAccount> = {}): RawAccount =>
  ({ externalId, name, kind: "brokerage", currency: "EUR", ...over });

const trade = (id: string, acct: string, date: string, isinOf: string, quantity: number, amount: number, currency = "EUR"): RawTransaction => ({
  externalId: id, accountExternalId: acct, date, amount, currency, description: `${quantity > 0 ? "BUY" : "SELL"} ${isinOf}`,
  securityIsin: isinOf, quantity, pricePerShare: Math.abs(amount / quantity), movement: "trade",
});

const move = (id: string, acct: string, date: string, isinOf: string, quantity: number): RawTransaction => ({
  externalId: id, accountExternalId: acct, date, amount: 0, currency: "EUR", description: `TRANSFER ${isinOf}`,
  securityIsin: isinOf, quantity, movement: "transfer",
});

const dividend = (id: string, acct: string, date: string, isinOf: string, amount: number): RawTransaction => ({
  externalId: id, accountExternalId: acct, date, amount, currency: "EUR", description: `Dividend ${isinOf}`, paidOnIsin: isinOf,
});

const taxOn = (id: string, acct: string, date: string, of: string, amount: number): RawTransaction => ({
  externalId: id, accountExternalId: acct, date, amount, currency: "EUR", description: "Dividend tax", taxOf: of,
});

const holding = (acct: string, isinOf: string, assetClass: string): RawHolding =>
  ({ accountExternalId: acct, name: `Security ${isinOf.slice(-4)}`, isin: isinOf, value: 1, shares: 1, assetClass });

async function load(ctx: Ctx, source: string, accounts: RawAccount[], transactions: RawTransaction[], holdings: RawHolding[] = []) {
  await ingest(ctx.scope, source, { accounts, transactions, holdings, warnings: [] });
  /* The Security and this reader's label, as the price sync files them with the
     class the Source stated: what survives once a position is sold and its
     holding is gone. The LABEL is what the tax read takes, because the shared
     row's class is whichever reader filed it first (ADR-0041). */
  for (const h of holdings) {
    await ctx.scope.shared.securities.upsert({ id: h.isin!, isin: h.isin!, name: h.name, assetClass: h.assetClass ?? null });
    await ctx.scope.store.securityLabels.record({ securityId: h.isin!, name: h.name, assetClass: h.assetClass ?? null });
  }
}

async function lines(ctx: Ctx, year = YEAR): Promise<Map<string, PackLine>> {
  const p = await getTaxPack(ctx, { year });
  if (p.kind !== "PACK") throw new Error("no pack");
  return new Map(p.forms.flatMap((f) => f.lines).map((l) => [l.key, l]));
}

const figure = (l: PackLine | undefined) => (l && l.derived.kind === "known" ? l.derived.value : null);
/** Every cause's sentence, so a test can ask what a withheld line says without caring how it is grouped. */
const reason = (l: PackLine | undefined) => (l && l.derived.kind === "withheld" ? l.derived.causes.map((c) => c.text).join(" ") : "");

test("a reader with no investments has no KAP or KAP-INV lines", async () => {
  const ctx = await reader();
  const ls = await lines(ctx);
  assert.equal([...ls.values()].filter((l) => l.form === "KAP" || l.form === "KAP-INV").length, 0);
});

test("TWO BROKERS ARE TWO QUEUES: a sale consumes its own account's oldest lot, not the person's", async () => {
  /* The older lot (200) is at the other broker. First-in-first-out per depot sells
     the 100 lot here: 10 x 150 - 10 x 100 = 500. Across the person it would be a
     500 loss, which is the figure this refuses. */
  const ctx = await reader();
  const share = isin("US");
  await load(ctx, "degiro", [account("a", "Broker A"), account("b", "Broker B")], [
    trade("b1", "b", "2023-01-10", share, 10, -2000),
    trade("a1", "a", "2023-02-10", share, 10, -1000),
    trade("a2", "a", `${YEAR}-06-02`, share, -10, 1500),
  ], [holding("b", share, "stock")]);
  const ls = await lines(ctx);
  assert.equal(figure(ls.get("kap-foreign-income")), 500);
  assert.equal(figure(ls.get("kap-share-gains")), 500);
  assert.equal(ls.get("kap-share-losses"), undefined);
  assert.equal(ls.get("kap-foreign-income")!.line, 19);
});

test("A SALE IN ANOTHER CURRENCY IS CONVERTED AT ITS OWN DATES, so a currency move is part of the gain", async () => {
  /* 1,000 XTS at 1 XTS per euro is 1,000 euros; 1,000 XTS at 0.8 per euro is
     1,250 euros. The price never moved and the gain in euros is 250. */
  const ctx = await reader();
  const share = isin("US");
  await ctx.scope.shared.fx.record([
    { quote: "XTS", date: "2024-03-01", rate: 1 },
    { quote: "XTS", date: `${YEAR}-03-03`, rate: 0.8 },
  ]);
  await load(ctx, "degiro", [account("a", "Broker A", { currency: "XTS" })], [
    trade("a1", "a", "2024-03-01", share, 10, -1000, "XTS"),
    trade("a2", "a", `${YEAR}-03-03`, share, -10, 1000, "XTS"),
  ], [holding("a", share, "stock")]);
  assert.equal(figure((await lines(ctx)).get("kap-foreign-income")), 250);
});

test("SHARES MOVED IN KIND CARRY THEIR LOTS to the account they moved to", async () => {
  const ctx = await reader();
  const share = isin("US");
  await load(ctx, "degiro", [account("a", "Broker A"), account("b", "Broker B")], [
    trade("a1", "a", "2023-05-02", share, 10, -1000),
    move("a2", "a", `${YEAR}-02-03`, share, -10),
    move("b1", "b", `${YEAR}-02-05`, share, 10),
    trade("b2", "b", `${YEAR}-05-02`, share, -10, 1500),
  ], [holding("a", share, "stock")]);
  const gains = (await lines(ctx)).get("kap-share-gains");
  assert.equal(figure(gains), 500);
  assert.ok(gains!.derived.kind === "known" && gains!.derived.sources.some((s) => /Broker B/.test(s.label)));
});

test("AN ARRIVAL NOTHING PAIRS WITH HAS NO KNOWN COST, and its sale is refused, naming it", async () => {
  const ctx = await reader();
  const share = isin("US");
  await load(ctx, "degiro", [account("c", "Broker C")], [
    move("c1", "c", `${YEAR}-03-03`, share, 5),
    trade("c2", "c", `${YEAR}-04-01`, share, -5, 600),
  ], [holding("c", share, "stock")]);
  const income = (await lines(ctx)).get("kap-foreign-income");
  assert.equal(income?.provenance, "WITHHELD");
  assert.match(reason(income), /arrived on 2025-03-03/);
});

test("FOREIGN TAX IS CREDITED UP TO 25% OF EACH PAYMENT, and the gross is the income", async () => {
  /* 15 on 100 is credited whole; 30 on 100 is credited at 25. Income is the
     gross: 100 + 100. */
  const ctx = await reader();
  const share = isin("US");
  await load(ctx, "degiro", [account("a", "Broker A")], [
    trade("a0", "a", "2024-01-03", share, 10, -1000),
    dividend("d1", "a", `${YEAR}-03-03`, share, 100), taxOn("t1", "a", `${YEAR}-03-03`, "d1", -15),
    dividend("d2", "a", `${YEAR}-09-01`, share, 100), taxOn("t2", "a", `${YEAR}-09-01`, "d2", -30),
  ], [holding("a", share, "stock")]);
  const ls = await lines(ctx);
  assert.equal(figure(ls.get("kap-foreign-income")), 200);
  assert.equal(figure(ls.get("kap-foreign-tax")), 40);
  assert.equal(ls.get("kap-foreign-tax")!.line, 41);
});

test("A DIVIDEND RECORDED NET WITHHOLDS the lines that need its gross, naming the Source", async () => {
  const ctx = await reader();
  const share = isin("US");
  await load(ctx, "trading212", [account("a", "Invest")], [
    trade("a0", "a", "2024-01-03", share, 10, -1000),
    dividend("d1", "a", `${YEAR}-03-03`, share, 85),
  ], [holding("a", share, "stock")]);
  const ls = await lines(ctx);
  assert.match(reason(ls.get("kap-foreign-income")), /Invest records each payment as the cash received/);
  assert.equal(ls.get("kap-foreign-tax")?.provenance, "WITHHELD");
});

test("A BROKER THAT DEDUCTS GERMAN TAX IS LEFT OUT, and the workings say so", async () => {
  const ctx = await reader();
  const share = isin("US");
  await load(ctx, "degiro", [account("a", "Broker A")], [
    trade("a0", "a", "2024-01-03", share, 10, -1000),
    dividend("d1", "a", `${YEAR}-03-03`, share, 100),
  ], [holding("a", share, "stock")]);
  await load(ctx, "traderepublic", [account("tr", "Depot TR")], [
    trade("tr0", "tr", "2024-01-03", share, 10, -1000),
    dividend("trd", "tr", `${YEAR}-03-03`, share, 40),
  ]);
  const income = (await lines(ctx)).get("kap-foreign-income");
  assert.equal(figure(income), 100);
  assert.ok(income!.derived.kind === "known" && income!.derived.workings.some((w) => /Income at .*Depot TR.* is not included/.test(w)));
});

test("AN UNCLASSIFIED FUND WITHHOLDS, and confirming the proposal fills the line", async () => {
  const ctx = await reader();
  const fund = isin("IE");
  await load(ctx, "degiro", [account("a", "Broker A")], [
    trade("a0", "a", "2024-01-03", fund, 10, -1000),
    dividend("d1", "a", `${YEAR}-03-03`, fund, 50),
  ], [holding("a", fund, "equity-etf")]);

  const before = (await lines(ctx)).get("kapinv-distributions-equity");
  assert.equal(before?.provenance, "WITHHELD");
  assert.equal(before?.needsReader, true);
  assert.ok(before!.derived.kind === "withheld"
    && before!.derived.needs?.some((n) => n.kind === "tax-classification" && n.isin === fund));

  /* A model's proposal, as `proposeTaxClassifications` writes one, counts for nothing yet. */
  const id = (await getTaxClassifications(ctx, undefined)).securities.find((s) => s.isin === fund)!.securityId;
  await ctx.scope.store.tax.setClassification({
    securityId: id, jurisdiction: "DE", value: "EQUITY_FUND", provenance: "MODEL", confirmed: false,
    citation: "https://example.invalid/factsheet.pdf", setAt: new Date().toISOString(),
  });
  assert.equal((await lines(ctx)).get("kapinv-distributions-equity")?.provenance, "WITHHELD");

  await confirmTaxClassifications(ctx, { securityIds: [id] });
  const after = (await lines(ctx)).get("kapinv-distributions-equity");
  assert.equal(figure(after), 50);
  assert.equal(after!.line, 4);
});

test("A BROKER'S LABEL ARRIVES AS A PROPOSAL, through the pack's own map, and counts for nothing until saved", async () => {
  /* The Source says equity-etf. The German pack maps that to EQUITY_FUND as a
     proposal, never a classification: the 51% equity quota is in the fund's terms,
     not in a broker's label. A model's proposal says it is a model's. */
  const ctx = await reader();
  const fund = isin("IE"), other = isin("LU");
  await load(ctx, "degiro", [account("a", "Broker A")], [
    trade("a0", "a", "2024-01-03", fund, 10, -1000),
    dividend("d1", "a", `${YEAR}-03-03`, fund, 50),
    trade("a1", "a", "2024-01-03", other, 10, -1000),
    dividend("d2", "a", `${YEAR}-03-04`, other, 20),
  ], [holding("a", fund, "equity-etf"), holding("a", other, "fund")]);
  const otherId = (await getTaxClassifications(ctx, undefined)).securities.find((s) => s.isin === other)!.securityId;
  await ctx.scope.store.tax.setClassification({
    securityId: otherId, jurisdiction: "DE", value: "OTHER_FUND", provenance: "MODEL", confirmed: false,
    citation: "https://example.invalid/kid.pdf", setAt: new Date().toISOString(),
  });

  const line = (await lines(ctx)).get("kapinv-distributions-equity");
  assert.equal(line?.provenance, "WITHHELD");
  const needs = (await lines(ctx)).get("kapinv-distributions-other")!.derived.needs ?? [];
  const proposalOf = (i: string) => {
    const n = needs.find((x) => x.kind === "tax-classification" && x.isin === i);
    return n?.kind === "tax-classification" ? n.proposal : undefined;
  };
  assert.deepEqual(proposalOf(fund), { value: "EQUITY_FUND", citation: null, from: "SOURCE" });
  assert.deepEqual(proposalOf(other), { value: "OTHER_FUND", citation: "https://example.invalid/kid.pdf", from: "MODEL" });

  const fundId = (await getTaxClassifications(ctx, undefined)).securities.find((s) => s.isin === fund)!.securityId;
  /* Saving the one and confirming the other, as the task's one press does, fills both lines. */
  await setTaxClassification(ctx, { securityId: fundId, value: "EQUITY_FUND" });
  assert.equal((await lines(ctx)).get("kapinv-distributions-equity")?.provenance, "WITHHELD", "the other fund still withholds every distribution line");
  await confirmTaxClassifications(ctx, { securityIds: [otherId] });
  assert.equal(figure((await lines(ctx)).get("kapinv-distributions-equity")), 50);
  assert.equal(figure((await lines(ctx)).get("kapinv-distributions-other")), 20);
});

test("the reader's own classification is final, and a value the pack does not declare is refused", async () => {
  const ctx = await reader();
  const fund = isin("LU");
  await load(ctx, "degiro", [account("a", "Broker A")], [
    trade("a0", "a", "2024-01-03", fund, 10, -1000),
    dividend("d1", "a", `${YEAR}-03-03`, fund, 20),
  ], [holding("a", fund, "fund")]);
  const id = (await getTaxClassifications(ctx, undefined)).securities.find((s) => s.isin === fund)!.securityId;
  await assert.rejects(setTaxClassification(ctx, { securityId: id, value: "BOND_FUND" }), /not a Germany tax classification/);
  await setTaxClassification(ctx, { securityId: id, value: "OTHER_FUND" });
  assert.equal(figure((await lines(ctx)).get("kapinv-distributions-other")), 20);
  await assert.rejects(confirmTaxClassifications(ctx, { securityIds: [id] }), /No proposal waits/);
});

test("ONLY THE READER'S OWN SECURITIES ARE LISTED, never another reader's from the shared catalogue", async () => {
  /* The Security catalogue is shared, so prices are fetched once. Listing it whole
     showed one reader the funds another holds, and sent them to a model too. */
  const other = await reader();
  const theirs = isin("IE");
  await load(other, "degiro", [account("a", "Broker A")], [trade("a0", "a", "2024-01-03", theirs, 1, -100)],
    [holding("a", theirs, "equity-etf")]);
  const ctx = await reader();
  const held = isin("IE"), sold = isin("LU");
  await load(ctx, "degiro", [account("a", "Broker A")], [
    trade("a0", "a", "2024-01-03", held, 1, -100),
    trade("a1", "a", "2024-01-03", sold, 1, -100),
    trade("a2", "a", "2024-06-03", sold, -1, 120),
  ], [holding("a", held, "equity-etf")]);
  const listed = (await getTaxClassifications(ctx, { year: YEAR })).securities.map((s) => s.isin);
  assert.ok(listed.includes(held) && listed.includes(sold), "a security held, and one sold, are the reader's");
  assert.ok(!listed.includes(theirs), "another reader's security is not");
});

test("A CLASSIFICATION IS ASKED FOR UNDER THE PACK YEAR'S RESIDENCE, not the open year's", async () => {
  /* The reader lived in Germany in YEAR and has since moved to Portugal, whose pack
     classifies nothing. Preparing YEAR's German forms still needs German fund
     types; the open year's country must not refuse them, and the open year's
     own question is refused for its own country. */
  const ctx = await reader();
  await saveProfile(ctx.scope, { residence: "PT" });
  const fund = isin("IE");
  await load(ctx, "degiro", [account("a", "Broker A")], [
    trade("a0", "a", "2024-01-03", fund, 10, -1000),
    dividend("d1", "a", `${YEAR}-03-03`, fund, 50),
  ], [holding("a", fund, "equity-etf")]);

  const de = await getTaxClassifications(ctx, { year: YEAR });
  assert.equal(de.jurisdiction.code, "DE");
  const id = de.securities.find((s) => s.isin === fund)!.securityId;
  await setTaxClassification(ctx, { securityId: id, value: "EQUITY_FUND", year: YEAR });
  assert.equal(figure((await lines(ctx)).get("kapinv-distributions-equity")), 50);

  await assert.rejects(getTaxClassifications(ctx, undefined), /Portugal classify no securities/);
  /* A year with no residence recorded is not given the latest one recorded: that is the guess. */
  await assert.rejects(getTaxClassifications(ctx, { year: YEAR - 3 }), /No residence is recorded for/);
});

test("THE VORABPAUSCHALE LANDS ON THE NEXT YEAR, and a later sale's gain is reduced by every one its units bore", async () => {
  /* Bought 1 December 2023, 10 units at 100.
     2023: first 90, last 100, Basiszins 2.55%: 90 x 0.7 x 2.55% = 1.6065 per unit,
           under the cap of 10; held for 1/12 of the year: 10 x 1.6065 / 12 = 1.33875.
     2024: first 100, last 110, Basiszins 2.29%: 100 x 0.7 x 2.29% = 1.603 per unit;
           10 units = 16.03, deemed received in January 2025, so on the 2025 pack.
     Sold 3 March 2025 at 120: 1,200 - 1,000 - 1.33875 - 16.03 = 182.63125. */
  const ctx = await reader();
  const fund = isin("IE");
  await load(ctx, "degiro", [account("a", "Broker A")], [
    trade("a0", "a", "2023-12-01", fund, 10, -1000),
    trade("a1", "a", `${YEAR}-03-03`, fund, -10, 1200),
  ], [holding("a", fund, "equity-etf")]);
  const id = (await getTaxClassifications(ctx, undefined)).securities.find((s) => s.isin === fund)!.securityId;
  await setTaxClassification(ctx, { securityId: id, value: "EQUITY_FUND" });
  const symbol = `VP${randomUUID().slice(0, 8)}.TEST`;
  await ctx.scope.shared.securities.resolve(id, { symbol, currency: "EUR", exchange: null, provider: "test", resolvedAt: "2023-01-01" });
  await ctx.scope.shared.prices.record(symbol, [
    { date: "2023-01-02", close: 90, adjClose: null }, { date: "2023-12-29", close: 100, adjClose: null },
    { date: "2024-01-02", close: 100, adjClose: null }, { date: "2024-12-30", close: 110, adjClose: null },
  ], "EUR");

  const ls = await lines(ctx);
  const vp = ls.get("kapinv-vorabpauschale-equity");
  /* KAP-INV takes whole euros, and an income rounds down in the filer's favour; the cents stay in the workings. */
  assert.equal(figure(vp), 16);
  assert.ok(vp!.derived.kind === "known" && vp!.derived.workings.some((w) => /16\.03 rounded down to whole euros/.test(w)));
  assert.equal(vp!.line, 9);
  const gain = ls.get("kapinv-gains-equity");
  assert.equal(figure(gain), 182);
  assert.equal(gain!.line, 14);
  assert.ok(gain!.derived.kind === "known" && gain!.derived.workings.some((w) => /less €17\.37 of Vorabpauschalen its units already bore/.test(w)));
});

test("A JOINT ACCOUNT COUNTS AT HALF BY DEFAULT, says why, and the reader's share replaces it", async () => {
  const ctx = await reader();
  const share = isin("US");
  await load(ctx, "degiro", [account("j", "Joint depot", { joint: true })], [
    trade("j0", "j", "2024-01-03", share, 10, -1000),
    dividend("d1", "j", `${YEAR}-03-03`, share, 100),
  ], [holding("j", share, "stock")]);
  const half = (await lines(ctx)).get("kap-foreign-income");
  assert.equal(figure(half), 50);
  assert.ok(half!.derived.kind === "known");
  assert.ok(half!.derived.workings.some((w) => /Joint depot is joint, so your share of it is 50%.*§430 BGB/.test(w)));
  const need = half!.derived.needs?.find((n) => n.kind === "ownership-share");
  assert.ok(need && need.kind === "ownership-share" && need.basis === "JOINT_DEFAULT");

  await updateAccount(ctx, { id: need.accountId, patch: { ownershipShare: 1 } });
  assert.equal(figure((await lines(ctx)).get("kap-foreign-income")), 100);
  await assert.rejects(updateAccount(ctx, { id: need.accountId, patch: { ownershipShare: 1.5 } }), /fraction above 0/);
});

/* ------------- income a German bank already taxed: Zeile 7 and friends ------------- */

test("ZEILE 7 IS COPIED FROM THE BANK'S CERTIFICATE, and Khipu's sum of the ledger checks it", async () => {
  /* At Trade Republic: a share bought for 1,000 and sold for 1,300 (a share gain of
     300) and a dividend of 40 gross. Khipu's Zeile 7 is 340, Zeile 8 the 300 inside
     it. The tax it took is one lump, so Zeilen 37 to 39 have no sum and say so. Each
     of the five asks for the certificate, and none takes Khipu's sum as its figure. */
  const ctx = await reader();
  const share = isin("US");
  await load(ctx, "traderepublic", [account("tr", "Depot TR")], [
    trade("tr0", "tr", "2024-01-03", share, 10, -1000),
    trade("tr1", "tr", `${YEAR}-06-03`, share, -10, 1300),
    dividend("trd", "tr", `${YEAR}-03-03`, share, 40),
    taxOn("trt", "tr", `${YEAR}-03-03`, "trd", -10.55),
  ], [holding("tr", share, "stock")]);
  const ls = await lines(ctx);
  const z7 = ls.get("kap-domestic-income");
  assert.equal(figure(z7), 340);
  assert.equal(z7!.line, 7);
  assert.equal(figure(ls.get("kap-domestic-share-gains")), 300);
  assert.equal(ls.get("kap-domestic-share-gains")!.line, 8);
  for (const key of ["kap-domestic-capital-gains-tax", "kap-domestic-solidarity", "kap-domestic-church-tax"]) {
    const l = ls.get(key);
    assert.equal(l?.provenance, "WITHHELD", key);
    assert.match(reason(l), /one figure per payment/);
  }
  assert.equal(ls.get("kap-domestic-capital-gains-tax")!.line, 37);
  assert.equal(ls.get("kap-foreign-income"), undefined, "nothing at a foreign broker");

  for (const key of ["kap-domestic-income", "kap-domestic-share-gains", "kap-domestic-capital-gains-tax", "kap-domestic-solidarity", "kap-domestic-church-tax"]) {
    const l = ls.get(key)!;
    assert.equal(l.figure, null, key);
    assert.equal(l.needsReader, true, key);
    assert.deepEqual(l.causes.map((c) => c.fix?.label), ["Copy it from each German bank's Tax certificate (Steuerbescheinigung)"], key);
  }
  assert.deepEqual(z7!.crossCheck, { kind: "known", khipu: 340, difference: null });
  assert.equal(ls.get("kap-domestic-solidarity")!.crossCheck?.kind, "withheld");
});

test("THE BANK'S LOSS POTS: a share loss offsets only share gains, and is carried forward rather than lost", async () => {
  /* A share sold at a 200 loss and a dividend of 100 at the same bank: the share loss
     cannot touch the dividend, so Zeile 7 is 100 and no share gain is inside it. */
  const ctx = await reader();
  const share = isin("US"), other = isin("US");
  await load(ctx, "traderepublic", [account("tr", "Depot TR")], [
    trade("tr0", "tr", "2024-01-03", share, 10, -1000),
    trade("tr1", "tr", `${YEAR}-06-03`, share, -10, 800),
    trade("tr2", "tr", "2024-01-03", other, 10, -1000),
    dividend("trd", "tr", `${YEAR}-03-03`, other, 100),
  ], [holding("tr", share, "stock"), holding("tr", other, "stock")]);
  const ls = await lines(ctx);
  const z7 = ls.get("kap-domestic-income");
  assert.equal(figure(z7), 100);
  /* Zeile 8 STILL ASKS FOR THE CERTIFICATE, with Khipu's sum of 0 as the check. It
     used to vanish when Khipu counted no share gain, which hid a line the
     certificate itself may fill. */
  const z8 = ls.get("kap-domestic-share-gains");
  assert.equal(figure(z8), 0);
  assert.equal(z8!.needsReader, true);
  assert.deepEqual(z8!.crossCheck, { kind: "known", khipu: 0, difference: null });
  assert.ok(z7!.derived.kind === "known" && z7!.derived.workings.some((w) => /share loss of €200\.00 .*carried/.test(w)), JSON.stringify(z7!.derived));
});

test("A LOSS LEFT AT THE SAME BANK LAST YEAR IS CARRIED IN BY DEFAULT, and the workings say what a loss certificate would change", async () => {
  /* 2024: a share sold at a 200 loss, nothing to offset it. 2025: a share gain of 300.
     The bank carries the loss forward unless a certificate was asked for
     (§43a Abs. 3 EStG), so Zeile 7 is 100 and Zeile 8 is 100. */
  const ctx = await reader();
  const a = isin("US"), b = isin("US");
  await load(ctx, "traderepublic", [account("tr", "Depot TR")], [
    trade("tr0", "tr", "2023-01-03", a, 10, -1000),
    trade("tr1", "tr", "2024-06-03", a, -10, 800),
    trade("tr2", "tr", "2024-01-03", b, 10, -1000),
    trade("tr3", "tr", `${YEAR}-06-03`, b, -10, 1300),
  ], [holding("tr", a, "stock"), holding("tr", b, "stock")]);
  const ls = await lines(ctx);
  const z7 = ls.get("kap-domestic-income");
  assert.equal(figure(z7), 100);
  assert.equal(figure(ls.get("kap-domestic-share-gains")), 100);
  assert.ok(z7!.derived.kind === "known" && z7!.derived.workings.some((w) => /loss certificate/.test(w))
    && z7!.derived.workings.some((w) => /From 2024/.test(w)));
});

test("AN EARLIER YEAR'S PAYMENT WITH NO SECURITY IS NAMED AS A PAYMENT, never as a security called \"unknown\" to classify", async () => {
  /* 2024: a dividend at the German bank that names no security, so whether it was a
     fund's is not known, and nor is the loss pot it leaves. 2025's Zeile 7 rests on
     that pot. The reader saw "2024: unknown is not classified" and a classification
     asked for a security that does not exist. */
  const ctx = await reader();
  const share = isin("US");
  await load(ctx, "traderepublic", [account("tr", "Depot TR")], [
    { externalId: "trd", accountExternalId: "tr", date: "2024-03-03", amount: 40, currency: "EUR", description: "Dividend" },
    trade("tr0", "tr", "2024-01-03", share, 10, -1000),
    trade("tr1", "tr", `${YEAR}-06-03`, share, -10, 1300),
  ], [holding("tr", share, "stock")]);
  const z7 = (await lines(ctx)).get("kap-domestic-income");
  assert.equal(z7?.provenance, "WITHHELD");
  assert.ok(z7!.derived.kind === "withheld");
  const text = reason(z7);
  assert.doesNotMatch(text, /unknown/);
  assert.match(text, /2024/);
  assert.match(text, /names no security/);
  assert.ok(!(z7!.derived.needs ?? []).some((n) => n.kind === "tax-classification" && n.securityId === "unknown"));
});

test("A FUND AT A GERMAN BANK COUNTS AFTER ITS PARTIAL EXEMPTION, and an unclassified one withholds Zeile 7", async () => {
  const ctx = await reader();
  const fund = isin("IE");
  await load(ctx, "traderepublic", [account("tr", "Depot TR")], [
    /* Bought this year, so no Vorabpauschale from last year's end is due on it. */
    trade("tr0", "tr", `${YEAR}-01-03`, fund, 10, -1000),
    dividend("trd", "tr", `${YEAR}-03-03`, fund, 100),
  ], [holding("tr", fund, "equity-etf")]);
  const before = (await lines(ctx)).get("kap-domestic-income");
  assert.equal(before?.provenance, "WITHHELD");
  assert.ok(before!.derived.kind === "withheld" && before!.derived.needs?.some((n) => n.kind === "tax-classification"));
  const id = (await getTaxClassifications(ctx, undefined)).securities.find((s) => s.isin === fund)!.securityId;
  await setTaxClassification(ctx, { securityId: id, value: "EQUITY_FUND" });
  const after = (await lines(ctx)).get("kap-domestic-income");
  assert.equal(figure(after), 70, "100 less the 30% equity-fund exemption (§20 Abs. 1 InvStG)");
});

test("WHOLE EUROS WHERE THE FORM TAKES NO CENTS: an income rounds down, a loss up, and a tax line keeps its cents", async () => {
  /* A share bought for 1,000 and sold for 799.60 is a loss of 200.40: Zeile 19 takes
     it as -201 and Zeile 23 as 201, each the way that favours the filer. Foreign tax
     of 15.37 on a dividend of 100 goes on Zeile 41, which the form prints with cents. */
  const ctx = await reader();
  const share = isin("US"), payer = isin("US");
  await load(ctx, "degiro", [account("a", "Broker A")], [
    trade("a0", "a", "2024-01-03", share, 10, -1000),
    trade("a1", "a", `${YEAR}-05-03`, share, -10, 799.6),
    trade("a2", "a", "2024-01-03", payer, 10, -1000),
    dividend("d1", "a", `${YEAR}-03-03`, payer, 300), taxOn("t1", "a", `${YEAR}-03-03`, "d1", -15.37),
  ], [holding("a", share, "stock"), holding("a", payer, "stock")]);
  const ls = await lines(ctx);
  assert.equal(figure(ls.get("kap-foreign-income")), 99, "300 - 200.40 = 99.60, rounded down");
  assert.equal(figure(ls.get("kap-share-losses")), 201, "200.40, rounded up");
  assert.equal(figure(ls.get("kap-foreign-tax")), 15.37);
  assert.equal(ls.get("kap-foreign-tax")!.cents, true);
  assert.equal(ls.get("kap-share-losses")!.cents, false);
});
