import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { ingest } from "../importer";
import { tradeRepublicAdapter } from "../adapters/traderepublic";

/* ---------------------------------------------------------------------------
   Trade Republic: the SIGN of every type it writes.

   The adapter derives direction from the `type` column and never from the sign
   of `amount`, so that an upstream convention change cannot invert the books.
   The cost of that choice is that the `TYPE` patterns are load-bearing in a way
   a classification test cannot see: a type no pattern claims is not left
   unclassified, it is forced POSITIVE. Two outbound spellings fell into that
   hole and money leaving the account was recorded as money arriving — twice the
   amount, in the direction that flatters the balance.

   So the table below asserts the SIGN of the cash leg, one case per
   `category`/`type` pair, and it is the thing to extend when Trade Republic
   invents another type. Every pair here is one the two issues that produced
   this file name, or one the adapter's own vocabulary declares. Every figure is
   invented; none of them is anybody's money.

   Two pairs — TAX_EXCHANGE and FREE_DELIVERY — carry shares and an empty
   `amount`. Their assertion is "no cash moved" rather than "no row exists",
   because that is true both of today's adapter, which drops them, and of the
   one that will admit them for their share legs.
--------------------------------------------------------------------------- */

const HEADER = [
  "datetime", "date", "account_type", "category", "type", "asset_class", "name", "symbol",
  "shares", "price", "amount", "fee", "tax", "currency", "original_amount",
  "original_currency", "fx_rate", "description", "transaction_id",
  "counterparty_name", "counterparty_iban", "payment_reference", "mcc_code",
];

type Case = {
  category: string;
  type: string;
  /** As the export writes it: a magnitude, with the direction living in `type`. */
  amount: string;
  shares?: string;
  price?: string;
  symbol?: string;
  /** Which way the money moved, from the reader's point of view. */
  cash: "in" | "out" | "none";
  /** Why that is the right answer, in the words someone reviewing a total needs. */
  why: string;
};

const VOCABULARY: Case[] = [
  // Money arriving. Trade Republic has three spellings for it and they are not
  // interchangeable — the naming asymmetry with the outbound family is what
  // made the outbound bug easy to miss.
  { category: "CASH", type: "CUSTOMER_INPAYMENT", amount: "500.00", cash: "in",
    why: "a transfer into the cash account" },
  { category: "CASH", type: "CUSTOMER_INBOUND", amount: "250.00", cash: "in",
    why: "the same movement under the other spelling" },
  { category: "CASH", type: "INTEREST", amount: "3.41", cash: "in",
    why: "interest paid on the cash balance is income" },
  { category: "CASH", type: "DIVIDEND", amount: "12.60", symbol: "IE00TEST0001",
    cash: "in", why: "a distribution is income" },
  { category: "CASH", type: "GIFT", amount: "11.00", cash: "in",
    why: "a promotional credit is money the reader now has" },
  /* Seen in a real export and reported as unrecognised on every import for as
     long as the source has been connected — the sign was right by luck of not
     matching anything negative, so nothing was ever wrong except the noise. */
  { category: "CASH", type: "DISTRIBUTION", amount: "15.12", cash: "in",
    why: "a fund distribution is income, and arrives with no share count" },

  // Money leaving. The three spellings below are the whole reason this file
  // exists: only the first was matched, and the other two were booked as income.
  { category: "CASH", type: "CUSTOMER_OUTPAYMENT", amount: "400.00", cash: "out",
    why: "a transfer out of the cash account" },
  { category: "CASH", type: "CUSTOMER_OUTBOUND_REQUEST", amount: "1200.00", cash: "out",
    why: "the same movement, requested rather than settled — still money leaving" },
  { category: "CASH", type: "TRANSFER_INSTANT_OUTBOUND", amount: "680.00", cash: "out",
    why: "an instant transfer out is money leaving, however fast it goes" },
  { category: "CASH", type: "FEE", amount: "1.00", cash: "out",
    why: "a fee is a cost" },

  // Named so it is not swept up by /^tax/ unexamined. The one row ever seen
  // carries a zero amount, so this pins a DECISION rather than an observation:
  // year-end loss offsetting is booked as a tax cost until a non-zero row says
  // otherwise, at which point this case is the place the argument happens.
  { category: "CASH", type: "TAX_OPTIMIZATION", amount: "18.42", cash: "out",
    why: "treated as tax, the conservative reading of an unobserved direction" },

  // Trades. Not spending — the importer marks them internal — but the cash leg
  // still has to point the right way or the depot reconciles against nothing.
  { category: "TRADING", type: "BUY", amount: "1000.00", shares: "2.500000",
    price: "400.00", symbol: "IE00TEST0001", cash: "out",
    why: "cash converts into an asset; the cash leg is negative" },
  { category: "TRADING", type: "SAVINGS_PLAN", amount: "150.00", shares: "0.375000",
    price: "400.00", symbol: "IE00TEST0001", cash: "out",
    why: "a savings plan execution is a buy under another name" },
  { category: "TRADING", type: "SELL", amount: "800.00", shares: "-2.000000",
    price: "400.00", symbol: "IE00TEST0001", cash: "in",
    why: "a disposal returns cash" },

  // Share movements with no cash leg at all.
  { category: "CORPORATE_ACTION", type: "TAX_EXCHANGE", amount: "", shares: "-7.500000",
    price: "", symbol: "LU0000TEST01", cash: "none",
    why: "a share-class migration moves shares between ISINs and no money" },
  { category: "DELIVERY", type: "FREE_DELIVERY", amount: "", shares: "-13.000000",
    price: "", symbol: "US0000TEST02", cash: "none",
    why: "a securities transfer out is not a sale and pays nothing" },
];

/** The id the fixture gives each case, so a failure names the pair that failed. */
const idFor = (c: Case) => `${c.category}/${c.type}`;

function csvFor(cases: Case[]): Buffer {
  const lines = [HEADER.join(",")];
  for (const c of cases) {
    const cells: Record<string, string> = {
      datetime: "2024-03-04T09:00:00Z", date: "2024-03-04",
      account_type: c.category === "TRADING" ? "SECURITIES" : "CASH",
      category: c.category, type: c.type,
      asset_class: c.symbol ? "FUND" : "", name: c.symbol ? "Test Instrument" : "",
      symbol: c.symbol ?? "", shares: c.shares ?? "", price: c.price ?? "",
      amount: c.amount, fee: "", tax: "", currency: "EUR",
      original_amount: "", original_currency: "", fx_rate: "",
      description: "", transaction_id: idFor(c),
      counterparty_name: "", counterparty_iban: "", payment_reference: "", mcc_code: "",
    };
    lines.push(HEADER.map((h) => cells[h] ?? "").join(","));
  }
  return Buffer.from(lines.join("\n"), "utf8");
}

/**
 * One row in, the transaction it became out.
 *
 * `cashFor` below sums every leg and takes the absolute expectation from the
 * `Case` table, which cannot express "whatever the file said" — the question
 * these sign-fallback tests ask.
 */
async function parseOne(c: Pick<Case, "category" | "type" | "amount"> & Partial<Case>) {
  const full: Case = { cash: "none", why: "ad-hoc", ...c };
  const r = await tradeRepublicAdapter.parse!(csvFor([full]), "tr.csv");
  return r.transactions.find((t) => t.externalId === idFor(full));
}

/** Net cash this pair moved, summed over every leg the adapter derived from it. */
async function cashFor(c: Case): Promise<number> {
  const r = await tradeRepublicAdapter.parse!(csvFor([c]), "traderepublic.csv");
  return r.transactions
    .filter((t) => t.externalId.startsWith(idFor(c)))
    .reduce((sum, t) => sum + t.amount, 0);
}

for (const c of VOCABULARY) {
  const expected = c.cash === "none" ? 0
    : c.cash === "in" ? Number(c.amount) : -Number(c.amount);

  test(`${c.category} ${c.type} moves cash ${c.cash} — ${c.why}`, async () => {
    const moved = await cashFor(c);
    assert.equal(
      moved, expected,
      c.cash === "none"
        ? `${c.type} invented a cash movement of ${moved} out of a row with no amount`
        : `${c.type} was booked ${moved > 0 ? "as money arriving" : "as money leaving"}, ` +
          `and it is ${c.cash === "in" ? "money arriving" : "money leaving"}`,
    );
  });
}

test("no cash type in the vocabulary is left unrecognised", async () => {
  // The unrecognised-types warning is the adapter's own alarm, and it is only
  // useful while it is empty. A type that sits in it permanently — GIFT did —
  // teaches the reader to skip the warning that finally matters.
  //
  // Only the rows that move cash. Whether a share-only row earns a name of its
  // own belongs to whoever admits those rows into the import at all; asserting
  // it here would make this file fail for their change rather than for a sign.
  const movesCash = VOCABULARY.filter((c) => c.cash !== "none");
  const r = await tradeRepublicAdapter.parse!(csvFor(movesCash), "traderepublic.csv");
  const unrecognised = r.warnings.filter((w) => w.startsWith("Unrecognised types:"));
  assert.deepEqual(unrecognised, [], unrecognised.join(" / "));
});

test("the outbound family is matched wherever the direction word sits in the type", async () => {
  // Not every spelling below has been seen in an export. They are here because
  // the bug was an ANCHORED pattern: `outbound` at the end of the type and
  // `outpayment` at the start are the same fact, and a pattern that can only
  // read one of them will miss the next name Trade Republic picks.
  const outbound = ["CUSTOMER_OUTPAYMENT", "CUSTOMER_OUTBOUND_REQUEST",
    "TRANSFER_INSTANT_OUTBOUND", "PAYMENT_OUTBOUND", "WITHDRAWAL", "AUSZAHLUNG"];
  const inbound = ["CUSTOMER_INPAYMENT", "CUSTOMER_INBOUND",
    "TRANSFER_INSTANT_INBOUND", "PAYMENT_INBOUND", "DEPOSIT", "EINZAHLUNG"];

  for (const type of outbound) {
    const c: Case = { category: "CASH", type, amount: "100.00", cash: "out", why: "" };
    assert.equal(await cashFor(c), -100, `${type} was not read as money leaving`);
  }
  for (const type of inbound) {
    const c: Case = { category: "CASH", type, amount: "100.00", cash: "in", why: "" };
    assert.equal(await cashFor(c), 100, `${type} was not read as money arriving`);
  }
});

test("the fee and tax columns always produce costs, whatever the row's direction", async () => {
  // These are separate legs with their own ids, so they are not covered by the
  // table above — and a fee booked positive on an income row is the same defect
  // in a quieter place.
  const rows = [HEADER.join(",")];
  const cells = new Map(HEADER.map((h) => [h, ""]));
  cells.set("date", "2024-03-04"); cells.set("category", "CASH");
  cells.set("type", "DIVIDEND"); cells.set("amount", "50.00");
  cells.set("fee", "1.25"); cells.set("tax", "6.30");
  cells.set("currency", "EUR"); cells.set("transaction_id", "with-deductions");
  rows.push(HEADER.map((h) => cells.get(h) ?? "").join(","));

  const r = await tradeRepublicAdapter.parse!(Buffer.from(rows.join("\n"), "utf8"), "tr.csv");
  const by = (suffix: string) => r.transactions.find((t) => t.externalId === `with-deductions${suffix}`);
  assert.equal(by("")?.amount, 50, "the dividend itself is income");
  assert.equal(by("-fee")?.amount, -1.25);
  assert.equal(by("-tax")?.amount, -6.3);
});

/* #47: the tax column is Tax at source of the dividend on the same row. */
test("A DIVIDEND'S TAX IS TAX AT SOURCE OF IT: linked, unsplit, summing with the gross to what arrived", async () => {
  const rows = [HEADER.join(",")];
  const row = (over: Record<string, string>) => {
    const cells = new Map(HEADER.map((h) => [h, ""]));
    for (const [k, v] of Object.entries(over)) cells.set(k, v);
    rows.push(HEADER.map((h) => cells.get(h) ?? "").join(","));
  };
  row({ date: "2024-03-04", category: "CASH", type: "DIVIDEND", amount: "40.00", tax: "10.40",
    symbol: "US0000000009", name: "Example Corp", currency: "EUR", transaction_id: "div-taxed" });
  row({ date: "2024-03-05", category: "CASH", type: "DIVIDEND", amount: "8.00",
    symbol: "IE0000000001", name: "Example Fund", currency: "EUR", transaction_id: "div-untaxed" });

  const r = await tradeRepublicAdapter.parse!(Buffer.from(rows.join("\n"), "utf8"), "tr.csv");
  const by = (id: string) => r.transactions.find((t) => t.externalId === id);
  const tax = by("div-taxed-tax")!;
  assert.equal(tax.taxOf, "div-taxed", "the tax names the payment it was taken from");
  assert.equal(tax.taxCountry, undefined, "the export states no country, so none is recorded");
  assert.equal(by("div-taxed")!.amount + tax.amount, 29.6, "gross and tax sum to the cash received");
  assert.equal(by("div-taxed")!.paidOnIsin, "US0000000009");
  assert.equal(by("div-untaxed-tax"), undefined, "a payment with no tax writes no tax row");
  assert.equal(tradeRepublicAdapter.capabilities.taxAtSource?.breakdown, "lump");
});

/* ---------------------------------------------------------------------------
   The rows already stored with the wrong sign need no repair script.

   Issue khipu-private#84 assumed they did — "transactions is append-only and deduped by
   native transaction_id, and a re-import will match the existing rows and skip
   them" — and proposed either a one-off UPDATE by external_id or a new import
   path that may overwrite an amount. Neither is needed. The upsert in
   `importer.ts` already sets `amount` in its `onConflictDoUpdate`, deliberately
   and with the reasoning written next to it: the adapter is authoritative for
   the facts of a transaction, and only the human decisions (category, internal)
   are held back from it.

   That makes re-importing the same export the repair, which is worth a test
   rather than a paragraph: if the upsert ever narrows to "insert only", six
   rows silently stay wrong and the fix above stops fixing anything.
--------------------------------------------------------------------------- */

const SOURCE = "__traderepublic_sign_test__";
/* UNIQUE PER RUN. The store is shared across the whole run on both adapters —
   one `.tmp/test.db` for fifty files, one Postgres schema rebuilt once per run
   — so a fixed id would make `rowCount()` a reading about whatever the previous
   run of this file left behind. */
const TEST_USER = randomUUID();
const scope = scopeFor(TEST_USER);
await scope.store.users.ensure({ name: "TR signs", email: "tr-sign-test@example.invalid" });

/* THROUGH THE PORT SINCE khipu-private#146, SO THIS FILE RUNS ON BOTH ADAPTERS — which
   matters for exactly the property it asserts. "The re-import corrects a stored
   wrong sign" is `IMPORTER_OWNS` refreshing the amount, and "it did not
   duplicate the row" is the upsert reporting honestly whether it inserted. That
   second one is a recorded dialect divergence: SQLite snapshots the key first,
   Postgres answers with `xmax = 0` in the RETURNING clause. Asserting the
   ANSWER rather than either mechanism is what lets the same assertions run
   twice. */
const storedAmount = async (externalId: string) =>
  (await scope.store.transactions.list()).find((t) => t.externalId === externalId)?.amount;

const rowCount = async () => (await scope.store.reports.counts()).transactions;

test("re-importing the same export corrects a stored wrong sign, so no repair script is needed", async () => {
  const withdrawal: Case = {
    category: "CASH", type: "TRANSFER_INSTANT_OUTBOUND", amount: "680.00",
    cash: "out", why: "",
  };
  const id = idFor(withdrawal);

  try {
    const corrected = await tradeRepublicAdapter.parse!(csvFor([withdrawal]), "tr.csv");
    // What the adapter produced before the pattern learned the outbound family:
    // the same row, under the same id, forced positive.
    const buggy = {
      ...corrected,
      transactions: corrected.transactions.map((t) => ({ ...t, amount: Math.abs(t.amount) })),
    };

    await ingest(scope, SOURCE, buggy, { fileName: "first-import.csv" });
    assert.equal(await storedAmount(id), 680, "the fixture did not reproduce the bug");
    const after = await rowCount();

    const summary = await ingest(scope, SOURCE, corrected, { fileName: "re-import.csv" });
    assert.equal(await storedAmount(id), -680, "the re-import left the wrong sign in place");
    assert.equal(await rowCount(), after,
      "the re-import duplicated the row instead of correcting it");
    assert.equal(summary.inserted, 0, "the row was reported as new");
    assert.equal(summary.existing, corrected.transactions.length);
  } finally {
    /* REMOVING THE ACCOUNTS IS ENOUGH FOR `transactions` AND `holdings`, which
       both reference `accounts.id` with `ON DELETE CASCADE` — declared once in
       each schema file so the two cannot drift. The `imports` rows are left:
       an audit row deliberately does not cascade with what it wrote, there is
       no `imports.remove` on the port, and this run's user id is shared with
       nothing. */
    for (const account of await scope.store.accounts.list()) {
      await scope.store.accounts.remove(account.id);
    }
  }
});

/* ---------------------------------------------------------------------------
   What happens to a type this adapter has no opinion about.

   THE ORIGINAL DESIGN, AND WHY IT ONLY WENT HALF WAY. The sign comes from the
   TYPE rather than the amount column, so an upstream convention change cannot
   invert the books. Sound — for a type the adapter knows. For one it does not,
   `Math.abs` threw the file's own sign away and the default was POSITIVE, so an
   unrecognised outflow was not an unclassified row, it was a wrong number in
   the direction that flatters the balance.

   That is khipu-private#84 exactly, and `TYPE.CARD` is the same trap still armed: a card row
   is not in the negative set, so a purchase would book as income. khipu-private#97 proposed
   waiting for a real card row to decide from. This is the better answer, and it
   needs no new evidence: the export SIGNS its amounts, so where the adapter has
   no opinion the file's own sign is strictly better information than a default.

   A known type still ignores it, which is the half worth keeping.
--------------------------------------------------------------------------- */

test("AN UNCLASSIFIED OUTFLOW KEEPS THE SIGN THE FILE GAVE IT", () => {
  /* The whole class, of which the card is one instance. A type nobody has
     catalogued arrives negative in the export and must stay negative. */
  return parseOne({ category: "CASH", type: "SOME_FUTURE_OUTFLOW", amount: "-250.00" })
    .then((t) => assert.equal(t?.amount, -250, "an unknown outflow was booked as income"));
});

test("and an unclassified inflow stays positive", () => {
  return parseOne({ category: "CASH", type: "SOME_FUTURE_INFLOW", amount: "40.00" })
    .then((t) => assert.equal(t?.amount, 40));
});

test("A CARD PURCHASE IS SPENDING, WITHOUT ANYONE HAVING TO GUESS", () => {
  /* khipu-private#97, closed by the rule above rather than by picking a direction. The card
     family is in `TYPE` but deliberately not in either direction set — no card
     row has ever been catalogued out of a real export, so its direction is
     unobserved and the file is the only witness. */
  return parseOne({ category: "CASH", type: "CARD_TRANSACTION", amount: "-42.50" })
    .then((t) => assert.equal(t?.amount, -42.5, "a card purchase was booked as income"));
});

test("and a card refund is money arriving", () => {
  return parseOne({ category: "CASH", type: "CARD_REFUND", amount: "12.00" })
    .then((t) => assert.equal(t?.amount, 12));
});

test("a KNOWN type still ignores the amount column entirely", () => {
  /* The half of the original design that was right, and it must not be lost in
     fixing the other half: a deposit wrongly signed negative upstream is still
     a deposit. Types the adapter has an opinion about do not consult the file.

     Asserted with the sign INVERTED in the fixture, because a test that agrees
     with the file cannot tell the two rules apart. */
  return Promise.all([
    parseOne({ category: "CASH", type: "CUSTOMER_INPAYMENT", amount: "-500.00" })
      .then((t) => assert.equal(t?.amount, 500, "a deposit followed a bad sign in the file")),
    parseOne({ category: "CASH", type: "CUSTOMER_OUTBOUND_REQUEST", amount: "900.00" })
      .then((t) => assert.equal(t?.amount, -900, "a withdrawal followed a bad sign in the file")),
  ]).then(() => undefined);
});

test("THE ADAPTER NAMES THE KIND OF SHARE MOVEMENT, whatever the price column holds (khipu-private#99)", async () => {
  /* A real delivery may well carry a price: only the type says nothing was
     paid. So the kind comes from the type and is the same with or without one. */
  const cases: Array<[Case, "trade" | "transfer"]> = [
    [{ category: "TRADING", type: "SELL", amount: "0.00", shares: "-0.001",
       price: "400.00", symbol: "IE00TEST0001", cash: "in", why: "" }, "trade"],
    [{ category: "DELIVERY", type: "FREE_DELIVERY", amount: "", shares: "-13",
       price: "55.00", symbol: "US0000TEST02", cash: "none", why: "" }, "transfer"],
    [{ category: "DELIVERY", type: "FREE_DELIVERY", amount: "", shares: "-13",
       price: "", symbol: "US0000TEST02", cash: "none", why: "" }, "transfer"],
    [{ category: "CORPORATE_ACTION", type: "TAX_EXCHANGE", amount: "", shares: "-7.5",
       price: "", symbol: "LU0000TEST01", cash: "none", why: "" }, "transfer"],
  ];
  for (const [c, kind] of cases) {
    const t = await parseOne(c);
    assert.equal(t?.movement, kind, `${c.type} was not recorded as a ${kind}`);
  }
});

/* #151: what a payment in another currency actually charged. */
test("A PAYMENT IN ANOTHER CURRENCY RECORDS ITS ORIGINAL AMOUNT, SIGNED AS THE ROW IS", async () => {
  const rows = [HEADER.join(",")];
  const row = (over: Record<string, string>) => {
    const cells = new Map(HEADER.map((h) => [h, ""]));
    for (const [k, v] of Object.entries(over)) cells.set(k, v);
    rows.push(HEADER.map((h) => cells.get(h) ?? "").join(","));
  };
  /* The export's own sign on `original_amount` has not been seen on a foreign
     row, so each case writes it a different way and both must come out as the
     row's direction: a card payment out is money out in either currency. */
  row({ date: "2024-03-04", category: "CASH", type: "CARD_TRANSACTION", amount: "-21.37",
    currency: "EUR", original_amount: "23.00", original_currency: "USD", fx_rate: "1.0763",
    transaction_id: "card-abroad" });
  row({ date: "2024-03-05", category: "CASH", type: "CARD_TRANSACTION", amount: "-9.80",
    currency: "EUR", original_amount: "-8.40", original_currency: "gbp", fx_rate: "0.857",
    transaction_id: "card-abroad-signed" });
  row({ date: "2024-03-06", category: "CASH", type: "CARD_TRANSACTION", amount: "-4.50",
    currency: "EUR", original_amount: "4.50", original_currency: "EUR", fx_rate: "1",
    transaction_id: "card-home" });
  row({ date: "2024-03-07", category: "CASH", type: "CARD_TRANSACTION", amount: "-3.20",
    currency: "EUR", transaction_id: "card-unstated" });
  row({ date: "2024-03-08", category: "CASH", type: "CARD_TRANSACTION", amount: "-5.00",
    currency: "EUR", original_currency: "CHF", transaction_id: "card-currency-only" });

  const r = await tradeRepublicAdapter.parse!(Buffer.from(rows.join("\n"), "utf8"), "tr.csv");
  const by = (id: string) => r.transactions.find((t) => t.externalId === id)!;

  assert.equal(by("card-abroad").amount, -21.37, "the booked amount is still the settled EUR");
  assert.equal(by("card-abroad").originalAmount, -23);
  assert.equal(by("card-abroad").originalCurrency, "USD");
  assert.equal(by("card-abroad-signed").originalAmount, -8.4);
  assert.equal(by("card-abroad-signed").originalCurrency, "GBP");

  for (const id of ["card-home", "card-unstated", "card-currency-only"]) {
    /* A domestic row is not copied into the original; and a currency with no
       figure is not half an original, so neither field is set. */
    assert.equal(by(id).originalAmount, undefined, `${id} stated no foreign figure`);
    assert.equal(by(id).originalCurrency, undefined, `${id} stated no foreign figure`);
  }
});
