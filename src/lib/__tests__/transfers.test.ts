import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { findTransfers, netTransfers } from "@/lib/transfers";
import { reapplyRules } from "@/lib/rules";
import { mergedPeriods } from "@/db/rollup";

/* ---------------------------------------------------------------------------
   Cross-account transfer matching.

   The two failure directions are NOT symmetric, and that asymmetry is the
   whole design:

     MISSING a transfer double-counts. Annoying, visible, recoverable.
     INVENTING one DELETES REAL SPENDING. It makes the savings rate look
     better, so nobody goes looking for it.

   The tests are therefore weighted towards the false positives — every case
   below where a pair must be LEFT ALONE came from real data.

   khipu-private#149 MOVED THE FIXTURES ONTO THE PORT. This file was carved out of khipu-private#146/#147's
   scope for exactly one reason — `ingest`'s final act is `netTransfers`, so
   while this file's OWN fixtures still drove `scope.db` the whole importer
   threw under `DATABASE_ADAPTER=postgres`, which `src/lib/transfers.ts` §
   header records. `findTransfers` and `netTransfers` themselves have been on
   `scope.store` since that batch; the only thing left here was the setup —
   users, accounts and transactions — and the handful of `db.select`s that read
   a transaction back afterwards to check `is_internal` and `categoryId`. Both
   go through `scope.store.accounts`, `scope.store.transactions` and
   `scope.store.rules` below, which are the same aggregates the code under test
   already reads and writes. Not one assertion changed.
--------------------------------------------------------------------------- */

const USER = "77777777-7777-4777-8777-777777777777";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "transfers@example.invalid", name: "Ada Lovelace" });

async function account(name: string, institution: string, kind = "checking") {
  return (await scope.store.accounts.create({
    sourceKey: `xfer-${institution}-${name}`, name, institution, kind,
  })).id;
}

const bank = await account("Girokonto", "ing");
const card = await account("American Express", "amex", "credit");
// A brokerage, and typed as one. It was "checking" here at first, which meant
// the suite asserted that a broker top-up is fully internal and passed for
// entirely the wrong reason.
const broker = await account("Broker cash", "traderepublic", "brokerage");

let seq = 0;
async function tx(accountId: string, date: string, amount: number, text: string, opts: {
  internal?: boolean; manual?: boolean;
} = {}) {
  return (await scope.store.transactions.create({
    accountId, date, amount, currency: "EUR",
    description: text, counterparty: text, externalId: `xf-${seq++}`,
    isInternal: opts.internal ?? false, manualCategory: opts.manual ?? false,
  })).id;
}

/* --- the pairs that MUST be netted --- */

const cardOut = await tx(bank, "2026-03-12", -1247.48, "AMERICAN EXPRESS EUROPE S.A. (Germany branch)");
const cardIn = await tx(card, "2026-03-12", 1247.48, "ZAHLUNG/UEBERWEISUNG ERHALTEN BESTEN DANK", { internal: true });

const ownOut = await tx(bank, "2026-03-31", -3000, "Ada Lovelace");
const ownIn = await tx(broker, "2026-03-31", 3000, "Ada Lovelace savings");

const namedOut = await tx(bank, "2026-04-30", -1000, "Trade Republic");
const namedIn = await tx(broker, "2026-05-01", 1000, "CUSTOMER_INPAYMENT Top up");

/* --- the pairs that MUST NOT be netted --- */

// A tip that coincidentally equals a broker credit. Real case from the data. The
// credit is worded neutrally here: a broker's own "Interest payment" is no longer a
// candidate at all (`transfers-guards.test.ts`), and this case is about a pair that
// IS a candidate and is reported without being netted.
await tx(bank, "2026-06-06", -9.50, "CAFE EXAMPLE TIP");
await tx(broker, "2026-06-11", 9.50, "Incoming credit");

// An insurance premium and an unrelated refund from the same insurer.
await tx(bank, "2026-02-16", -120.00, "Beispiel Versicherung AG");
await tx(broker, "2026-02-18", 120.00, "Beispiel Versicherung AG refund");

// Ambiguous: one outflow, two possible partners.
await tx(bank, "2026-05-05", -99, "Something");
await tx(broker, "2026-05-05", 99, "Ada Lovelace");
await tx(card, "2026-05-06", 99, "Ada Lovelace");

// The user has already ruled on this one.
const decidedOut = await tx(bank, "2026-07-01", -777, "Ada Lovelace", { manual: true });
const decidedIn = await tx(broker, "2026-07-01", 777, "Ada Lovelace");
const decidedBefore = (await scope.store.transactions.find(decidedOut))!;

const ids = (n: { outId: number; inId: number }) => [n.outId, n.inId];

test("a card settlement is matched to the bank debit that paid it", async () => {
  const found = (await findTransfers(scope)).netted.find((p) => p.outId === cardOut);
  assert.ok(found, "the Amex settlement was not matched — it double counts");
  assert.deepEqual((await ids(found!)), [cardOut, cardIn]);
});

test("a transfer between the user's own banks is matched by their name", async () => {
  const found = (await findTransfers(scope)).netted.find((p) => p.outId === ownOut);
  assert.ok(found, "an own-name transfer was not matched");
  assert.deepEqual((await ids(found!)), [ownOut, ownIn]);
  assert.match(found!.reason, /account holder/);
});

test("a payment naming the destination institution is matched", async () => {
  const found = (await findTransfers(scope)).netted.find((p) => p.outId === namedOut);
  assert.ok(found, "a payment labelled 'Trade Republic' was not matched");
  assert.deepEqual((await ids(found!)), [namedOut, namedIn]);
});

test("a coincidence of amount and date is NOT netted", async () => {
  // €9.50 spent on a tip, €9.50 of interest five days later. Netting these
  // would delete a real expense AND a real credit.
  const r = (await findTransfers(scope));
  assert.ok(
    !r.netted.some((p) => Math.abs(p.amount - 9.50) < 0.001),
    "a café tip was netted against a broker credit",
  );
  assert.ok(
    r.unconfirmed.some((p) => Math.abs(p.amount - 9.50) < 0.001),
    "the coincidence should still be reported so a human can look",
  );
});

test("a premium and a refund from the same company are NOT netted", async () => {
  const r = (await findTransfers(scope));
  assert.ok(
    !r.netted.some((p) => Math.abs(p.amount - 120.00) < 0.001),
    "an insurance premium was erased against an unrelated refund",
  );
});

test("an ambiguous match is refused rather than guessed", async () => {
  const r = (await findTransfers(scope));
  assert.ok(
    ![...r.netted, ...r.unconfirmed].some((p) => Math.abs(p.amount - 99) < 0.001),
    "one outflow with two candidate partners was matched to one of them",
  );
});

test("a manually categorised row still pairs, and is never written", async () => {
  /* It pairs: what the person decided is the row's category, and its partner is
     still the other half of a transfer. Skipping it left the partner unpaired, and
     once flags were rebuilt on every run that cleared the partner's flag. */
  const r = (await findTransfers(scope));
  assert.ok(
    r.netted.some((p) => p.outId === decidedOut),
    "the partner of a hand-categorised leg was not netted",
  );
  // That the row itself is never written is asserted after the first real run, below.
});

test("netting is idempotent and reports only what actually changed", async () => {
  const first = (await netTransfers(scope));
  assert.ok(first.changed >= 3, `expected at least the three real pairs, got ${first.changed}`);

  const second = (await netTransfers(scope));
  assert.equal(second.changed, 0, "a second run flagged rows again");
  assert.equal(second.netted.length, first.netted.length, "the pairs themselves should still be reported");
  assert.ok(second.netted.every((p) => p.alreadyNetted));
});

test("netting never writes a hand-categorised leg, and nets its partner", async () => {
  const after = (await scope.store.transactions.find(decidedOut))!;
  assert.deepEqual(
    [after.isInternal, after.internalReason, after.transferPeerAccountId, after.categoryId],
    [decidedBefore.isInternal, decidedBefore.internalReason, decidedBefore.transferPeerAccountId, decidedBefore.categoryId],
    "a human decision was overridden",
  );
  assert.ok((await scope.store.transactions.find(decidedIn))!.isInternal, "the partner was not netted");
});

test("both halves end up internal, and carry no category", async () => {
  (await netTransfers(scope));
  // The card settlement only. The broker pairs are asymmetric on purpose and
  // are asserted separately below.
  for (const id of [cardOut, cardIn]) {
    const row = (await scope.store.transactions.find(id))!;
    assert.equal(row.isInternal, true, `transaction ${id} was left counting as spending or income`);
    assert.equal(row.categoryId, null, "an internal transfer must not sit in a spending category");
  }
  // Into the brokerage: the receiving half is internal, the paying half is not.
  for (const [out, inn] of [[ownOut, ownIn], [namedOut, namedIn]] as const) {
    const o = (await scope.store.transactions.find(out))!;
    const i = (await scope.store.transactions.find(inn))!;
    assert.equal(o.isInternal, false, "a contribution into the broker was netted away");
    assert.equal(i.isInternal, true, "the broker side would read as income");
  }
});

test("money moved into a broker is investment, not merely movement", async () => {
  /* THIS WAS A REGRESSION THE MATCHER ITSELF CAUSED.
     Marking both halves internal left every balance correct and quietly
     collapsed the savings rate: a €1,000 monthly savings plan vanished, and a
     month with €1,750 going into investments reported €250. "Internal" is not
     one question but two, and the answer differs by destination. */
  const owner = "cafecafe-1111-4111-8111-111111111111";
  const sc = scopeFor(owner);
  await sc.store.users.ensure({ email: "invest@example.invalid", name: "Ada Lovelace" });

  const bank = (await sc.store.accounts.create({
    sourceKey: "iv-bank", name: "Current", institution: "ing", kind: "checking",
  })).id;
  const brk = (await sc.store.accounts.create({
    sourceKey: "iv-brk", name: "Broker cash", institution: "traderepublic", kind: "brokerage",
  })).id;
  const other = (await sc.store.accounts.create({
    sourceKey: "iv-oth", name: "Savings", institution: "bunq", kind: "checking",
  })).id;

  let n = 0;
  const tx = async (accountId: string, amount: number, text: string) =>
    (await sc.store.transactions.create({
      accountId, date: "2025-04-30", amount, currency: "EUR",
      description: text, counterparty: text, externalId: `iv-${n++}`,
    })).id;

  const toBroker = await tx(bank, -1000, "Trade Republic");
  const atBroker = await tx(brk, 1000, "Trade Republic top up");
  const toBank = await tx(bank, -900, "Ada Lovelace");
  const atBank = await tx(other, 900, "Ada Lovelace");

  (await netTransfers(sc));

  const get = async (id: number) => (await sc.store.transactions.find(id))!;

  // Into a broker: the outflow is saving and must stay countable.
  assert.equal((await get(toBroker)).isInternal, false, "the savings-plan contribution was netted away");
  assert.equal((await get(atBroker)).isInternal, true, "the broker side would count as €1,000 of income");
  assert.equal((await get(toBroker)).transferPeerAccountId, brk);

  // Between two spending accounts: both halves are just movement.
  assert.equal((await get(toBank)).isInternal, true);
  assert.equal((await get(atBank)).isInternal, true);

  // And it lands in the investment bucket without needing a rule.
  const apr = (await mergedPeriods(sc)).find((p) => p.id === "2025-04")!;
  const invest = apr.lines.filter((l) => l.bucket === "invest");
  assert.equal(Math.round(invest.reduce((a, l) => a + l.amount, 0)), 1000);
  assert.match(invest[0]!.category, /Broker cash/);
});

test("a broker's CASH account is still the broker, even typed as checking", async () => {
  /* THE FULLER SHAPE OF THE BUG ABOVE, which the test above did not catch.
   *
   * That test types the broker cash account `kind: "brokerage"`, and passed
   * for years. But Trade Republic's funding account is imported as
   * `kind: "checking"` — correctly, because cash sitting at a broker is cash.
   * So a reader with a broker funding account takes the other branch: say €1,000
   * a month of deliberate saving matched as a transfer, found a "checking" destination, and was netted away
   * as mere movement. Six months of it, €6,000, would be gone from cashflow, with the
   * investment bucket reporting half of what it should.
   *
   * Kind cannot answer this. The institution can. */
  const owner = "beadbead-2222-4222-8222-222222222222";
  const sc = scopeFor(owner);
  await sc.store.users.ensure({ email: "brokercash@example.invalid", name: "Ada Lovelace" });

  const bank = (await sc.store.accounts.create({
    sourceKey: "bc-bank", name: "Main", institution: "bunq", kind: "checking",
  })).id;
  // Exactly what the Trade Republic adapter produces: kind "checking".
  const brokerCash = (await sc.store.accounts.create({
    sourceKey: "bc-trc", name: "Trade Republic cash", institution: "traderepublic", kind: "checking",
  })).id;

  let n = 0;
  const tx = async (accountId: string, amount: number, text: string) =>
    (await sc.store.transactions.create({
      accountId, date: "2025-06-30", amount, currency: "EUR",
      description: text, counterparty: text, externalId: `bc-${n++}`,
    })).id;

  const out = await tx(bank, -1000, "Trade Republic");
  const inn = await tx(brokerCash, 1000, "Trade Republic top up");

  const report = (await findTransfers(sc));
  const pair = report.netted.find((p) => p.outId === out);
  assert.ok(pair, "the top-up was not matched to the money arriving at the broker");
  assert.equal(pair.toInvestment, true,
    "a broker cash account was treated as an ordinary current account");

  (await netTransfers(sc));

  const outRow = (await sc.store.transactions.find(out))!;
  const innRow = (await sc.store.transactions.find(inn))!;
  assert.equal(outRow.isInternal, false,
    "the money leaving for the broker was netted away — this is the €1,000 that vanished");
  assert.equal(innRow.isInternal, true, "the arrival at the broker must not count as income");
});

test("un-netting a broker top-up re-categorises it, instead of dumping it in Uncategorised", async () => {
  /* THE OTHER HALF OF THE SAME BUG.
   *
   * Making the outflow countable again is only useful if it lands in the
   * investment bucket. Internal rows are forced to categoryId = null, so a row
   * coming BACK from internal returns with no category and reads as
   * unexplained spending — the €1,000 reappears in cashflow, in the wrong
   * place, which is arguably worse than it being missing.
   *
   * A "Trade Republic" rule was sitting in the live database matching nothing
   * at all, for exactly this reason: the rows it wanted had been blanked. */
  const owner = "d0d0d0d0-3333-4333-8333-333333333333";
  const sc = scopeFor(owner);
  await sc.store.users.ensure({ email: "recat@example.invalid", name: "Ada Lovelace" });

  const invest = (await sc.store.categories.create({
    name: "Trade Republic plan", slug: "tr-plan", bucket: "invest", sortOrder: 1,
  })).id;
  await sc.store.rules.create({
    pattern: "Trade Republic", matchField: "description",
    categoryId: invest, priority: 10,
  });
  /* The rule that actually blocked this in the live database: it exists to
     stop broker trades ("Buy", "Kauf", "Sparplan") counting as spending, and
     `trade\b` also matches "Trade Republic". Priority 1 beats the rule above,
     it assigns no category, and applyRules stops at the first match — so the
     row stayed uncategorised. Whether this row is internal is already settled
     by then, so a marks-internal rule must not get to end the search. */
  await sc.store.rules.create({
    pattern: "/^(buy|kauf|sell|verkauf|sparplan|trade)\\b/i",
    matchField: "description", marksInternal: true, priority: 1,
  });

  const bank = (await sc.store.accounts.create({
    sourceKey: "rc-bank", name: "Main", institution: "bunq", kind: "checking",
  })).id;
  const brokerCash = (await sc.store.accounts.create({
    sourceKey: "rc-trc", name: "TR cash", institution: "traderepublic", kind: "checking",
  })).id;

  // The row starts where the live data was: netted away under the old rule,
  // and therefore stripped of any category.
  const out = (await sc.store.transactions.create({
    accountId: bank, date: "2025-06-30", amount: -1000, currency: "EUR",
    description: "Trade Republic a67c2793", counterparty: "Trade Republic",
    externalId: "rc-0", isInternal: true, categoryId: null,
  })).id;
  await sc.store.transactions.create({
    accountId: brokerCash, date: "2025-07-01", amount: 1000, currency: "EUR",
    description: "CUSTOMER_INPAYMENT — Direct Debit Top up", counterparty: "Trade Republic",
    externalId: "rc-1", isInternal: true,
  });

  (await netTransfers(sc));

  const row = (await sc.store.transactions.find(out))!;
  assert.equal(row.isInternal, false, "the top-up is still netted away");
  assert.equal(row.categoryId, invest,
    "the top-up came back uncategorised — it reads as spending, not investment");
});

test("re-categorising never overrides a category the user chose by hand", async () => {
  const owner = "e1e1e1e1-4444-4444-8444-444444444444";
  const sc = scopeFor(owner);
  await sc.store.users.ensure({ email: "manualcat@example.invalid", name: "Ada Lovelace" });

  const ruleCat = (await sc.store.categories.create({
    name: "Broker plan", slug: "broker-plan", bucket: "invest", sortOrder: 1,
  })).id;
  const chosen = (await sc.store.categories.create({
    name: "Something the user picked", slug: "user-picked", bucket: "invest", sortOrder: 2,
  })).id;
  await sc.store.rules.create({
    pattern: "Trade Republic", matchField: "description",
    categoryId: ruleCat, priority: 10,
  });

  const bank = (await sc.store.accounts.create({
    sourceKey: "mc-bank", name: "Main", institution: "bunq", kind: "checking",
  })).id;
  const brokerCash = (await sc.store.accounts.create({
    sourceKey: "mc-trc", name: "TR cash", institution: "traderepublic", kind: "checking",
  })).id;

  const out = (await sc.store.transactions.create({
    accountId: bank, date: "2025-06-30", amount: -1000, currency: "EUR",
    description: "Trade Republic a67c2793", counterparty: "Trade Republic",
    externalId: "mc-0", isInternal: false, categoryId: chosen,
  })).id;
  await sc.store.transactions.create({
    accountId: brokerCash, date: "2025-07-01", amount: 1000, currency: "EUR",
    description: "CUSTOMER_INPAYMENT", counterparty: "Trade Republic",
    externalId: "mc-1", isInternal: false,
  });

  (await netTransfers(sc));

  const row = (await sc.store.transactions.find(out))!;
  assert.equal(row.categoryId, chosen, "a rule overwrote a category the user had chosen");
});

test("re-running the rules does not undo a corroborated transfer", async () => {
  /* FOUND IN TESTING, and it would have hit the next time any rule was
     created in the UI: nine months of a €1,000 savings-plan transfer, already
     matched to the arrival at the broker and categorised as investment, were
     set back to internal and stripped of their category.
     
     The culprit is the top-priority marks-internal rule that stops broker
     trades counting as spending — `^(buy|kauf|…|trade)\b` also matches "Trade
     Republic a67c…". Re-applying rules re-asked a question that had already
     been answered from both sides of the pair, and got it wrong. */
  const owner = "f1f1f1f1-5555-4555-8555-555555555555";
  const sc = scopeFor(owner);
  await sc.store.users.ensure({ email: "reapply@example.invalid" });

  const invest = (await sc.store.categories.create({
    name: "Broker plan", slug: "re-plan", bucket: "invest", sortOrder: 1,
  })).id;
  await sc.store.rules.create({
    pattern: "Trade Republic", matchField: "description",
    categoryId: invest, priority: 10,
  });
  await sc.store.rules.create({
    pattern: "/^(buy|kauf|sell|verkauf|sparplan|trade)\\b/i",
    matchField: "description", marksInternal: true, priority: 1,
  });

  const bank = (await sc.store.accounts.create({
    sourceKey: "re-bank", name: "Main", institution: "bunq", kind: "checking",
  })).id;
  const brokerCash = (await sc.store.accounts.create({
    sourceKey: "re-trc", name: "TR cash", institution: "traderepublic", kind: "checking",
  })).id;

  const out = (await sc.store.transactions.create({
    accountId: bank, date: "2025-06-30", amount: -1000, currency: "EUR",
    description: "Trade Republic a67c2793", counterparty: "Trade Republic",
    externalId: "re-0", isInternal: true,
  })).id;
  await sc.store.transactions.create({
    accountId: brokerCash, date: "2025-07-01", amount: 1000, currency: "EUR",
    description: "CUSTOMER_INPAYMENT", counterparty: "Trade Republic",
    externalId: "re-1", isInternal: true,
  });

  (await netTransfers(sc));
  const netted = (await sc.store.transactions.find(out))!;
  assert.equal(netted.isInternal, false);
  assert.equal(netted.categoryId, invest);

  // Creating any unrelated rule triggers this — it re-runs everything.
  (await reapplyRules(sc));

  const after = (await sc.store.transactions.find(out))!;
  assert.equal(after.categoryId, invest,
    "re-applying the rules stripped the category from a corroborated transfer");
  assert.equal(after.isInternal, false,
    "the outflow was netted away again, removing it from the investment bucket");
});

test("an unruled top-up into a broker is investment everywhere, not uncategorised anywhere", async () => {
  /* FOUND IN TESTING, ON THE FIRST KRAKEN DEPOSIT. The pair was netted: the
     exchange's side internal, the bank's debit left countable with Kraken as
     its peer, and no rule to give it a category because nobody had written
     one. Cashflow read that as saving — `monthly-spend.sql` files a peerless-
     category outflow into a brokerage as "Into <broker>" — while Insights,
     the transactions tab and the AI tail all read the same row as
     uncategorised SPENDING, because each asked only `category_id is null`.
     One row, two answers, and the wrong one was the loud one. */
  const owner = "e1e1e1e1-4444-4444-8444-444444444444";
  const sc = scopeFor(owner);
  await sc.store.users.ensure({ email: "fund@example.invalid", name: "Ada Lovelace" });

  const bank = (await sc.store.accounts.create({
    sourceKey: "fd-bank", name: "Current", institution: "ing", kind: "checking",
  })).id;
  const exchange = (await sc.store.accounts.create({
    sourceKey: "fd-krk", name: "Kraken EUR", institution: "kraken", kind: "brokerage",
  })).id;

  const out = (await sc.store.transactions.create({
    accountId: bank, date: "2025-09-26", amount: -1000, currency: "EUR",
    description: "Payward Ltd", counterparty: "Payward Ltd", externalId: "fd-0",
  })).id;
  await sc.store.transactions.create({
    accountId: exchange, date: "2025-09-29", amount: 1000, currency: "EUR",
    description: "Deposit to Kraken", counterparty: "Kraken", externalId: "fd-1",
    isInternal: true,
  });
  // A genuinely unfiled purchase, so "zero" below cannot mean "counts nothing".
  await sc.store.transactions.create({
    accountId: bank, date: "2025-09-27", amount: -42, currency: "EUR",
    description: "Corner shop", counterparty: "Corner shop", externalId: "fd-2",
  });

  await netTransfers(sc);
  const row = (await sc.store.transactions.find(out))!;
  assert.equal(row.transferPeerAccountId, exchange, "precondition: the pair was netted");
  assert.equal(row.isInternal, false);
  assert.equal(row.categoryId, null);

  const spend = await sc.store.reports.uncategorisedSpend([]);
  assert.equal(spend.uncategorised, 1, "Insights counts a broker top-up as unfiled spending");
  assert.equal(spend.uncategorisedAmount, 42);

  assert.equal((await sc.store.reports.transactionViewCounts()).uncategorised, 1,
    "the Uncategorised tab counts the top-up");
  const query = {
    view: "uncategorised", q: null, categoryId: null, accountId: null,
    from: null, to: null, direction: null, kind: null, bucket: null,
  } as const;
  const page = await sc.store.reports.transactionPage(query, 50, 0);
  assert.deepEqual(page.map((t) => t.description), ["Corner shop"]);
  const none = await sc.store.reports.transactionPage({ ...query, view: "all", categoryId: "none" }, 50, 0);
  assert.deepEqual(none.map((t) => t.description), ["Corner shop"]);
  const matches = await sc.store.reports.transactionMatches(query);
  assert.equal(matches.reduce((a, m) => a + m.transactions, 0), 1, "the tab's count and its rows disagree");

  assert.deepEqual(
    (await sc.store.reports.uncategorisedTransactions()).map((t) => t.description), ["Corner shop"],
    "the AI is asked to propose a category for money already filed as saving",
  );

  // And cashflow, which was right all along, still is.
  const sep = (await mergedPeriods(sc)).find((p) => p.id === "2025-09")!;
  assert.equal(sep.lines.find((l) => l.bucket === "invest")?.amount, 1000);
});
