import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { derivedBalances } from "@/lib/balances";
import { scopeFor } from "@/lib/scope";
import { n26Adapter } from "../adapters/n26";
import { ingest } from "../importer";
import { ADAPTERS, detectAdapter } from "../registry";
import { isFileAdapter } from "../types";
import { gradeWarnings } from "../warnings";

/* ---------------------------------------------------------------------------
   N26 transactions CSV.

   THE FIXTURE IS SYNTHETIC. The column layout, the quoting, the `Type`
   vocabulary and the number format are the verified export's. Every name,
   IBAN, Space and amount is invented, because AGENTS.md § Data safety rules
   out the real file as a fixture. The IBANs are all-zero placeholders that no
   bank issues.

   It has every shape the adapter has to get right: a main account and one
   Space; round-up legs mirrored across them, including an identical pair on
   one day; an identical pair of card payments; a card payment abroad; a
   four-figure amount with no thousands separator; a reference with a comma in
   it; an unpaired leg; and one row out of date order, as the real file has.

   THE SPACE OPENS ON A ROUND-UP DEPOSIT AND NETS NEGATIVE, which is the
   verified Space's shape. The derived-balance tests below depend on it.
--------------------------------------------------------------------------- */

const HEADER =
  '"Booking Date","Value Date","Partner Name","Partner Iban",Type,"Payment Reference",' +
  '"Account Name","Amount (EUR)","Original Amount","Original Currency","Exchange Rate"';

const MAIN = "Main Account";
const SPACE = "Rainy Day";

/** One row, quoted the way N26 quotes: text in double quotes, numbers bare. */
const row = (
  booked: string, valued: string, partner: string, iban: string, type: string,
  ref: string, account: string, amount: string, original = "", currency = "", rate = "",
) => `"${booked}","${valued}","${partner}","${iban}",${type},"${ref}","${account}",${amount},${original},${currency},${rate}`;

/** Main → Space on the main account, and the Space's mirror of it. */
const roundUp = (day: string, amount: string, ref = "1x Round-up") => [
  row(day, day, SPACE, "", "Debit Transfer", ref, MAIN, `-${amount}`),
  row(day, day, MAIN, "", "Credit Transfer", ref, SPACE, amount),
];

const ROWS = [
  // Opens the main account on a card payment, valued the day before it booked.
  row("2026-03-02", "2026-03-01", "Café Morgenrot", "", "Presentment", "", MAIN, "-4.5", "4.5", "EUR", "1"),
  ...roundUp("2026-03-02", "0.5"),
  // The same round-up twice on one day. The rows match in all eleven columns.
  ...roundUp("2026-03-03", "0.5"),
  ...roundUp("2026-03-03", "0.5"),
  // Two identical card payments. Real spending, twice.
  row("2026-03-04", "2026-03-03", "Bäckerei Sonnenschein", "", "Presentment", "", MAIN, "-3.2", "3.2", "EUR", "1"),
  row("2026-03-04", "2026-03-03", "Bäckerei Sonnenschein", "", "Presentment", "", MAIN, "-3.2", "3.2", "EUR", "1"),
  // Abroad. Original Amount is UNSIGNED, and 47.88 × 0.8634085213 = 41.34.
  row("2026-03-05", "2026-03-04", "Bookshop, London", "", "Presentment", "", MAIN, "-41.34", "47.88", "USD", "0.8634085213"),
  row("2026-03-06", "2026-03-06", "Stadtwerke Beispiel", "DE00000000000000000002", "Direct Debit", "Strom, Abschlag März", MAIN, "-86"),
  row("2026-03-07", "2026-03-07", "Alex Example", "DE00000000000000000003", "MoneyBeam", "Pizza", MAIN, "12.5"),
  row("2026-03-08", "2026-03-08", "N26 Bank", "", "Fee", "Card replacement", MAIN, "-10"),
  // Names the Space, and nothing on the Space's side answers it.
  row("2026-03-09", "2026-03-09", SPACE, "", "Debit Transfer", "Holiday fund", MAIN, "-20"),
  // Space → Main. This is what takes the Space's window below zero.
  row("2026-03-10", "2026-03-10", MAIN, "", "Debit Transfer", "Back to main", SPACE, "-30"),
  row("2026-03-10", "2026-03-10", SPACE, "", "Credit Transfer", "Back to main", MAIN, "30"),
  row("2026-03-31", "2026-03-31", "Beispiel GmbH", "DE00000000000000000001", "Credit Transfer", "Gehalt, März", MAIN, "2450"),
  // Out of order, as one row in the verified file is.
  row("2026-03-30", "2026-03-30", "Kiosk am Eck", "", "Presentment", "", MAIN, "-2", "2", "EUR", "1"),
];

/**
 * The rows booked ON one account. Its cell is the one followed by a bare amount.
 * The partner cell is followed by a quoted IBAN, so a plain `includes` would
 * also pick up every move that merely names the account.
 */
const on = (account: string) => (r: string) => new RegExp(`"${account}",-?\\d`).test(r);

const FILE_NAME = "92b1c0de-0000-4000-8000-000000000000.csv";
const csv = (rows: string[] = ROWS, header = HEADER) => Buffer.from([header, ...rows].join("\n") + "\n", "utf8");
const parse = (rows?: string[], header?: string) => n26Adapter.parse!(csv(rows, header), FILE_NAME);

/** The file's own Σ Amount per Space, which is what every import must reproduce. */
const FILE_SUM = { [MAIN]: 2320.76, [SPACE]: -28.5 };

const round = (n: number) => Math.round(n * 100) / 100;

/* ------------------------------- detection -------------------------------- */

/**
 * The head of a real file for every other file adapter, cut from that
 * adapter's own test fixture.
 */
const OTHERS: Record<string, { fileName: string; head: string }> = {
  amex: { fileName: "activity.csv", head: "Datum,Beschreibung,Karteninhaber,Konto #,Betrag\n" },
  ing: {
    fileName: "Umsatzanzeige_DE00_20260726.csv",
    head: "Umsatzanzeige;Datei erstellt am: 26.07.2026 13:38\n\nIBAN;DE00 0000 0000 0000 0000 00\n" +
      "Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Saldo;Währung;Betrag;Währung\n",
  },
  wise: {
    fileName: "statement_10000001_EUR_2026-07-01_2026-07-31.csv",
    head: "TransferWise ID,Date,Date Time,Amount,Currency,Description,Payment Reference,Running Balance\n",
  },
  nubank: { fileName: "extrato.csv", head: "Data,Valor,Identificador,Descrição\n" },
  traderepublic: {
    fileName: "export.csv",
    head: "datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,transaction_id\n",
  },
  "bunq-crypto": {
    fileName: "2026-01-01_2026-07-31.csv",
    head: '"Date";"Kind";"Source Amount";"Source Unit";"Target Amount";"Target Unit";"Target Price";"Target Price Unit"\n',
  },
  "khipu-pension": { fileName: "pension.csv", head: "plan,isin,fund,units,as_of,currency,cost_basis\n" },
  degiro: {
    fileName: "Account.csv",
    head: "Date,Time,Value date,Product,ISIN,Description,FX,Change,,Balance,,Order Id\n" +
      "03-03-2026,10:00,03-03-2026,,,Einzahlung,,EUR,\"5,00\",EUR,\"5,00\",\n",
  },
};

test("the detection guard covers every other file adapter", () => {
  /* FIRST, BECAUSE A LOOP OVER A STALE TABLE PASSES FOR EVER. A file adapter
     added without a head here would never be checked against N26 in either
     direction, so its absence fails here rather than going unnoticed. */
  const others = ADAPTERS.filter(isFileAdapter).map((a) => a.id).filter((id) => id !== "n26");
  assert.deepEqual(Object.keys(OTHERS).sort(), others.sort());
  // And each head is real: its own adapter claims it, so a miss below means something.
  for (const [id, { fileName, head }] of Object.entries(OTHERS)) {
    assert.equal(ADAPTERS.find((a) => a.id === id)!.detect!(fileName, head), true, `${id}'s sample is not its own`);
  }
});

test("an N26 export is detected by its header, since the filename is a random UUID", () => {
  const head = csv().subarray(0, 4000).toString("utf8");
  assert.equal(detectAdapter(FILE_NAME, head)?.id, "n26");
  assert.equal(n26Adapter.detect!(FILE_NAME.replace(".csv", ".pdf"), head), false);
});

test("DETECTION HOLDS IN BOTH DIRECTIONS: N26 claims no other export, and none claims N26's", () => {
  /* The registry takes the first match, so either half failing routes a file
     to the wrong parser. */
  const head = csv().subarray(0, 4000).toString("utf8");
  for (const [id, { fileName, head: theirs }] of Object.entries(OTHERS)) {
    assert.equal(n26Adapter.detect!(fileName, theirs), false, `N26 claimed ${id}'s export`);
  }
  for (const a of ADAPTERS.filter((x) => x.id !== "n26" && x.detect)) {
    assert.equal(a.detect!(FILE_NAME, head), false, `${a.id} claimed N26's export`);
  }
});

test("A TRANSFER TO NUBANK IN THE FIRST ROWS STILL ROUTES TO N26", () => {
  /* Nubank's `detect` matches "NU PAGAMENTOS" anywhere in the head, so with
     N26 after it in the registry this file would go to Nubank's parser. This is
     the file that shows N26's place ahead of it is needed, not just tidy. */
  const head = csv([
    row("2026-03-01", "2026-03-01", "NU PAGAMENTOS S.A.", "DE00000000000000000004", "Debit Transfer", "Nubank", MAIN, "-100"),
    ...ROWS,
  ]).subarray(0, 4000).toString("utf8");
  assert.equal(ADAPTERS.find((a) => a.id === "nubank")!.detect!(FILE_NAME, head), true,
    "the precondition moved: Nubank no longer claims this head, so this test proves nothing");
  assert.equal(detectAdapter(FILE_NAME, head)?.id, "n26");
});

/* --------------------------------- shape ---------------------------------- */

test("each Space is its own account, keyed on its name, and its rows land on it", async () => {
  const { accounts, transactions } = await parse();
  assert.deepEqual(accounts.map((a) => a.externalId), [MAIN, SPACE]);
  assert.deepEqual(accounts.map((a) => a.name), [MAIN, SPACE]);
  /* `checking` for both. Nothing in the file says a Space is savings. */
  assert.deepEqual(accounts.map((a) => a.kind), ["checking", "checking"]);
  assert.equal(transactions.filter((t) => t.accountExternalId === MAIN).length, 14);
  assert.equal(transactions.filter((t) => t.accountExternalId === SPACE).length, 4);
  for (const [space, sum] of Object.entries(FILE_SUM)) {
    const stored = transactions.filter((t) => t.accountExternalId === space).reduce((n, t) => n + t.amount, 0);
    assert.equal(round(stored), sum, `${space} does not reconcile with the file`);
  }
});

test("the currency is read from the header, never assumed", async () => {
  const { accounts, transactions } = await parse(ROWS, HEADER.replace("Amount (EUR)", "Amount (CHF)"));
  assert.ok(accounts.every((a) => a.currency === "CHF"));
  assert.ok(transactions.every((t) => t.currency === "CHF"));
});

test("N26's sign is kept, and a payment abroad is booked at what left the account", async () => {
  const { transactions } = await parse();
  const book = transactions.find((t) => t.counterparty === "Bookshop, London")!;
  /* -41.34 EUR, NOT +47.88 USD. Original Amount is unsigned, so taking either
     the figure or the sign from it turns a payment into income. */
  assert.equal(book.amount, -41.34);
  assert.equal(book.currency, "EUR");
  assert.match(book.description, /47\.88 USD/, "the original amount should stay readable");

  const salary = transactions.find((t) => t.counterparty === "Beispiel GmbH")!;
  assert.equal(salary.amount, 2450, "a four-figure amount with no separator was misread");
  assert.equal(salary.counterpartyIban, "DE00000000000000000001");
  assert.match(salary.description, /Gehalt, März/, "a quoted comma split the reference");
  assert.ok(transactions.filter((t) => /Café|Bäckerei|Kiosk/.test(t.description)).every((t) => t.amount < 0));
});

test("#151: a payment abroad records what was charged, signed as the row is", async () => {
  const { transactions } = await parse();
  const book = transactions.find((t) => t.counterparty === "Bookshop, London")!;
  /* 47.88 USD as N26 states it, carrying the row's own direction: N26 writes
     Original Amount unsigned, and a positive figure on a payment out would read
     as money arriving in the other currency. */
  assert.equal(book.originalAmount, -47.88);
  assert.equal(book.originalCurrency, "USD");
});

test("#151: a domestic payment leaves the original empty, though N26 repeats it", async () => {
  const { transactions } = await parse();
  /* N26 fills Original Amount on every card payment, foreign or not: "4.5 EUR"
     beside "-4.5" on an EUR account. Copying it would make every coffee a
     payment in a currency, and the travel card would count EUR as a place. */
  const cafe = transactions.find((t) => t.counterparty === "Café Morgenrot")!;
  assert.equal(cafe.originalAmount, undefined);
  assert.equal(cafe.originalCurrency, undefined);
  const transfer = transactions.find((t) => t.counterparty === "Beispiel GmbH")!;
  assert.equal(transfer.originalAmount, undefined);
  assert.equal(transfer.originalCurrency, undefined);
});

test("the booking date is used, not the value date", async () => {
  const { transactions } = await parse();
  assert.equal(transactions.find((t) => t.counterparty === "Café Morgenrot")!.date, "2026-03-02");
});

test("transactions are handed over in date order", async () => {
  const { transactions } = await parse();
  const dates = transactions.map((t) => t.date);
  assert.deepEqual(dates, [...dates].sort());
});

/* ---------------------------- moves between Spaces ------------------------ */

test("BOTH LEGS OF A MAIN ↔ SPACE MOVE ARE INTERNAL, so a round-up is neither spending nor income", async () => {
  const { transactions } = await parse();
  const legs = transactions.filter((t) => /Round-up|Back to main/.test(t.description));
  assert.equal(legs.length, 8);
  assert.ok(legs.every((t) => t.isInternal === true), "a mirrored leg was left counted");
  /* Netted, the round-ups and the move back cancel exactly. */
  assert.equal(round(legs.reduce((n, t) => n + t.amount, 0)), 0);
});

test("a leg with no mirror is left counted, and the warning says how many", async () => {
  const { transactions, warnings } = await parse();
  const holiday = transactions.find((t) => t.description.includes("Holiday fund"))!;
  /* The port: "a false positive silently erases real spending". A matching name
     is not evidence of a move. The other leg is. */
  assert.equal(holiday.isInternal, undefined);
  assert.ok(warnings.some((w) => /^1 rows name another Space in this file/.test(w)), warnings.join(" | "));
});

test("identical legs pair one for one, never more", async () => {
  /* Drop one of the two identical Space-side legs on 2026-03-03. Two main-side
     legs remain with one mirror, so exactly one of them is a move. Flagging both
     would erase €0.50 that left the main account and arrived nowhere. */
  const spaceSide = ROWS.findIndex((r) => r.startsWith('"2026-03-03"') && r.includes(`"${SPACE}",0.5`));
  const { transactions, warnings } = await parse(ROWS.filter((_, i) => i !== spaceSide));
  const mainLegs = transactions.filter((t) => t.date === "2026-03-03" && t.accountExternalId === MAIN);
  assert.equal(mainLegs.length, 2);
  assert.equal(mainLegs.filter((t) => t.isInternal).length, 1);
  assert.ok(warnings.some((w) => /^2 rows name another Space/.test(w)), warnings.join(" | "));
});

test("a partner named like a Space but carrying an IBAN is a payment, not a move", async () => {
  /* Somebody whose name happens to match a Space, with a coincidental mirror.
     The IBAN says it left N26, so it cannot be a move between Spaces. */
  const { transactions } = await parse([
    ...ROWS,
    row("2026-03-12", "2026-03-12", SPACE, "DE00000000000000000005", "Debit Transfer", "Rent", MAIN, "-7"),
    row("2026-03-12", "2026-03-12", MAIN, "", "Credit Transfer", "Rent", SPACE, "7"),
  ]);
  const rent = transactions.filter((t) => t.description.includes("Rent"));
  assert.ok(rent.every((t) => !t.isInternal));
});

/* --------------------------------- ids ------------------------------------ */

test("identical rows stay separate, and every id is unique", async () => {
  const { transactions } = await parse();
  const bakery = transactions.filter((t) => t.counterparty === "Bäckerei Sonnenschein");
  assert.equal(bakery.length, 2, "two identical card payments collapsed into one");
  assert.notEqual(bakery[0]!.externalId, bakery[1]!.externalId);
  assert.equal(new Set(transactions.map((t) => t.externalId)).size, transactions.length);
});

test("a narrower re-export gives the SAME ids", async () => {
  /* The occurrence number is counted within a content group, never within the
     file. A row index would shift here and every overlapping row would import
     again as new. */
  const full = await parse();
  const part = await parse(ROWS.filter((r) => !r.startsWith('"2026-03-02"')));
  assert.ok(part.transactions.length < full.transactions.length);
  const ids = new Set(full.transactions.map((t) => t.externalId));
  for (const t of part.transactions) assert.ok(ids.has(t.externalId), `${t.date} ${t.amount} changed id`);
});

/* ------------------------------- warnings --------------------------------- */

test("an unfamiliar Type is imported and named once, with a count", async () => {
  const { transactions, warnings } = await parse([
    ...ROWS,
    row("2026-03-15", "2026-03-15", "Somebody", "", "Reward", "Cashback", MAIN, "1"),
    row("2026-03-16", "2026-03-16", "Somebody", "", "Reward", "Cashback", MAIN, "2"),
  ]);
  assert.equal(transactions.filter((t) => t.counterparty === "Somebody").length, 2);
  const named = warnings.filter((w) => w.includes('"Reward"'));
  assert.deepEqual(named, ['Unfamiliar Type "Reward" on 2 rows. Imported with N26\'s own sign, but worth a look.']);
});

test("the netted moves are routine and the unpaired leg asks for a look", async () => {
  /* Asserted against the adapter's own wording, so a reworded sentence breaks
     here rather than quietly changing grade on the Import page. */
  const graded = gradeWarnings((await parse()).warnings);
  const grade = (p: RegExp) => graded.find((w) => p.test(w.text))?.grade;
  assert.equal(grade(/^4 moves between N26 Spaces/), "routine");
  assert.equal(grade(/originally in a different currency/), "routine");
  assert.equal(grade(/name another Space/), "check");
});

test("a file that is not an N26 export is refused, not half-parsed", async () => {
  const r = await n26Adapter.parse!(Buffer.from("Datum,Betrag\n01.01.2026,5", "utf8"), FILE_NAME);
  assert.equal(r.transactions.length, 0);
  assert.equal(r.accounts.length, 0);
  assert.match(r.warnings[0]!, /does not look like an N26 export/);
});

/* ------------------------- through the importer --------------------------- */

/** A reader of their own, so nothing another scenario imported can reach these figures. */
async function freshScope() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `n26-${randomUUID()}@example.invalid` });
  return scope;
}

async function stored(scope: ReturnType<typeof scopeFor>) {
  const accounts = await scope.store.accounts.list();
  const rows = await scope.store.transactions.list();
  const bySpace = (name: string) => {
    const account = accounts.find((a) => a.sourceKey === `n26-${name}`);
    return rows.filter((t) => t.accountId === account?.id);
  };
  return { accounts, rows, bySpace };
}

test("IMPORTED, EACH SPACE RECONCILES WITH THE FILE, AND A RE-IMPORT ADDS NOTHING", async () => {
  const scope = await freshScope();
  const first = await ingest(scope, "n26", await parse(), { fileName: FILE_NAME });
  assert.equal(first.inserted, ROWS.length);

  const { accounts, bySpace } = await stored(scope);
  assert.equal(accounts.length, 2);
  assert.ok(accounts.every((a) => a.institution === "n26"));
  for (const [space, sum] of Object.entries(FILE_SUM)) {
    assert.equal(round(bySpace(space).reduce((n, t) => n + t.amount, 0)), sum, `${space} does not reconcile`);
  }
  assert.equal(bySpace(SPACE).filter((t) => t.isInternal).length, 4, "the Space's legs lost their flag on the way in");

  const again = await ingest(scope, "n26", await parse(), { fileName: FILE_NAME });
  assert.equal(again.inserted, 0, "re-importing the same file inserted rows");
  assert.equal((await stored(scope)).rows.length, ROWS.length);
});

test("OVERLAPPING EXPORTS PRODUCE NO DUPLICATES, and an identical pair survives both", async () => {
  const scope = await freshScope();
  const early = ROWS.filter((r) => r.slice(1, 11) <= "2026-03-05");
  const late = ROWS.filter((r) => r.slice(1, 11) >= "2026-03-03");
  await ingest(scope, "n26", await parse(early), { fileName: FILE_NAME });
  const second = await ingest(scope, "n26", await parse(late), { fileName: FILE_NAME });

  const overlap = ROWS.filter((r) => r.slice(1, 11) >= "2026-03-03" && r.slice(1, 11) <= "2026-03-05").length;
  assert.equal(second.inserted, late.length - overlap);
  const { rows } = await stored(scope);
  assert.equal(rows.length, ROWS.length);
  assert.equal(rows.filter((t) => t.counterparty === "Bäckerei Sonnenschein").length, 2);
});

/* --------------------------- the balance: a dash --------------------------- */

test("N26 DECLARES ITS EXPORT A LEDGER, so the refusals below are lib/balances.ts deciding", () => {
  assert.equal(n26Adapter.capabilities.balances, "derives");
});

test("THE VERIFIED SHAPE GETS NO DERIVED BALANCE: two cash accounts, so neither is attributable", async () => {
  const scope = await freshScope();
  await ingest(scope, "n26", await parse(), { fileName: FILE_NAME });
  assert.equal((await derivedBalances(scope)).size, 0);
});

test("THE SPACE ALONE IS REFUSED: it opens on a deposit, and its window still goes below zero", async () => {
  /* The case the old "first movement is inbound" guard let through. With the
     main account out of the store, precondition 2 passes, and only
     `reachesTheOpening` stands between this window and a figure. */
  const scope = await freshScope();
  await ingest(scope, "n26", await parse(ROWS.filter(on(SPACE))), { fileName: FILE_NAME });
  const { accounts } = await stored(scope);
  assert.deepEqual(accounts.map((a) => a.name), [SPACE], "the fixture should hold the Space and nothing else");
  assert.equal((await derivedBalances(scope)).size, 0);
});

test("…and it is the dip that refuses it: the same Space without the move back derives", async () => {
  /* A control. Without it, the test above passes for any reason at all,
     including N26 never deriving anything. Remove the one row that takes the
     window below zero, and the figure appears. */
  const scope = await freshScope();
  const deposits = ROWS.filter((r) => on(SPACE)(r) && !r.includes("Back to main"));
  await ingest(scope, "n26", await parse(deposits), { fileName: FILE_NAME });
  const derived = [...(await derivedBalances(scope)).values()];
  assert.equal(derived.length, 1);
  assert.equal(derived[0]!.balance, 1.5);
});

test("the main account alone is refused too: it opens on a card payment", async () => {
  const scope = await freshScope();
  await ingest(scope, "n26", await parse(ROWS.filter(on(MAIN))), { fileName: FILE_NAME });
  assert.deepEqual((await stored(scope)).accounts.map((a) => a.name), [MAIN]);
  assert.equal((await derivedBalances(scope)).size, 0);
});
