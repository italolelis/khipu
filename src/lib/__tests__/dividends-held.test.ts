import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor, type Scope } from "@/lib/scope";
import { analyseDividends } from "@/lib/dividends";
import { isinSuccessors } from "@/lib/isin-change";
import { ISIN_CHANGE_IN, ISIN_CHANGE_OUT } from "@/lib/sources/positions";

/* ---------------------------------------------------------------------------
   WHICH PAYERS ARE STILL PAID FOR IS A QUESTION ABOUT INSTRUMENTS, NOT NAMES.

   FOUND IN TESTING. "Is this payer still held" was a two-way substring test
   between the payer's name and every holding's name, so a holding with a
   one-letter name matched every payer containing that letter. Payers that had
   been sold were projected anyway,
   and sat under a page that said "Sold positions are excluded".

   The match is by the instrument: the dividend row carries the `security_id`
   the trade rows carry, which is the same key a holding is filed under.

   AN ISIN CHANGE IS NOT A SALE. The broker books it as 30 shares out of the old
   ISIN and 30 into the new one on the same day, as transfers. The position
   goes on; only its name and identifier changed, and the dividend does not stop.
--------------------------------------------------------------------------- */

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);

async function freshScope(): Promise<{ scope: Scope; account: string }> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `held-${randomUUID()}@example.invalid` });
  const account = (await scope.store.accounts.create({
    sourceKey: "held-broker", name: "Broker", kind: "brokerage", currency: "EUR",
  })).id;
  return { scope, account };
}

let seq = 0;
/** Four monthly payments ending `lastAgo` days ago: a rhythm with a next date. */
async function monthlyPayer(
  scope: Scope, account: string, name: string, securityId: string | undefined, lastAgo = 10,
) {
  for (let i = 3; i >= 0; i--) {
    await scope.store.transactions.create({
      accountId: account, date: ago(lastAgo + i * 30), amount: 10, currency: "EUR",
      description: `Dividend ${name}`, counterparty: name, externalId: `held-${seq++}`,
      ...(securityId ? { securityId } : {}),
    });
  }
}

/** The two legs of an ISIN change as the importer stores them: a label on each. */
async function isinLegs(scope: Scope, account: string, date: string, from: string, to: string, quantity: number) {
  for (const [securityId, signed, label] of [
    [from, -quantity, ISIN_CHANGE_OUT], [to, quantity, ISIN_CHANGE_IN],
  ] as const) {
    await scope.store.transactions.create({
      accountId: account, date, amount: 0, currency: "EUR", description: `${label} — ${securityId}`,
      externalId: `held-${seq++}`, securityId, quantity: signed, movement: "transfer",
    });
  }
}

const payer = (s: Awaited<ReturnType<typeof analyseDividends>>, name: string) => {
  const p = s.payers.find((x) => x.name === name);
  assert.ok(p, `no payer "${name}" in ${JSON.stringify(s.payers.map((x) => x.name))}`);
  return p!;
};

test("A SOLD PAYER IS NOT PROJECTED JUST BECAUSE A COIN IS CALLED 'A'", async () => {
  const { scope, account } = await freshScope();
  await monthlyPayer(scope, account, "Harbor Sold", "US0000000SOLD");
  await monthlyPayer(scope, account, "Held Industries", "US0000000HELD");
  await scope.store.holdings.replace([account], [
    // The coin whose one-letter name matched every payer containing an "a".
    {
      accountId: account, name: "A", isin: null, assetClass: "crypto", symbolHint: "A",
      value: 5, costBasis: 5, shares: 3,
    },
    // Held, and filed under a name that shares nothing with the payer's.
    {
      accountId: account, name: "HELD IND. INC. COM", isin: "US0000000HELD",
      value: 100, costBasis: 100, shares: 4,
    },
  ]);
  const s = await analyseDividends(scope);

  assert.equal(payer(s, "Harbor Sold").open, false);
  assert.equal(payer(s, "Harbor Sold").nextExpected, undefined);
  assert.equal(payer(s, "Held Industries").open, true, "a held instrument matched by ISIN was dropped");
  assert.ok(payer(s, "Held Industries").nextExpected);
  assert.ok(!s.calendar.some((m) => m.items.some((i) => i.payer === "Harbor Sold")),
    "a sold payer is in the forward calendar");
});

test("A PAYER WITH NO INSTRUMENT ON ITS ROWS IS NOT GUESSED HELD", async () => {
  /* No security id and no exact name: nothing says it is held, and a projection
     has to be defended. */
  const { scope, account } = await freshScope();
  await monthlyPayer(scope, account, "Nameless Payer", undefined);
  await scope.store.holdings.replace([account], [{
    accountId: account, name: "Nameless Payer Holdings", isin: "US0000000OTHR",
    value: 100, costBasis: 100, shares: 4,
  }]);
  assert.equal(payer(await analyseDividends(scope), "Nameless Payer").open, false);
});

test("AN ISIN CHANGE CONTINUES THE POSITION: the payer is held and its history is one", async () => {
  const { scope, account } = await freshScope();
  const OLD = "US0000000OLD1", NEW = "US0000000NEW1";
  // Four monthly payments under the old name, and its transfer out and in on the same day.
  await monthlyPayer(scope, account, "Old Name Corp", OLD, 100);
  await isinLegs(scope, account, ago(60), OLD, NEW, 30);
  // One payment under the successor's name, after the change.
  await scope.store.transactions.create({
    accountId: account, date: ago(10), amount: 10, currency: "EUR",
    description: "Dividend New Name Holdings", counterparty: "New Name Holdings",
    externalId: `held-${seq++}`, securityId: NEW,
  });
  await scope.store.holdings.replace([account], [{
    accountId: account, name: "New Name Holdings", isin: NEW, value: 900, costBasis: 900, shares: 30,
  }]);
  const s = await analyseDividends(scope);

  /* One payer, under the successor's name, with every payment — so it has a
     rhythm and is projected, which two half-histories never would be. */
  assert.ok(!s.payers.some((p) => p.name === "Old Name Corp"), "the old name is still a payer of its own");
  const p = payer(s, "New Name Holdings");
  assert.equal(p.open, true);
  assert.equal(p.payments.length, 5);
  assert.notEqual(p.cadence, "irregular");
  assert.ok(p.nextExpected, "the successor's dividends are not projected");
  assert.ok(s.projected12 > 0);
});

test("AN ISIN CHANGE WHOSE SUCCESSOR HAS NOT PAID YET STILL KEEPS THE OLD PAYER HELD", async () => {
  const { scope, account } = await freshScope();
  const OLD = "US0000000OLD2", NEW = "US0000000NEW2";
  await monthlyPayer(scope, account, "Quiet Old Name", OLD, 100);
  await isinLegs(scope, account, ago(60), OLD, NEW, 7);
  await scope.store.holdings.replace([account], [{
    accountId: account, name: "Quiet New Name", isin: NEW, value: 100, costBasis: 100, shares: 7,
  }]);
  assert.equal(payer(await analyseDividends(scope), "Quiet Old Name").open, true);
});

test("A TRANSFER TO ANOTHER BROKER IS NOT AN ISIN CHANGE", () => {
  /* Same quantity, same day — but out of one account and into another, and the
     same instrument. Nothing was renamed. */
  const legs = [
    { date: "2026-08-19", accountId: "a", securityId: "X", quantity: -30, movement: "transfer" as const },
    { date: "2026-08-19", accountId: "b", securityId: "X", quantity: 30, movement: "transfer" as const },
  ];
  assert.equal(isinSuccessors(legs).size, 0);
});

test("only a PAIRED transfer, same account, same day, same quantity, is an ISIN change", () => {
  const out = {
    date: "2026-08-19", accountId: "a", securityId: "OLD", quantity: -30, movement: "transfer" as const,
    description: `${ISIN_CHANGE_OUT} — Old`,
  };
  const into = { ...out, securityId: "NEW", quantity: 30, description: `${ISIN_CHANGE_IN} — New` };
  assert.deepEqual([...isinSuccessors([out, into])], [["OLD", "NEW"]]);
  assert.equal(isinSuccessors([out, { ...into, quantity: 29 }]).size, 0, "a different quantity paired");
  assert.equal(isinSuccessors([out, { ...into, date: "2026-07-03" }]).size, 0, "a different day paired");
  assert.equal(isinSuccessors([out, { ...into, movement: "trade" }]).size, 0, "a trade paired");
  assert.equal(isinSuccessors([{ ...out, movement: "trade" }, into]).size, 0, "a sale paired");
});

/* ---------------------------------------------------------------------------
   A PAYER IS AN INSTRUMENT WHEN THE ROWS NAME ONE, AND A NAME ONLY WHEN THEY DO NOT.

   FOUND IN REVIEW. The share-class suffix is stripped so one company's two
   spellings are one payer — and so two classes of one company collapsed too. A
   held Class A paying 5 a quarter and a sold Class B paying 50 became one payer
   whose median read 27.5 and whose projection was 220 a year instead of 20. And
   the name fallback stripped the suffix on the payment and not on the holding,
   so a genuinely held payer read as sold.
--------------------------------------------------------------------------- */

/** `count` payments of `amount` every `every` days, the last one `lastAgo` days ago. */
async function payments(
  scope: Scope, account: string,
  o: { name: string; securityId?: string; amount: number; every: number; count: number; lastAgo: number },
) {
  for (let i = o.count - 1; i >= 0; i--) {
    await scope.store.transactions.create({
      accountId: account, date: ago(o.lastAgo + i * o.every), amount: o.amount, currency: "EUR",
      description: `Dividend ${o.name}`, counterparty: o.name, externalId: `held-${seq++}`,
      ...(o.securityId ? { securityId: o.securityId } : {}),
    });
  }
}

test("A SOLD SHARE CLASS NEVER INFLATES THE HELD ONE'S PROJECTION", async () => {
  const { scope, account } = await freshScope();
  const A = "US0000000CLSA", B = "US0000000CLSB";
  await payments(scope, account, { name: "Dual Class Corp (A)", securityId: A, amount: 5, every: 91, count: 4, lastAgo: 20 });
  await payments(scope, account, { name: "Dual Class Corp (B)", securityId: B, amount: 50, every: 91, count: 4, lastAgo: 25 });
  await scope.store.holdings.replace([account], [{
    accountId: account, name: "Dual Class Corp Class A", isin: A, value: 100, costBasis: 100, shares: 4,
  }]);
  const s = await analyseDividends(scope);

  assert.equal(s.payers.length, 2, "two instruments were collapsed into one payer");
  const held = s.payers.filter((p) => p.open);
  assert.equal(held.length, 1);
  assert.equal(held[0]!.recentAverage, 5, "the sold class's payments reached the held class's median");
  const items = s.calendar.flatMap((m) => m.items);
  assert.ok(items.length > 0, "the held class is not projected at all");
  assert.ok(items.every((i) => i.amount === 5), "a sold class is in the forward calendar");
  assert.equal(s.projected12, items.length * 5);
  assert.equal(s.payers.find((p) => !p.open)!.nextExpected, undefined);
});

test("ONE INSTRUMENT UNDER TWO SPELLINGS IS STILL ONE PAYER", async () => {
  /* The case the suffix strip exists for: two brokers, one ISIN. The strip no
     longer has to carry it, because the instrument does. */
  const { scope, account } = await freshScope();
  const CASC = "US0000000CASC";
  await payments(scope, account, { name: "Cascade Platforms (A)", securityId: CASC, amount: 10, every: 91, count: 2, lastAgo: 190 });
  await payments(scope, account, { name: "Cascade Platforms", securityId: CASC, amount: 10, every: 91, count: 2, lastAgo: 20 });
  await scope.store.holdings.replace([account], [{
    accountId: account, name: "Cascade Platforms", isin: CASC, value: 100, costBasis: 100, shares: 1,
  }]);
  const s = await analyseDividends(scope);

  assert.equal(s.payers.length, 1);
  assert.equal(s.payers[0]!.payments.length, 4);
  assert.equal(s.payers[0]!.open, true);
});

test("THE NAME FALLBACK READS A CLASS SUFFIX THE SAME ON THE PAYMENT AND THE HOLDING", async () => {
  const { scope, account } = await freshScope();
  // Payments with no instrument: only the name can say whether they are held.
  await payments(scope, account, { name: "Suffix On Holding", amount: 10, every: 30, count: 4, lastAgo: 10 });
  await payments(scope, account, { name: "Suffix On Payment (A)", amount: 10, every: 30, count: 4, lastAgo: 10 });
  await payments(scope, account, { name: "Neither Held", amount: 10, every: 30, count: 4, lastAgo: 10 });
  await scope.store.holdings.replace([account], [
    { accountId: account, name: "Suffix On Holding (B)", isin: "US0000000SFX1", value: 100, costBasis: 100, shares: 4 },
    { accountId: account, name: "Suffix On Payment", isin: "US0000000SFX2", value: 100, costBasis: 100, shares: 4 },
  ]);
  const s = await analyseDividends(scope);

  assert.equal(payer(s, "Suffix On Holding").open, true, "a held payer was dropped for its holding's suffix");
  assert.equal(payer(s, "Suffix On Payment").open, true, "a held payer was dropped for its payment's suffix");
  assert.equal(payer(s, "Neither Held").open, false);
});

test("A HELD INSTRUMENT WITH NO ISIN IS MATCHED BY ITS EXACT NAME, though its dividends carry a ticker", async () => {
  /* An export can name an instrument by ticker. The holding then has no ISIN and is
     filed by its name, so the payment's key and the holding's can never agree. */
  const { scope, account } = await freshScope();
  await monthlyPayer(scope, account, "Ticker Works", "TKWK");
  await monthlyPayer(scope, account, "Ticker Sold", "TKSD");
  await scope.store.holdings.replace([account], [{
    accountId: account, name: "Ticker Works", isin: null, value: 100, costBasis: 100, shares: 4,
  }]);
  const s = await analyseDividends(scope);
  assert.equal(payer(s, "Ticker Works").open, true);
  assert.equal(payer(s, "Ticker Sold").open, false);
});

test("a name alone cannot keep a zero-share payer open", async () => {
  const { scope, account } = await freshScope();
  await monthlyPayer(scope, account, "Sold Fund", undefined);
  await scope.store.holdings.replace([account], [
    { accountId: account, name: "Sold Fund", value: 0, shares: 0 },
  ]);
  assert.equal(payer(await analyseDividends(scope), "Sold Fund").open, false);
});
