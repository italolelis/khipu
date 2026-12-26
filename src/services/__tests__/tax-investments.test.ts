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

test("A FUND'S TYPE IS NOT KNOWN, so its lines withhold, and the reader is offered the line itself, never a classification", async () => {
  /* Khipu records no Tax classification of a security any more (#176). A broker's
     `equity-etf` says the thing is a fund and not which §2 InvStG type, so every
     KAP-INV line it would fill withholds and names it. The one thing left for the
     reader is the line itself, typed from the fund's own documents. */
  const ctx = await reader();
  const fund = isin("IE");
  await load(ctx, "degiro", [account("a", "Broker A")], [
    trade("a0", "a", "2024-01-03", fund, 10, -1000),
    dividend("d1", "a", `${YEAR}-03-03`, fund, 50),
  ], [holding("a", fund, "equity-etf")]);

  const line = (await lines(ctx)).get("kapinv-distributions-equity");
  assert.equal(line?.provenance, "WITHHELD");
  assert.equal(line?.needsReader, true);
  assert.ok(line!.derived.kind === "withheld");
  assert.match(reason(line), new RegExp(`Security ${fund.slice(-4)}`));
  assert.deepEqual(line!.derived.needs ?? [], [], "no question is asked that nothing can answer");
  assert.ok(line!.derived.causes.every((c) => c.fix?.kind !== "need"), "no cause points at a classification control");
  assert.ok(line!.derived.causes.some((c) => c.fix?.kind === "override"));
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
});

test("A FUND AT A GERMAN BANK WHOSE TYPE IS NOT KNOWN WITHHOLDS ZEILE 7", async () => {
  const ctx = await reader();
  const fund = isin("IE");
  await load(ctx, "traderepublic", [account("tr", "Depot TR")], [
    /* Bought this year, so no Vorabpauschale from last year's end is due on it. */
    trade("tr0", "tr", `${YEAR}-01-03`, fund, 10, -1000),
    dividend("trd", "tr", `${YEAR}-03-03`, fund, 100),
  ], [holding("tr", fund, "equity-etf")]);
  const before = (await lines(ctx)).get("kap-domestic-income");
  assert.equal(before?.provenance, "WITHHELD");
  assert.match(reason(before), new RegExp(`Security ${fund.slice(-4)}`));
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
