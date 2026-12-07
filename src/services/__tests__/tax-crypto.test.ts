import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { ingest } from "@/lib/sources/importer";
import type { RawAccount, RawTransaction } from "@/lib/sources/types";
import type { PackLine } from "@/lib/tax/pack";
import { sessionContext } from "@/services/operation";
import { getTaxPack, setTaxResidence } from "@/services/tax";

/* ---------------------------------------------------------------------------
   ANLAGE SO'S CRYPTO LINES THROUGH THE TAX SERVICE (#49, ADR-0036). Rows go in
   through the importer as a Source would write them; what is asserted is what
   the reader sees on the pack. Invented coins, prices and amounts throughout.
   Coins are `coin:` keys, as the crypto Sources mint them.
--------------------------------------------------------------------------- */

const YEAR = 2025;

async function reader() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `tc-${scope.userId}@example.invalid` });
  await saveProfile(scope, { residence: "DE" });
  const ctx = sessionContext(scope);
  await setTaxResidence(ctx, { year: YEAR, country: "DE", changedResidence: false });
  return ctx;
}
type Ctx = Awaited<ReturnType<typeof reader>>;

const wallet = (externalId: string, name: string): RawAccount => ({ externalId, name, kind: "brokerage", currency: "EUR" });

const coin = "coin:XTC";
const trade = (id: string, acct: string, date: string, quantity: number, amount: number): RawTransaction => ({
  externalId: id, accountExternalId: acct, date, amount, currency: "EUR", description: `${quantity > 0 ? "BUY" : "SELL"} XTC`,
  securityIsin: coin, quantity, pricePerShare: Math.abs(amount / quantity), movement: "trade",
});
const move = (id: string, acct: string, date: string, quantity: number): RawTransaction => ({
  externalId: id, accountExternalId: acct, date, amount: 0, currency: "EUR", description: "TRANSFER XTC",
  securityIsin: coin, quantity, movement: "transfer",
});

async function load(ctx: Ctx, accounts: RawAccount[], transactions: RawTransaction[]) {
  await ingest(ctx.scope, "binance", { accounts, transactions, holdings: [], warnings: [] });
}
async function lines(ctx: Ctx): Promise<Map<string, PackLine>> {
  const p = await getTaxPack(ctx, { year: YEAR });
  if (p.kind !== "PACK") throw new Error("no pack");
  return new Map(p.forms.flatMap((f) => f.lines).map((l) => [l.key, l]));
}
const figure = (l: PackLine | undefined) => (l && l.derived.kind === "known" ? l.derived.value : null);
const reason = (l: PackLine | undefined) => (l && l.derived.kind === "withheld" ? l.derived.causes.map((c) => c.text).join(" ") : "");
const workings = (l: PackLine | undefined) => (l && l.derived.kind === "known" ? l.derived.workings : []);

test("a reader with no crypto has no SO lines", async () => {
  const ls = await lines(await reader());
  assert.equal([...ls.values()].filter((l) => l.form === "SO").length, 0);
});

test("A SALE INSIDE THE YEAR FILLS PROCEEDS, COST AND GAIN, with the form's own line numbers", async () => {
  const ctx = await reader();
  await load(ctx, [wallet("a", "Wallet A")], [
    trade("b1", "a", "2025-02-10", 2, -1000),
    trade("s1", "a", "2025-09-01", -2, 2200),
  ]);
  const ls = await lines(ctx);
  assert.equal(figure(ls.get("so-crypto-proceeds")), 2200);
  assert.equal(figure(ls.get("so-crypto-cost")), 1000);
  assert.equal(figure(ls.get("so-crypto-gain")), 1200);
  assert.equal(ls.get("so-crypto-proceeds")!.line, 48);
  assert.equal(ls.get("so-crypto-cost")!.line, 49);
  assert.equal(ls.get("so-crypto-gain")!.line, 58);
  assert.ok(workings(ls.get("so-crypto-gain")).some((w) => /at or above.*Freigrenze.*1,000/.test(w)));
});

test("A COIN SOLD AT A LOSS INSIDE THE YEAR FILLS ITS LINE with a negative figure", async () => {
  const ctx = await reader();
  await load(ctx, [wallet("a", "Wallet A")], [
    trade("b1", "a", "2025-02-10", 2, -1000),
    trade("s1", "a", "2025-09-01", -2, 700),
  ]);
  const gain = (await lines(ctx)).get("so-crypto-gain");
  assert.equal(figure(gain), -300);
  assert.ok(workings(gain).some((w) => /below the .* exemption limit \(Freigrenze\)/.test(w)));
  /* ADR-0036: the input, the limit's figure and its condition, never a conclusion
     about tax. Whether a gain is taxed rests on sales Khipu does not see. */
  assert.ok(!workings(gain).some((w) => /tax-free|taxable/.test(w)), workings(gain).join(" | "));
  assert.doesNotMatch(gain!.explanation, /tax-free|taxable/);
});

test("TWO WALLETS HOLDING THE SAME COIN ARE TWO FIFO QUEUES", async () => {
  /* The older lot (200) is in Wallet B. Wallet A sells its own lot (100) for 150: the gain is 50.
     Across the person the older lot would be sold first, and the figure would be a loss of 50. */
  const ctx = await reader();
  await load(ctx, [wallet("a", "Wallet A"), wallet("b", "Wallet B")], [
    trade("b1", "b", "2025-01-10", 1, -200),
    trade("a1", "a", "2025-02-10", 1, -100),
    trade("a2", "a", "2025-06-02", -1, 150),
  ]);
  assert.equal(figure((await lines(ctx)).get("so-crypto-gain")), 50);
});

test("A LOT HELD PAST ITS ANNIVERSARY IS LEFT OUT, and a sale spanning two lots counts only the young one", async () => {
  const ctx = await reader();
  await load(ctx, [wallet("a", "Wallet A")], [
    trade("old", "a", "2024-01-05", 1, -100),
    trade("new", "a", "2025-03-01", 1, -300),
    trade("s1", "a", "2025-06-01", -2, 1000),
  ]);
  const ls = await lines(ctx);
  /* Half the 1,000 proceeds belongs to each coin; only the 2025 coin is a private sale. */
  assert.equal(figure(ls.get("so-crypto-proceeds")), 500);
  assert.equal(figure(ls.get("so-crypto-cost")), 300);
  assert.equal(figure(ls.get("so-crypto-gain")), 200);
  assert.ok(workings(ls.get("so-crypto-gain")).some((w) => /held over a year and are left out/.test(w)));
});

test("A SALE ON THE ANNIVERSARY IS INSIDE, the day after is outside", async () => {
  const ctx = await reader();
  await load(ctx, [wallet("a", "Wallet A"), wallet("b", "Wallet B")], [
    trade("a1", "a", "2024-06-10", 1, -100),
    trade("a2", "a", "2025-06-10", -1, 400),
    trade("b1", "b", "2024-06-10", 1, -100),
    trade("b2", "b", "2025-06-11", -1, 900),
  ]);
  const ls = await lines(ctx);
  assert.equal(figure(ls.get("so-crypto-proceeds")), 400);
  assert.equal(figure(ls.get("so-crypto-gain")), 300);
});

test("A MOVE BETWEEN OWN WALLETS CARRIES THE LOT, its date and its cost", async () => {
  const ctx = await reader();
  await load(ctx, [wallet("a", "Wallet A"), wallet("b", "Wallet B")], [
    trade("a1", "a", "2024-12-01", 1, -100),
    move("a2", "a", "2025-02-03", -1),
    move("b1", "b", "2025-02-05", 1),
    trade("b2", "b", "2025-06-01", -1, 260),
  ]);
  const gain = (await lines(ctx)).get("so-crypto-gain");
  assert.equal(figure(gain), 160);
  assert.ok(gain!.derived.kind === "known" && gain!.derived.sources.some((s) => /Wallet B/.test(s.label)));
});

test("A MOVE CARRIES THE ACQUISITION DATE: coins held over a year before the move are still outside", async () => {
  const ctx = await reader();
  await load(ctx, [wallet("a", "Wallet A"), wallet("b", "Wallet B")], [
    trade("a1", "a", "2023-12-01", 1, -100),
    move("a2", "a", "2025-02-03", -1),
    move("b1", "b", "2025-02-05", 1),
    trade("b2", "b", "2025-06-01", -1, 260),
  ]);
  assert.equal((await lines(ctx)).get("so-crypto-gain"), undefined);
});

test("AN ARRIVAL NOTHING PAIRS WITH IS REFUSED AND NAMED when its sale would be a private sale", async () => {
  const ctx = await reader();
  await load(ctx, [wallet("c", "Wallet C")], [
    move("c1", "c", "2025-03-03", 5),
    trade("c2", "c", "2025-04-01", -5, 600),
  ]);
  const gain = (await lines(ctx)).get("so-crypto-gain");
  assert.equal(gain?.provenance, "WITHHELD");
  assert.match(reason(gain), /Wallet C/);
  assert.match(reason(gain), /arrived on 2025-03-03/);
});

test("AN UNPAIRED ARRIVAL OLDER THAN A YEAR NEEDS NO COST: the sale is outside income tax whatever it cost", async () => {
  const ctx = await reader();
  await load(ctx, [wallet("c", "Wallet C")], [
    move("c1", "c", "2024-01-03", 5),
    trade("c2", "c", "2025-04-01", -5, 600),
  ]);
  assert.equal((await lines(ctx)).get("so-crypto-gain"), undefined);
});

test("A SALE OF MORE THAN THE WALLET HOLDS IS REFUSED", async () => {
  const ctx = await reader();
  await load(ctx, [wallet("a", "Wallet A")], [
    trade("a1", "a", "2025-01-10", 1, -100),
    trade("a2", "a", "2025-06-01", -3, 600),
  ]);
  const gain = (await lines(ctx)).get("so-crypto-gain");
  assert.equal(gain?.provenance, "WITHHELD");
  assert.match(reason(gain), /more units than/);
});

test("A SALE IN ANOTHER CURRENCY IS CONVERTED AT ITS OWN DATES", async () => {
  /* 1,000 XTS at 1 per euro is 1,000 euros; 1,500 XTS at 0.8 per euro is 1,875 euros. */
  const ctx = await reader();
  await ctx.scope.shared.fx.record([
    { quote: "XTS", date: "2025-03-01", rate: 1 },
    { quote: "XTS", date: "2025-08-01", rate: 0.8 },
  ]);
  const w: RawAccount = { externalId: "a", name: "Wallet A", kind: "brokerage", currency: "XTS" };
  const t = (id: string, date: string, q: number, amount: number): RawTransaction =>
    ({ ...trade(id, "a", date, q, amount), currency: "XTS" });
  await load(ctx, [w], [t("b1", "2025-03-01", 1, -1000), t("s1", "2025-08-01", -1, 1500)]);
  const ls = await lines(ctx);
  assert.equal(figure(ls.get("so-crypto-cost")), 1000);
  assert.equal(figure(ls.get("so-crypto-proceeds")), 1875);
});

test("THE FEE IS INSIDE THE FIGURES AS THE SOURCE BOOKS IT, and the workings say so", async () => {
  /* Cost 1,010 includes a 10 fee; proceeds 1,790 are net of a 10 fee: gain 780. */
  const ctx = await reader();
  await load(ctx, [wallet("a", "Wallet A")], [
    trade("b1", "a", "2025-02-10", 2, -1010),
    trade("s1", "a", "2025-09-01", -2, 1790),
  ]);
  const gain = (await lines(ctx)).get("so-crypto-gain");
  assert.equal(figure(gain), 780);
  assert.ok(workings(gain).some((w) => /Fees are already inside/.test(w)));
});

test("A COIN IS A COIN BY ITS ASSET CLASS, whatever its key looks like", async () => {
  /* The Source said what the thing is (assetClass "crypto"), and its key carries no
     "coin:" prefix. Read by the key's shape it would have been matched as a share
     and put on Anlage KAP; read by what the Source said, it is a coin on Anlage SO. */
  const ctx = await reader();
  const key = `XTC${randomUUID().slice(0, 6).toUpperCase()}`;
  const of = (t: RawTransaction): RawTransaction => ({ ...t, securityIsin: key });
  await ingest(ctx.scope, "binance", {
    accounts: [wallet("a", "Wallet A")], warnings: [],
    transactions: [of(trade("b1", "a", "2025-02-10", 2, -1000)), of(trade("s1", "a", "2025-09-01", -2, 1300))],
    holdings: [{ accountExternalId: "a", name: "XTC", isin: key, value: 1, shares: 1, assetClass: "crypto" }],
  });
  const ls = await lines(ctx);
  assert.equal(figure(ls.get("so-crypto-gain")), 300);
  assert.equal([...ls.values()].filter((l) => l.form === "KAP" && l.figure !== null && l.figure !== 0).length, 0,
    "nothing of it on Anlage KAP");
});

test("A REWARD IN A CURRENCY WITH NO RATE IS NOT A MOVE: its sale is refused naming the missing rate", async () => {
  /* Two units leave Wallet B the day a reward of two arrives in Wallet A, valued in
     a currency no rate is stored for. Dropping the unconvertible value made the
     reward read as an arrival in kind, paired with B's departure, and sold at B's
     cost. It is a lot whose cost is unknown, and the reason names the rate. */
  const ctx = await reader();
  const reward: RawTransaction = {
    externalId: "r1", accountExternalId: "a", date: "2025-03-01", amount: 0, currency: "XQQ", description: "REWARD XTC",
    securityIsin: coin, quantity: 2, pricePerShare: 50,
  };
  await load(ctx, [wallet("a", "Wallet A"), wallet("b", "Wallet B")], [
    trade("b1", "b", "2025-01-10", 2, -200),
    { ...move("m1", "b", "2025-03-01", -2) },
    reward,
    trade("s1", "a", "2025-06-01", -2, 300),
  ]);
  const gain = (await lines(ctx)).get("so-crypto-gain");
  assert.equal(gain?.provenance, "WITHHELD");
  assert.match(reason(gain), /no exchange rate for XQQ on 2025-03-01/);
});

/* ------------------- staking and lending: other income (§22 Nr. 3) ------------------- */

const reward = (id: string, acct: string, date: string, quantity: number, price: number | null, currency = "EUR"): RawTransaction => ({
  externalId: id, accountExternalId: acct, date, amount: 0, currency, description: "REWARD XTC staking",
  securityIsin: coin, quantity, ...(price === null ? {} : { pricePerShare: price }),
});

test("REWARDS RECEIVED IN THE YEAR FILL ANLAGE SO ZEILE 15 AT THEIR VALUE ON RECEIPT, beside the limit of §22 Nr. 3", async () => {
  const ctx = await reader();
  await load(ctx, [wallet("a", "Wallet A")], [
    reward("r0", "a", "2024-12-30", 1, 40),
    reward("r1", "a", "2025-03-01", 2, 50),
    reward("r2", "a", "2025-07-01", 1, 60.5),
  ]);
  const ls = await lines(ctx);
  const income = ls.get("so-crypto-rewards");
  assert.ok(income, "no staking line");
  assert.equal(income.form, "SO");
  assert.equal(income.line, 15);
  assert.equal(figure(income), 160, "last year's reward is last year's, and an income rounds down to whole euros");
  const w = workings(income).join(" | ");
  assert.match(w, /160\.50 rounded down to whole euros/);
  /* ONE ROW PER COIN, MONTH AND WALLET, as a source, never also as a sentence. */
  assert.ok(income.derived.kind === "known");
  const rows = income.derived.sources.map((s) => `${s.label}: ${s.amount}`);
  assert.ok(rows.includes("XTC, 2025-03, Wallet A: 1 reward, 2 units: 100"), rows.join(" | "));
  assert.doesNotMatch(w, /XTC, 2025-03/, "a row is not repeated in the notes");
  assert.match(w, /below the 2025 exemption limit \(Freigrenze\) of €256\.00/);
  assert.match(income.authority, /§22 Nr\. 3 Satz 2 EStG/, "the statute is under Authority");
  assert.match(w, /Zeile 14/);
  assert.doesNotMatch(w, /tax-free|taxable/);
  assert.doesNotMatch(income.explanation, /tax-free|taxable/);
  /* Income, not a sale: nothing was sold, so the sales lines stay empty. */
  assert.equal(ls.get("so-crypto-gain"), undefined);
});

test("A REWARD THE SOURCE GAVE NO VALUE FOR WITHHOLDS THE LINE, naming it, and is never read as a move", async () => {
  const ctx = await reader();
  await load(ctx, [wallet("a", "Wallet A"), wallet("b", "Wallet B")], [
    reward("r1", "a", "2025-03-01", 2, 50),
    trade("b1", "b", "2025-01-10", 2, -200),
    move("m1", "b", "2025-04-01", -2),
    reward("r2", "a", "2025-04-01", 2, null),
  ]);
  const ls = await lines(ctx);
  const income = ls.get("so-crypto-rewards");
  assert.equal(income?.provenance, "WITHHELD");
  assert.match(reason(income), /XTC reward of 2 units on 2025-04-01 in Wallet A: the Source gave no value for it on the day it arrived/);
});

test("a reward in a currency with no rate withholds the income line, naming the rate", async () => {
  const ctx = await reader();
  await load(ctx, [wallet("a", "Wallet A")], [reward("r1", "a", "2025-03-01", 2, 50, "XQQ")]);
  assert.match(reason((await lines(ctx)).get("so-crypto-rewards")), /no exchange rate for XQQ on 2025-03-01/);
});
