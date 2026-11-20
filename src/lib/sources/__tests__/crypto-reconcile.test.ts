import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcileCrypto, type Candidate, type CryptoTrade } from "../crypto/reconcile";

/* ---------------------------------------------------------------------------
   Which rows enrich, which create, and which are refused.

   THE MONEY IS ALREADY IN THE APP, and that is the whole reason this function
   exists. A crypto purchase reaches the bunq payment feed as an ordinary
   outflow with the coin's name as its counterparty — €500 out, counted, and
   counted as SPENDING when it bought an asset. The export does not contribute
   that transaction. It contributes the three things the bank feed lacks: which
   coin, how much of it, at what price.

   Get it wrong and nothing throws. A doubled debit, a quantity on the wrong
   day's transaction, a row silently dropped — every failure here is a
   believable number. So the decisions are made by arrays in and decisions out,
   with no database, no clock and no network, and they are asserted one at a
   time.

   THE MATCH RULE, agreed before this was written: an outflow on exactly the
   row's date whose absolute amount equals the Source Amount, in the same
   currency. Two candidates refuse rather than guess, because attaching to the
   wrong one is invisible afterwards. A late settlement therefore creates a
   second transaction instead — a visible duplicate beats a silent
   mis-attachment.

   ONE KIND OF ROW HAS EVER BEEN OBSERVED. The real export contained a single
   BUY. Everything else — including SELL, whose source and target columns
   plainly mean something different — is refused and named rather than guessed,
   because a presumed layout produces a wrong quantity rather than an error.
--------------------------------------------------------------------------- */

/** An invented row in the shape of a real export. */
const BUY: CryptoTrade = {
  date: "2025-08-14", kind: "BUY",
  sourceAmount: 500, sourceUnit: "EUR",
  targetAmount: 0.00456422, targetUnit: "BTC",
  targetPrice: 109000.00, targetPriceUnit: "EUR",
  fee: 2.5, feeUnit: "EUR",
};

/** The bank transaction that already represents it. Also invented. */
const BANK: Candidate = {
  id: 4217, date: "2025-08-14", amount: -500, currency: "EUR",
};

const only = <T>(xs: T[]) => { assert.equal(xs.length, 1); return xs[0]!; };

test("A PURCHASE ENRICHES THE DEBIT THAT IS ALREADY THERE, rather than adding a second one", () => {
  /* The criterion this ticket exists for. One transaction, one debit, now
     carrying the coin, the signed quantity and the price per unit. */
  const d = only(reconcileCrypto([BUY], [BANK]));
  assert.equal(d.action, "enrich");
  if (d.action !== "enrich") return;

  assert.equal(d.transactionId, 4217, "attached to a different transaction than the one that paid");
  assert.equal(d.facts.securityId, "coin:BTC");
  assert.equal(d.facts.quantity, 0.00456422, "a buy is a positive quantity");
  assert.equal(d.facts.pricePerShare, 109000.00);
});

test("THE FEE IS INSIDE THE AMOUNT, and the price recorded is the clean one", () => {
  /* The relationship that makes the cost basis right, and nothing else in the
     system asserts it. The gross debit is €500; the execution price is
     €109,000.00; the difference is the €2.50 fee.

     THE DIRTY PRICE IS THE TRAP. 500 / 0.00456422 is €109,547.74 — a plausible
     BTC price, 0.50% high, and using it would understate every future gain by
     the fee for as long as the position is held. Asserted as the arithmetic
     rather than a literal, and to a tenth of a cent because the export rounds
     its stated price to cents. */
  const d = only(reconcileCrypto([BUY], [BANK]));
  if (d.action !== "enrich") return assert.fail("expected an enrich");
  const { quantity, pricePerShare, amount, fee } = d.facts;

  assert.ok(Math.abs(Math.abs(amount) - (quantity * pricePerShare + fee)) < 0.005,
    `gross ${amount} is not quantity x price (${quantity * pricePerShare}) plus fee ${fee}`);
  assert.equal(amount, -500, "the amount recorded must be the gross debit");
  assert.notEqual(pricePerShare, Math.abs(amount) / quantity,
    "the DIRTY price was recorded — the fee is now inside the cost basis for ever");
});

test("A ROW MATCHING TWO CANDIDATES IS REFUSED, because the wrong choice is invisible afterwards", () => {
  /* MUTATION GUARD. Pick either one and this goes green while the app quietly
     attaches a quantity to somebody's rent. */
  const twin: Candidate = { ...BANK, id: 99 };
  const d = only(reconcileCrypto([BUY], [BANK, twin]));
  assert.equal(d.action, "refuse");
  if (d.action !== "refuse") return;
  /* `/2/` would have matched every 2025 date in the message, so the alternation
     was carrying almost no weight — the ids were doing all the work. */
  assert.match(d.reason, /\b2 transactions\b|more than one|ambiguous/i,
    `unhelpful reason: ${d.reason}`);
  assert.match(d.reason, /4217/, "a refusal that does not name the candidates cannot be acted on");
  assert.match(d.reason, /\b99\b/);
});

test("TWO ROWS CANNOT CLAIM ONE DEBIT, however many candidates each of them sees", () => {
  /* THE MIRROR OF THE AMBIGUOUS-MATCH RULE, and the harder half to see. That
     rule looks from the row outward: one row, two candidates, refuse. This is
     one candidate, two rows — and each row, asked on its own, sees exactly one
     match and is perfectly entitled to it.

     Both then enrich transaction 4217. A transaction carries one security, one
     quantity, one price, so the write path silently drops or overwrites the
     second coin. Nothing errors and the position is short by a whole trade.

     Refused symmetrically rather than assigned in file order. Order would
     decide which coin got the real debit and which got an invented one — and
     with two different coins bought for the same amount on the same day, that
     is a mis-attachment nothing afterwards can show. */
  const ds = reconcileCrypto([BUY, { ...BUY }], [BANK]);
  assert.equal(ds.length, 2);
  for (const d of ds) {
    assert.equal(d.action, "refuse", "two rows were allowed to enrich the same transaction");
    if (d.action === "refuse") assert.match(d.reason, /4217/, `unactionable reason: ${d.reason}`);
  }
});

test("but two rows and two matching debits is not that case", () => {
  // Genuinely ambiguous in the other direction, and already refused by the
  // one-row-two-candidates rule. Pinned so the fix above cannot change it.
  const ds = reconcileCrypto([BUY, { ...BUY }], [BANK, { ...BANK, id: 99 }]);
  for (const d of ds) assert.equal(d.action, "refuse");
});

test("and two rows with NO debit are still two creates", () => {
  const ds = reconcileCrypto([BUY, { ...BUY }], []);
  for (const d of ds) assert.equal(d.action, "create");
});

test("A ROW MATCHING NOTHING STILL IMPORTS, so crypto bought before the bank history is not lost", () => {
  const d = only(reconcileCrypto([BUY], []));
  assert.equal(d.action, "create");
  if (d.action !== "create") return;
  assert.equal(d.facts.securityId, "coin:BTC");
  assert.equal(d.facts.amount, -500, "the created debit is the gross amount");
  assert.ok(d.externalId.length > 0);
});

test("THE IDENTIFIER COMES FROM THE ROW'S CONTENT, never from where it sits in the file", () => {
  /* MUTATION GUARD, and the reason is a re-export. Ask bunq for a different
     date range and every row shifts index; an index-derived id would then
     describe a different trade, and re-importing would duplicate the entire
     history rather than recognise it. */
  const earlier: CryptoTrade = { ...BUY, date: "2025-09-01", targetAmount: 0.01, sourceAmount: 900 };

  const alone = only(reconcileCrypto([BUY], []));
  const shifted = reconcileCrypto([earlier, BUY], []);
  if (alone.action !== "create") return assert.fail("expected a create");
  const second = shifted[1]!;
  if (second.action !== "create") return assert.fail("expected a create");

  assert.equal(second.externalId, alone.externalId,
    "the same trade got a different id for having moved down the file");
  // And two different trades are not the same row.
  const first = shifted[0]!;
  if (first.action !== "create") return assert.fail("expected a create");
  assert.notEqual(first.externalId, second.externalId);
});

test("TWO IDENTICAL TRADES IN ONE DAY ARE TWO TRADES, not one overwriting the other", () => {
  /* The export carries no row id, so two identical buys are indistinguishable
     by content alone — and an id derived from content alone would collide,
     upsert, and lose one of them. Distinguished by which occurrence of that
     exact content it is, which is stable across a re-export in a way a file
     position is not. */
  const ds = reconcileCrypto([BUY, { ...BUY }], []);
  assert.equal(ds.length, 2);
  const [a, b] = ds;
  if (a!.action !== "create" || b!.action !== "create") return assert.fail("expected creates");
  assert.notEqual(a!.externalId, b!.externalId, "the second identical trade would overwrite the first");
});

test("AN UNRECOGNISED KIND IS REFUSED AND NAMED, and the rest of the file still decides", () => {
  /* MUTATION GUARD. Only BUY has ever been seen. A SELL's source and target
     columns plainly mean something different — the coin leaves and the euros
     arrive — and guessing that layout produces a wrong quantity with the right
     shape, which is the failure this whole design is arranged against. */
  const sell: CryptoTrade = { ...BUY, kind: "SELL" };
  const swap: CryptoTrade = { ...BUY, kind: "SWAP" };
  const ds = reconcileCrypto([sell, BUY, swap], [BANK]);

  assert.equal(ds[0]!.action, "refuse");
  assert.equal(ds[2]!.action, "refuse");
  if (ds[0]!.action === "refuse") assert.match(ds[0]!.reason, /SELL/, "the refusal must name the kind");
  if (ds[2]!.action === "refuse") assert.match(ds[2]!.reason, /SWAP/);
  assert.equal(ds[1]!.action, "enrich", "one bad row stopped the good ones importing");
});

test("A COIN THAT ARRIVED WITHOUT BEING BOUGHT IS REFUSED AND NAMED, until a bunq one is seen", () => {
  /* THE SAFETY NET khipu-private#31 REQUIRES WHERE ITS SHAPE IS UNKNOWN, asserted rather
     than inferred from the general rule above. khipu-private#31 now reads Kraken's rewards,
     whose shape was observed; bunq's never has been — the export on disk
     contains a single BUY — so what must hold for it is that such a row is
     REFUSED AND NAMED rather than silently dropped or, far worse, read with the
     purchase layout.

     Reading a reward with BUY's rules is the specific disaster: a reward has no
     source amount, so the gross debit would be zero, and the lot would land at
     a zero cost basis. That reads as pure gain for ever and never
     self-corrects — which is why `buildLots` refuses a zero-cost acquisition
     too. Two independent refusals for one mistake, deliberately.

     The kinds below are GUESSES AT NAMES, and that is the point: whichever one
     bunq actually uses, it is not "BUY", so it is refused. The test does not
     depend on having guessed right. */
  for (const kind of ["STAKING", "STAKING_REWARD", "REWARD", "REFERRAL", "AIRDROP", "INTEREST"]) {
    const reward: CryptoTrade = { ...BUY, kind, sourceAmount: 0, fee: 0 };
    const [d] = reconcileCrypto([reward], [BANK]);
    assert.equal(d!.action, "refuse", `${kind} was not refused`);
    if (d!.action === "refuse") {
      assert.match(d!.reason, new RegExp(kind), "the refusal must name the kind it saw");
    }
  }
});

test("A ROW PRICED IN ANOTHER CURRENCY IS REFUSED, rather than a dollar added to a euro", () => {
  /* The arithmetic that proves the fee is inside the amount only holds when the
     three figures are in one currency. They were, in the observed row. If they
     are ever not, the relationship is unverifiable and the cost basis would be
     a currency bet nobody asked for. */
  for (const mixed of [
    { ...BUY, targetPriceUnit: "USD" },
    // The fee half was unguarded by any test: deleting it from the condition
    // left every assertion green, and a fee in another currency makes the
    // gross-equals-quantity-times-price-plus-fee identity unverifiable.
    { ...BUY, feeUnit: "USD" },
  ]) {
    const d = only(reconcileCrypto([mixed], [BANK]));
    assert.equal(d.action, "refuse", `${JSON.stringify(mixed)} was accepted`);
    if (d.action === "refuse") assert.match(d.reason, /currenc/i);
  }
});

test("a candidate that is money IN is not a purchase, whatever it is worth", () => {
  // An €500 credit on the same day is not the debit that bought the coin.
  const inflow: Candidate = { ...BANK, amount: 500 };
  assert.equal(only(reconcileCrypto([BUY], [inflow])).action, "create");
});

test("a candidate on another date, or for another amount, is not a candidate", () => {
  assert.equal(only(reconcileCrypto([BUY], [{ ...BANK, date: "2025-10-10" }])).action, "create");
  assert.equal(only(reconcileCrypto([BUY], [{ ...BANK, amount: -500.01 }])).action, "create");
  assert.equal(only(reconcileCrypto([BUY], [{ ...BANK, currency: "USD" }])).action, "create");
});

test("THE LAST BIT OF A FLOAT IS NOT A DIFFERENT AMOUNT, or the debit gets written twice", () => {
  /* The export's figure is parsed from text; the bank's is a SQLite REAL that
     may have been arrived at by arithmetic. Compared with `===`, two routes to
     the same cent can disagree in the last bit — and the row then CREATES a
     transaction beside the one it should have enriched, which is exactly the
     double count this feature exists to prevent. */
  const drifted: Candidate = { ...BANK, amount: -(500 + Number.EPSILON * 400) };
  assert.notEqual(drifted.amount, -500, "the fixture is not actually drifted");
  assert.equal(only(reconcileCrypto([BUY], [drifted])).action, "enrich");

  // And a cent really is a different amount — the tolerance is not a licence.
  assert.equal(only(reconcileCrypto([BUY], [{ ...BANK, amount: -500.01 }])).action, "create");
});

test("A TRADE'S IDENTIFIER CANNOT DEPEND ON WHAT ELSE IS IN THE FILE", () => {
  /* The collision that hides behind the occurrence suffix, and the reason the
     first version of this test was vacuous: two DIFFERENT trades whose content
     renders to the same text are not caught by comparing their ids to each
     other, because the suffix pulls them apart. `toFixed(12)` renders anything
     below 5e-13 as "0.", so two dust trades collide, and the second is then
     identified as "the second row that says 0." — which is a fact about the
     file, not about the trade.

     Re-export without the first one and the second becomes the first. Its id
     changes, the importer does not recognise it, and the trade is duplicated:
     precisely the re-export failure the content rule exists to prevent.

     Asserted as stability rather than distinctness, which is the property that
     actually matters. */
  const a: CryptoTrade = { ...BUY, targetAmount: 1e-13 };
  const b: CryptoTrade = { ...BUY, targetAmount: 2e-13 };

  const together = reconcileCrypto([a, b], [])[1]!;
  const alone = reconcileCrypto([b], [])[0]!;
  if (together.action !== "create" || alone.action !== "create") return assert.fail("expected creates");

  assert.equal(together.externalId, alone.externalId,
    "the same trade got a different id because another row was dropped from the export");
});

test("RE-RUNNING THE SAME INPUT PRODUCES THE SAME DECISIONS, so a second import changes nothing", () => {
  const a = reconcileCrypto([BUY], [BANK]);
  const b = reconcileCrypto([BUY], [BANK]);
  assert.deepEqual(a, b);
});

test("the inputs are not touched", () => {
  const trades = [BUY], candidates = [BANK];
  const before = JSON.stringify({ trades, candidates });
  reconcileCrypto(trades, candidates);
  assert.equal(JSON.stringify({ trades, candidates }), before);
});
