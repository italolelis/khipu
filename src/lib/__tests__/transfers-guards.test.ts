import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { findTransfers, netTransfers } from "@/lib/transfers";
import { changeName } from "@/services/account";
import { sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   WHAT A PAIR MUST ALSO BE (T-XFER). `transfers.test.ts` proves what is netted
   and what is left alone for a bank; this file is the three ways a broker's own
   bookkeeping used to pass as a transfer. Each fixture is the SHAPE of a real
   misfire with invented figures and names, and each has a control beside it that
   IS netted — a guard that blocks everything also passes a "never netted" test.

   One scope per test, because the store is shared across the whole run.
--------------------------------------------------------------------------- */

async function world(name = "Ada Lovelace") {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `g-${randomUUID()}@example.invalid`, name });
  let seq = 0;
  const account = async (label: string, institution: string, kind = "checking") =>
    (await scope.store.accounts.create({
      sourceKey: `g-${label}-${randomUUID()}`, name: label, institution, kind,
    })).id;
  const row = async (accountId: string, date: string, amount: number, text: string, opts: {
    currency?: string; internal?: boolean; securityId?: string; movement?: "trade" | "transfer";
    description?: string; manual?: boolean;
  } = {}) =>
    (await scope.store.transactions.create({
      accountId, date, amount, currency: opts.currency ?? "EUR",
      description: opts.description ?? text, counterparty: text, externalId: `g-${seq++}`,
      isInternal: opts.internal ?? false, securityId: opts.securityId, movement: opts.movement,
      manualCategory: opts.manual ?? false,
    })).id;
  return { scope, account, row };
}

const seen = async (scope: Scope, id: number) => {
  const r = await findTransfers(scope);
  return [...r.netted, ...r.unconfirmed].some((p) => p.outId === id || p.inId === id);
};

/* --- (1) the same currency on every path --- */

test("EQUAL DIGITS IN TWO CURRENCIES ARE NOT A TRANSFER", async () => {
  const { scope, account, row } = await world();
  const a = await account("Current", "bunq"), b = await account("Dollar account", "wise");

  // Both name the holder, which alone would corroborate. Only the currency differs,
  // and a rate is on file: at 1.02 these equal numbers are within the FX tolerance.
  for (const [date, rate] of [["2042-02-03", 1.08], ["2042-04-03", 1.02]] as const) {
    await scope.shared.fx.record([{ quote: "USD", date, rate }]);
    const out = await row(a, date, -7.25, "Ada Lovelace");
    const dollars = await row(b, date, 7.25, "Ada Lovelace", { currency: "USD" });
    assert.equal(await seen(scope, out), false, `a EUR outflow paired with a USD inflow at ${rate}`);
    assert.equal(await seen(scope, dollars), false);
  }

  // The control: the same pair in one currency IS netted.
  const out2 = await row(a, "2026-03-03", -8.5, "Ada Lovelace");
  await row(b, "2026-03-03", 8.5, "Ada Lovelace");
  assert.equal((await findTransfers(scope)).netted.some((p) => p.outId === out2), true);
});

test("A EUR FEE IS NOT NETTED AGAINST A USD INTEREST CREDIT", async () => {
  const { scope, account, row } = await world();
  const eur = await account("Euro cash", "degiro"), usd = await account("Dollar cash", "trading212");
  const fee = await row(eur, "2026-04-02", -0.62, "Degiro", { description: "Transaction fee — Alpha" });
  const interest = await row(usd, "2026-04-02", 0.62, "Trading 212", {
    description: "Interest on cash", currency: "USD", internal: true,
  });
  assert.equal(await seen(scope, fee), false);
  assert.equal(await seen(scope, interest), false);
});

test("THE REVERSE CHECK READS THE CURRENCY TOO", async () => {
  /* One EUR outflow and one USD outflow of the same number, one EUR inflow. If the
     reverse lookup ignored currency it would count TWO claimants for the inflow and
     refuse a pair that is unambiguous once the dollars are set aside. */
  const { scope, account, row } = await world();
  const a = await account("Current", "bunq"), b = await account("Savings", "ing"), c = await account("Dollars", "wise");
  const out = await row(a, "2026-05-04", -40, "Ada Lovelace");
  await row(c, "2026-05-04", -40, "Ada Lovelace", { currency: "USD" });
  const inn = await row(b, "2026-05-04", 40, "Ada Lovelace");
  const found = (await findTransfers(scope)).netted.find((p) => p.outId === out);
  assert.equal(found?.inId, inn);
});

/* --- (2) a broker's own events are never a candidate --- */

test("A BROKER DIVIDEND IS NOT NETTED AGAINST AN EQUAL SWEEP", async () => {
  const { scope, account, row } = await world();
  const one = await account("Cash", "trading212"), two = await account("Cash", "degiro");
  const dividend = await row(one, "2026-06-10", 12.34, "Alpha Corp", { description: "Dividend Alpha Corp" });
  // The sweep is flagged internal by its own adapter, which used to be borrowed as
  // corroboration for the pair and erased the dividend from income.
  const sweep = await row(two, "2026-06-11", -12.34, "Degiro", {
    description: "Cash sweep — Degiro", internal: true,
  });
  assert.equal(await seen(scope, dividend), false, "a real dividend was paired with a sweep");
  assert.equal(await seen(scope, sweep), false);
  const result = await netTransfers(scope);
  assert.equal(result.changed, 0);
  assert.equal((await scope.store.transactions.find(dividend))?.isInternal, false);
});

test("A BROKER SWEEP IS NOT NETTED AGAINST AN EQUAL DEPOT SALE", async () => {
  const { scope, account, row } = await world();
  const cash = await account("Cash", "degiro"), depot = await account("Depot", "degiro", "brokerage");
  const sweep = await row(cash, "2026-07-01", -250, "Degiro", { description: "Cash sweep — Degiro", internal: true });
  const sale = await row(depot, "2026-07-01", 250, "Alpha Corp", {
    description: "Sell — Alpha Corp", movement: "trade", securityId: "XX0000000001",
  });
  assert.equal(await seen(scope, sweep), false);
  assert.equal(await seen(scope, sale), false);
});

test("A LEG WITH A SECURITY OR A SHARE MOVEMENT IS NEVER A CANDIDATE, WHATEVER ITS WORDS", async () => {
  const { scope, account, row } = await world();
  const bank = await account("Current", "bunq"), brk = await account("Cash", "traderepublic");
  // Worded so it names the other institution, which would corroborate a bank row.
  const out = await row(bank, "2026-08-05", -300, "Trade Republic");
  const withSecurity = await row(brk, "2026-08-05", 300, "Trade Republic top up", { securityId: "XX0000000002" });
  assert.equal(await seen(scope, out), false);
  assert.equal(await seen(scope, withSecurity), false);

  const out2 = await row(bank, "2026-09-05", -310, "Trade Republic");
  const withMovement = await row(brk, "2026-09-05", 310, "Trade Republic top up", { movement: "transfer" });
  assert.equal(await seen(scope, out2), false);
  assert.equal(await seen(scope, withMovement), false);

  // The control: the same words with neither, netted.
  const out3 = await row(bank, "2026-10-05", -320, "Trade Republic");
  await row(brk, "2026-10-05", 320, "Trade Republic top up");
  assert.equal((await findTransfers(scope)).netted.some((p) => p.outId === out3), true);
});

test("THE BROKER-EVENT PREFIXES ARE MATCHED AT THE START OF THE DESCRIPTION ONLY", async () => {
  const { scope, account, row } = await world();
  const bank = await account("Current", "bunq"), brk = await account("Cash", "traderepublic");
  for (const [i, words] of ["Dividend Alpha", "Interest payment", "Currency conversion (in)", "AutoFX fee — Alpha", "Cash sweep"].entries()) {
    const out = await row(bank, `2026-01-${10 + i}`, -(20 + i), "Trade Republic");
    await row(brk, `2026-01-${10 + i}`, 20 + i, "Trade Republic", { description: words });
    assert.equal(await seen(scope, out), false, `"${words}" was a candidate`);
  }
  // A transfer whose REFERENCE mentions a fee is still a transfer.
  const out = await row(bank, "2026-01-20", -99, "Trade Republic");
  await row(brk, "2026-01-20", 99, "Trade Republic", { description: "Top up, covers the fee" });
  assert.equal((await findTransfers(scope)).netted.some((p) => p.outId === out), true);
});

test("DEGIRO'S MONEY-MARKET SWEEP, WITH NO ISIN, DOES NOT CORROBORATE AN EQUAL BANK OUTFLOW", async () => {
  /* Flagged internal by its adapter and often booked with no ISIN, so neither
     the Security guard nor the old prefix list caught it, and its flag was lent
     as corroboration to an unrelated equal amount. */
  const { scope, account, row } = await world();
  const bank = await account("Current", "bunq"), cash = await account("Cash", "degiro");
  const out = await row(bank, "2026-03-02", -41.5, "Example Gym");
  for (const [i, words] of ["Money-market fund conversion — Example MMF", "Return of capital — Alpha", "Cash in lieu of shares — Alpha", "Corporate action cash — Alpha"].entries()) {
    await row(cash, `2026-03-0${2 + i}`, 41.5, "Degiro", { description: words, internal: true });
  }
  assert.equal(await seen(scope, out), false, "a gym payment was paired with a broker's own cash line");
});

/* --- (3) inside one broker, both legs must name the owner --- */

test("TWO ACCOUNTS AT ONE BROKER NEED THE OWNER'S NAME ON BOTH LEGS", async () => {
  const { scope, account, row } = await world();
  const cash = await account("Cash", "traderepublic"), depot = await account("Depot", "traderepublic", "brokerage");

  // One side flagged internal by the adapter, no name anywhere: the old rule netted it.
  const out = await row(cash, "2026-02-10", -75, "Platform", { internal: true });
  await row(depot, "2026-02-10", 75, "Platform");
  assert.equal(await seen(scope, out), false, "a same-broker pair netted with no owner on either leg");

  // A name on one leg is not enough either.
  const out2 = await row(cash, "2026-02-12", -76, "Ada Lovelace");
  await row(depot, "2026-02-12", 76, "Platform");
  assert.equal(await seen(scope, out2), false);

  // Both legs name the owner: netted.
  const out3 = await row(cash, "2026-02-14", -77, "Ada Lovelace");
  await row(depot, "2026-02-14", 77, "Ada Lovelace");
  const found = (await findTransfers(scope)).netted.find((p) => p.outId === out3);
  assert.match(found?.reason ?? "", /account holder/);
});

test("ROUND-UPS BETWEEN TWO ACCOUNTS AT A BANK STILL NET ON THE ADAPTER'S FLAG", async () => {
  const { scope, account, row } = await world();
  const current = await account("Current", "ing"), savings = await account("Savings", "ing");
  const out = await row(current, "2026-03-10", -3.5, "Round-up", { internal: true });
  await row(savings, "2026-03-10", 3.5, "Round-up");
  const found = (await findTransfers(scope)).netted.find((p) => p.outId === out);
  assert.match(found?.reason ?? "", /already flagged internal/);
});

test("WITH NO NAME ON FILE NOTHING IN THE BROKER PAIR CAN HOLD, AND CHANGING THE NAME NETS IT", async () => {
  /* The case `changeName` exists for: the owner's name arrives AFTER the data. */
  const { scope, account, row } = await world("Placeholder Person");
  const cash = await account("Cash", "traderepublic"), depot = await account("Depot", "traderepublic", "brokerage");
  const out = await row(cash, "2026-04-10", -88, "Ada Lovelace");
  const inn = await row(depot, "2026-04-10", 88, "Ada Lovelace");
  assert.equal((await netTransfers(scope)).changed, 0);
  assert.equal((await scope.store.transactions.find(inn))?.isInternal, false);

  // No Auth0 in a test: `sub: null` keeps the call local, as an instance with no sign-in does.
  await changeName(sessionContext(scope), { sub: null, name: "Ada Lovelace" });

  assert.equal((await scope.store.transactions.find(inn))?.isInternal, true,
    "changing the name did not re-run netting");
  assert.equal((await scope.store.transactions.find(inn))?.internalReason, "netting");
  assert.equal((await scope.store.transactions.find(out))?.transferPeerAccountId, depot);
});

/* --- the marker: netting writes `netting`, and leaves a manual row alone --- */

test("NETTING NAMES ITSELF AS THE AUTHOR, AND A COUNTABLE OUTFLOW HAS NONE", async () => {
  const { scope, account, row } = await world();
  const bank = await account("Current", "bunq"), other = await account("Savings", "ing");
  const brk = await account("Cash", "traderepublic");

  const a = await row(bank, "2026-05-02", -900, "Ada Lovelace");
  const b = await row(other, "2026-05-02", 900, "Ada Lovelace");
  const c = await row(bank, "2026-05-09", -1500, "Trade Republic");
  const d = await row(brk, "2026-05-09", 1500, "Trade Republic top up");
  await netTransfers(scope);

  const get = async (id: number) => (await scope.store.transactions.find(id))!;
  assert.deepEqual([(await get(a)).isInternal, (await get(a)).internalReason], [true, "netting"]);
  assert.deepEqual([(await get(b)).isInternal, (await get(b)).internalReason], [true, "netting"]);
  assert.deepEqual([(await get(d)).isInternal, (await get(d)).internalReason], [true, "netting"]);
  // Into a broker the outflow is saving: countable, so no flag and no author.
  assert.deepEqual([(await get(c)).isInternal, (await get(c)).internalReason], [false, null]);
});

test("A HAND-FLAGGED ROW IS NOT TOUCHED BY NETTING, AND KEEPS ITS AUTHOR", async () => {
  const { scope, account, row } = await world();
  const bank = await account("Current", "bunq"), other = await account("Savings", "ing");
  const out = await row(bank, "2026-06-02", -450, "Ada Lovelace", { manual: true });
  await row(other, "2026-06-02", 450, "Ada Lovelace");
  await scope.store.transactions.reclassify(out, { isInternal: true, internalReason: "manual" });
  await netTransfers(scope);
  const kept = (await scope.store.transactions.find(out))!;
  assert.deepEqual([kept.isInternal, kept.internalReason, kept.transferPeerAccountId], [true, "manual", null]);
});

/* --- several partners: the evidence picks, or nothing does --- */

test("TWO SAME-AMOUNT TRANSFERS IN THE WINDOW ARE EACH NETTED BY THEIR OWN EVIDENCE", async () => {
  const { scope, account, row } = await world();
  const a = await account("Bank A", "bunq"), wise = await account("Wise", "wise");
  const b = await account("Bank B", "ing"), brk = await account("Broker", "traderepublic");

  const outA = await row(a, "2026-06-15", -500, "Ada Lovelace");
  const inWise = await row(wise, "2026-06-15", 500, "Ada Lovelace");
  const outB = await row(b, "2026-06-16", -500, "Trade Republic");
  const inBrk = await row(brk, "2026-06-17", 500, "DE00 0000 0000");

  const { netted } = await findTransfers(scope);
  assert.deepEqual(
    netted.map((p) => [p.outId, p.inId]).sort(),
    [[outA, inWise], [outB, inBrk]].sort(),
  );
});

test("EVIDENCE THAT FITS TWO PARTNERS IS STILL A REFUSAL, IN BOTH DIRECTIONS", async () => {
  const { scope, account, row } = await world();
  const a = await account("Bank A", "bunq"), b = await account("Bank B", "ing"), c = await account("Wise", "wise");

  // One outflow, two inflows that both name the holder.
  const out = await row(a, "2026-07-15", -600, "Ada Lovelace");
  await row(b, "2026-07-15", 600, "Ada Lovelace");
  await row(c, "2026-07-16", 600, "Ada Lovelace");
  assert.equal(await seen(scope, out), false);

  // One inflow, two outflows that both name the holder.
  const inn = await row(c, "2026-08-15", 700, "Ada Lovelace");
  await row(a, "2026-08-15", -700, "Ada Lovelace");
  await row(b, "2026-08-16", -700, "Ada Lovelace");
  assert.equal(await seen(scope, inn), false);
});

/* --- a transfer that converts currency --- */

/* One EUR leg naming the holder and one BRL receipt naming the sender's company,
   which names nobody. Dated 2041 because `fx_rates` is shared by the whole run. */
async function converted(received: number, receipt = "Wise Brasil Corretora de Cambio Ltda") {
  const w = await world();
  // The later rate is the trap: converting at the latest instead of the day sent.
  await w.scope.shared.fx.record([
    { quote: "BRL", date: "2041-02-04", rate: 6.2 }, { quote: "BRL", date: "2041-03-04", rate: 5 },
  ]);
  const wise = await w.account("Wise", "wise"), nubank = await w.account("Nubank", "nubank");
  const out = await w.row(wise, "2041-02-04", -1000, "Ada Lovelace");
  const inn = await w.row(nubank, "2041-02-04", received, receipt, { currency: "BRL" });
  return { ...w, out, inn, nubank };
}

test("AN FX TRANSFER WITH CORROBORATION NEAR THE ECB RATE IS NETTED", async () => {
  const { scope, out, inn, nubank } = await converted(6170);
  await netTransfers(scope);
  assert.equal((await scope.store.transactions.find(inn))?.internalReason, "netting");
  assert.equal((await scope.store.transactions.find(out))?.transferPeerAccountId, nubank);
});

test("OUTSIDE THE TOLERANCE IT IS REPORTED AS UNCONFIRMED AND NEVER NETTED", async () => {
  for (const received of [5800, 900]) { // 6.5% and 85% short of 6,200
    const { scope, out, inn } = await converted(received);
    const result = await netTransfers(scope);
    const pair = result.unconfirmed.find((p) => p.outId === out);
    assert.equal(pair?.inId, inn, `${received} was not reported`);
    assert.match(pair?.reason ?? "", /ECB/);
    assert.equal((await scope.store.transactions.find(inn))?.isInternal, false);
  }
});

test("TWO CURRENCIES WITH NO NAME TO CONFIRM THEM ARE NOT A CANDIDATE", async () => {
  const { scope, inn } = await converted(6200, "Example Client");
  assert.equal(await seen(scope, inn), false);
});

test("ACROSS CURRENCIES, A RECEIPT NAMING THE SENDER'S INSTITUTION IS NOT ENOUGH WITHOUT THE OWNER", async () => {
  /* The owner's Wise account pays rent; days later a client pays an invoice into
     another account through Wise, near the rate. Both name Wise only by way of
     the client's payment route, so both must stay countable. */
  const { scope, account, row } = await world();
  await scope.shared.fx.record([{ quote: "BRL", date: "2041-02-04", rate: 6.2 }]);
  const wise = await account("Wise", "wise"), nubank = await account("Nubank", "nubank");
  const rent = await row(wise, "2041-02-04", -1000, "Example Landlord rent");
  const invoice = await row(nubank, "2041-02-07", 6150, "Wise Brasil Corretora de Cambio Ltda Example Client invoice", {
    currency: "BRL",
  });
  await netTransfers(scope);
  assert.equal((await scope.store.transactions.find(rent))?.isInternal, false, "the rent was netted away");
  assert.equal((await scope.store.transactions.find(invoice))?.isInternal, false, "the client's income was netted away");
});

test("AN INTERNAL FLAG ALONE DOES NOT PAIR ACROSS CURRENCIES", async () => {
  const { scope, account, row } = await world();
  await scope.shared.fx.record([{ quote: "BRL", date: "2041-02-04", rate: 6.2 }]);
  const savings = await account("Current", "ing"), pay = await account("Pay", "nubank");
  const out = await row(savings, "2041-02-04", -500, "Spaarrekening", { internal: true });
  const salary = await row(pay, "2041-02-07", 3150, "Example Client salary", { currency: "BRL" });
  assert.equal(await seen(scope, out), false);
  assert.equal(await seen(scope, salary), false, "real income was netted against a savings transfer");
});

test("A RATE THAT STOPPED YEARS AGO IS NO RATE, A FEW CLOSED DAYS ARE FINE", async () => {
  const { scope, account, row } = await world();
  await scope.shared.fx.record([{ quote: "CHF", date: "2050-03-24", rate: 0.95 }]);
  const bank = await account("Current", "bunq"), francs = await account("Francs", "wise");
  const send = async (date: string) => {
    const out = await row(bank, date, -1000, "Ada Lovelace");
    await row(francs, date, 950, "Ada Lovelace", { currency: "CHF" });
    return out;
  };
  const holiday = await send("2050-03-28"), stale = await send("2055-03-28");
  assert.equal((await findTransfers(scope)).netted.some((p) => p.outId === holiday), true);
  assert.equal(await seen(scope, stale), false);
});

test("AN EXACT SAME-CURRENCY MATCH WINS OVER A CONVERTED ONE, IN BOTH DIRECTIONS", async () => {
  // Beside one exact pair: first a foreign receipt, then a foreign outflow, both at the rate.
  for (const [amount, currency] of [[6200, "BRL"], [-6200, "BRL"]] as const) {
    const { scope, account, row } = await world();
    await scope.shared.fx.record([{ quote: "BRL", date: "2041-02-04", rate: 6.2 }]);
    const a = await account("Current", "bunq"), b = await account("Savings", "ing");
    const c = await account("Reais", "nubank");
    const out = await row(a, "2041-02-05", -1000, "Ada Lovelace");
    const inn = await row(b, "2041-02-05", 1000, "Ada Lovelace");
    await row(c, "2041-02-05", amount, "Ada Lovelace", { currency });
    const found = (await findTransfers(scope)).netted.find((p) => p.outId === out);
    assert.equal(found?.inId, inn, `refused beside ${amount} ${currency}`);
  }
});
