/* ---------------------------------------------------------------------------
   THE DEMO HOUSEHOLD'S EXPORTS: eighteen months of one invented Berlin
   household, written in the exact formats the file adapters read.

   WHY EXPORTS AND NOT ROWS. `npm run seed:demo` could hand the importer
   ready-made `RawTransaction`s, and the demo would load faster for it. It would
   also stop exercising the five adapters a reader's upload actually goes
   through — the Wise DD-MM-YYYY dates, the Amex inverted sign, Trade Republic's
   type vocabulary, the bunq crypto reconciliation, the pension template — so a
   demo database built that way could be perfectly healthy beside an adapter
   that no longer reads its own institution's files. These are real-format
   files, parsed by the real adapters, and `demo-statements.test.ts` says by
   name which one stopped reading them.

   THE MONEY ADDS UP ACROSS FILES, on purpose. The Amex card is settled from the
   Wise account by the amount it actually charged the month before; the Trade
   Republic savings plan is funded by a Wise transfer of the same amount a day
   earlier. That is what makes transfer netting, the internal-transfer rules and
   "a typical month" demonstrable rather than decorative: a fixture whose two
   legs never match would show every contribution twice.

   EVERYONE AND EVERYTHING HERE IS INVENTED: the people, the employer, the
   landlord, the IBANs. Merchants are ordinary chain names, because a rule that
   files `REWE` as groceries is the thing being demonstrated. The ISINs are
   real so that a price sync can resolve and price them; nothing else is.
--------------------------------------------------------------------------- */
import { addDays, cents, monthDay, monthOfYear, prng, type Ymd } from "./calendar";

export type DemoFile = { fileName: string; content: string };

/** How many whole months of history before the anchor's month. */
export const HISTORY_MONTHS = 18;

/** The household. Used by the loader too, so the two never disagree on a name. */
export const DEMO_OWNER = "Alex Mustermann";
export const EMPLOYER = "Northwind Labs GmbH";
export const FORMER_EMPLOYER = "Contoso Commerce GmbH";
export const WISE_BALANCE_ID = "70000001";
export const WISE_OPENING_BALANCE = 2_840;

/** Kapitalertragsteuer plus Solidaritätszuschlag (25% × 1.055), withheld on the Allianz dividend. */
const WITHHOLDING_RATE = 0.26375;
/** What Trade Republic pays on uninvested cash, a year. */
const BROKER_CASH_RATE = 0.0225;
/** bunq's crypto fee, a share of each purchase, taken INSIDE the source amount. */
const CRYPTO_FEE_RATE = 0.0099;

/** Fixed monthly amounts, named once because the loader states the same facts (rent, the mortgage, the plan). */
export const MONTHLY = {
  salaryBefore: 4_385.2,
  salaryAfter: 4_560.1,           // the raise lands in January
  rent: 1_290,
  rentalIncome: 890,
  hausgeld: 238,
  savingsPlan: { "IE00BK5BQT80": 350, "IE00B4L5Y983": 150, "IE00BKM4GZ66": 100 } as Record<string, number>,
  riester: 162.5,
  bitcoin: 125,                   // not 100: the reconciler would pair a buy with a same-day €100 cash withdrawal
} as const;

/** The Leipzig flat's loan. The loader creates the same loan; the Wise debit is its annuity. */
export const LEIPZIG_LOAN = { principal: 210_000, annualRate: 2.15, termMonths: 360 } as const;

/** A special repayment on that loan, paid from Wise; the loader records it as the loan's overpayment event. */
export const OVERPAYMENT = { monthsFromAnchor: -10, day: 28, amount: 5_000 } as const;

/** The former employer buying back vested options, net of tax; the loader records it as a liquidation. */
export const EQUITY_PAYOUT = { monthsFromAnchor: -11, day: 18, units: 900, gross: 10_170, net: 5_990 } as const;

export function annuity(principal: number, annualRatePct: number, months: number): number {
  const r = annualRatePct / 100 / 12;
  return cents((principal * r) / (1 - (1 + r) ** -months));
}

/* --------------------------------------------------------------- helpers */

const csvCell = (v: string | number | undefined | null) => {
  if (v === undefined || v === null || v === "") return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const line = (cells: Array<string | number | undefined | null>) => cells.map(csvCell).join(",");
const money = (n: number) => n.toFixed(2);
const ddmmyyyy = (d: Ymd) => d.split("-").reverse().join("-");
const slashDate = (d: Ymd) => d.split("-").reverse().join("/");
/** Amex writes German decimals: `1.234,56`. */
const deMoney = (n: number) => {
  const [int, dec] = Math.abs(n).toFixed(2).split(".");
  return `${n < 0 ? "-" : ""}${int!.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${dec}`;
};

/* ----------------------------------------------------------- the ledger */

type WiseRow = {
  date: Ymd; amount: number; description: string;
  detail: "CARD" | "TRANSFER" | "DEPOSIT" | "DIRECT_DEBIT";
  merchant?: string; payee?: string; payer?: string; payeeAccount?: string; reference?: string;
};
type AmexRow = { date: Ymd; merchant: string; amount: number };       // positive = a charge, as Amex writes it
type TrRow = {
  date: Ymd; category: "CASH" | "TRADING"; type: string; amount?: number;
  name?: string; symbol?: string; shares?: number; price?: number; tax?: number;
  counterparty?: string; reference?: string; assetClass?: string;
};
type CryptoRow = { date: Ymd; coin: string; eur: number; price: number };

const GROCERS = ["REWE Markt GmbH", "Lidl Dienstleistung", "ALDI Nord", "EDEKA Center", "Kaufland Berlin", "dm-drogerie markt", "Rossmann"];
/* Local places are INVENTED, chains are not: a real neighbourhood café names somebody's street (AGENTS.md § Data safety). */
const DINING = ["Pizzeria Musterplatz", "Kaffeehaus am Musterpark", "Lieferando.de", "Burgerladen Musterstrasse", "Kebap-Imbiss Musterecke", "Cafe Beispiel", "Markthalle Musterkiez"];
const SHOPPING = ["AMAZON EU SARL", "ZALANDO SE", "IKEA Berlin-Lichtenberg", "Buchhandlung Musterwort", "MediaMarkt Alexanderplatz"];
/** The long tail no rule should claim, so the demo has an uncategorised queue to work through. */
const ODDITIES = ["Flohmarkt Musterplatz", "Kiezkiosk Musterecke", "PAYPAL *KLEINANZEIGEN", "Schuhmacherei Beispiel", "Spaeti an der Ecke"];

const ETFS = [
  { isin: "IE00BK5BQT80", name: "Vanguard FTSE All-World UCITS ETF (Acc)", from: 118, to: 169 },
  { isin: "IE00B4L5Y983", name: "iShares Core MSCI World UCITS ETF (Acc)", from: 93, to: 129 },
  { isin: "IE00BKM4GZ66", name: "iShares Core MSCI EM IMI UCITS ETF (Acc)", from: 31, to: 45 },
] as const;
const DIST_ETF = { isin: "IE00B3RBWM25", name: "Vanguard FTSE All-World UCITS ETF (Dist)", price: 112, shares: 40 };
const ALLIANZ = { isin: "DE0008404005", name: "Allianz SE", price: 322, shares: 12 };
const SAP = { isin: "DE0007164600", name: "SAP SE", buy: 214.6, sell: 251.3, shares: 9 };

type Ledger = { wise: WiseRow[]; amex: AmexRow[]; tr: TrRow[]; crypto: CryptoRow[] };

function household(today: Ymd): Ledger {
  const rnd = prng(20_260_101);
  const L: Ledger = { wise: [], amex: [], tr: [], crypto: [] };
  const before = (d: Ymd) => d < today;
  const wise = (r: WiseRow) => { if (before(r.date)) L.wise.push(r); };
  const amex = (r: AmexRow) => { if (before(r.date)) L.amex.push(r); };
  const tr = (r: TrRow) => { if (before(r.date)) L.tr.push(r); };

  const loanPayment = annuity(LEIPZIG_LOAN.principal, LEIPZIG_LOAN.annualRate, LEIPZIG_LOAN.termMonths);
  const amexByMonth = new Map<number, number>();
  let trCash = 0;

  for (let m = -HISTORY_MONTHS; m <= 0; m++) {
    const on = (day: number) => monthDay(today, m, day);
    const month = monthOfYear(today, m);
    // The raise lands in the January of the anchor's year, so it is always inside the history.
    const afterRaise = on(1) >= `${today.slice(0, 4)}-01-01`;
    const progress = (m + HISTORY_MONTHS) / HISTORY_MONTHS;       // 0 → 1 across the history

    /* ---- income */
    wise({ date: on(25), amount: afterRaise ? MONTHLY.salaryAfter : MONTHLY.salaryBefore, detail: "DEPOSIT",
      description: `Received money from ${EMPLOYER} with reference Gehalt`, payer: EMPLOYER, reference: "Gehalt" });
    wise({ date: on(3), amount: MONTHLY.rentalIncome, detail: "DEPOSIT", payer: "Jana Schmidt",
      description: "Received money from Jana Schmidt with reference Mieteingang Whg 3 Leipzig", reference: "Mieteingang Whg 3" });
    if (month === 2) wise({ date: on(26), amount: 1_850, detail: "DEPOSIT", payer: EMPLOYER,
      description: `Received money from ${EMPLOYER} with reference Jahresbonus`, reference: "Jahresbonus" });
    if (month === 6) wise({ date: on(17), amount: 1_243.18, detail: "DEPOSIT", payer: "Finanzamt Friedrichshain-Kreuzberg",
      description: "Received money from Finanzamt Friedrichshain-Kreuzberg with reference Einkommensteuer Erstattung" });
    if (m === EQUITY_PAYOUT.monthsFromAnchor) wise({ date: on(EQUITY_PAYOUT.day), amount: EQUITY_PAYOUT.net, detail: "DEPOSIT",
      payer: FORMER_EMPLOYER, description: `Received money from ${FORMER_EMPLOYER} with reference ESOP Rueckkauf`, reference: "ESOP Rueckkauf" });
    if (m === OVERPAYMENT.monthsFromAnchor) wise({ date: on(OVERPAYMENT.day), amount: -OVERPAYMENT.amount, detail: "TRANSFER",
      payee: "Musterbank AG Baufinanzierung", payeeAccount: "DE00100200000000004471",
      description: "Sent money to Musterbank AG Baufinanzierung with reference Sondertilgung 4471-09", reference: "Sondertilgung 4471-09" });

    /* ---- fixed costs */
    wise({ date: on(1), amount: -MONTHLY.rent, detail: "TRANSFER", payee: "Wohnungsbaugenossenschaft Musterkiez eG",
      payeeAccount: "DE00100000000000004711", description: "Sent money to Wohnungsbaugenossenschaft Musterkiez eG", reference: "Miete" });
    wise({ date: on(1), amount: -loanPayment, detail: "DIRECT_DEBIT", payee: "Musterbank AG Baufinanzierung",
      description: "Direct debit Musterbank AG Baufinanzierung Darlehen 4471-09" });
    wise({ date: on(2), amount: -MONTHLY.hausgeld, detail: "DIRECT_DEBIT", payee: "WEG Musterstrasse 12 Leipzig",
      description: "Direct debit WEG Musterstrasse 12 Leipzig Hausgeld" });
    wise({ date: on(4), amount: progress < 0.45 ? -96 : -104, detail: "DIRECT_DEBIT", payee: "Vattenfall Europe Sales GmbH",
      description: "Direct debit Vattenfall Europe Sales GmbH Abschlag Strom" });
    wise({ date: on(5), amount: -44.95, detail: "DIRECT_DEBIT", payee: "Telekom Deutschland GmbH",
      description: "Direct debit Telekom Deutschland GmbH MagentaZuhause" });
    wise({ date: on(6), amount: -58, detail: "CARD", merchant: "BVG Deutschlandticket",
      description: "Card transaction of 58.00 EUR issued by BVG Deutschlandticket" });
    wise({ date: on(8), amount: -49, detail: "DIRECT_DEBIT", payee: "Urban Sports GmbH",
      description: "Direct debit Urban Sports GmbH Mitgliedschaft" });
    wise({ date: on(12), amount: -MONTHLY.riester, detail: "DIRECT_DEBIT", payee: "Beispiel Lebensversicherung AG",
      description: "Direct debit Beispiel Lebensversicherung AG Riester-Rente" });
    if ([1, 4, 7, 10].includes(month)) wise({ date: on(15), amount: -55.08, detail: "DIRECT_DEBIT", payee: "Rundfunk ARD ZDF DRadio",
      description: "Direct debit Rundfunk ARD ZDF DRadio Beitrag" });
    if ([1, 4, 7, 10].includes(month)) wise({ date: on(15), amount: -61.2, detail: "DIRECT_DEBIT", payee: "Stadt Leipzig",
      description: "Direct debit Stadt Leipzig Grundsteuer Musterstrasse 12" });
    if (month === 0) wise({ date: on(14), amount: -74.4, detail: "DIRECT_DEBIT", payee: "HUK-COBURG",
      description: "Direct debit HUK-COBURG Haftpflichtversicherung" });

    /* ---- subscriptions on the debit card. Netflix raises its price, Disney+ is cancelled. */
    wise({ date: on(9), amount: progress < 0.55 ? -13.99 : -15.99, detail: "CARD", merchant: "Netflix.com",
      description: `Card transaction of ${progress < 0.55 ? "13.99" : "15.99"} EUR issued by Netflix.com` });
    wise({ date: on(11), amount: -11.99, detail: "CARD", merchant: "Spotify",
      description: "Card transaction of 11.99 EUR issued by Spotify" });
    if (m < -HISTORY_MONTHS + 7) wise({ date: on(19), amount: -9.99, detail: "CARD", merchant: "Disney Plus",
      description: "Card transaction of 9.99 EUR issued by Disney Plus" });

    /* ---- day-to-day on the debit card */
    for (let i = 0; i < 12; i++) {
      const shop = rnd.pick(GROCERS);
      wise({ date: on(rnd.int(1, 28)), amount: -cents(rnd.between(7.5, 92)), detail: "CARD", merchant: shop,
        description: `Card transaction issued by ${shop}` });
    }
    if (rnd.chance(0.5)) wise({ date: on(rnd.int(1, 28)), amount: -cents(rnd.between(6, 38)), detail: "CARD",
      merchant: "Musterpark-Apotheke", description: "Card transaction issued by Musterpark-Apotheke" });
    wise({ date: on(rnd.int(10, 20)), amount: -100, detail: "CARD", merchant: "Geldautomat Sparkasse",
      description: "Cash withdrawal of 100.00 EUR at Geldautomat Sparkasse Berlin" });
    for (let i = rnd.int(1, 3); i > 0; i--) {
      const odd = rnd.pick(ODDITIES);
      wise({ date: on(rnd.int(1, 28)), amount: -cents(rnd.between(4, 65)), detail: "CARD", merchant: odd,
        description: `Card transaction issued by ${odd}` });
    }

    /* ---- the credit card: dining, shopping, travel, iCloud */
    let charged = 0;
    const charge = (date: Ymd, merchant: string, amount: number) => {
      if (!before(date)) return;
      amex({ date, merchant, amount });
      charged = cents(charged + amount);
    };
    for (let i = 0; i < 7; i++) charge(on(rnd.int(1, 28)), rnd.pick(DINING), cents(rnd.between(9, 74)));
    for (let i = rnd.int(1, 3); i > 0; i--) charge(on(rnd.int(1, 28)), rnd.pick(SHOPPING), cents(rnd.between(14, 140)));
    charge(on(3), "APPLE.COM/BILL iCloud", 2.99);
    if (rnd.chance(0.35)) charge(on(rnd.int(1, 28)), "UBER *TRIP", cents(rnd.between(11, 34)));
    if (month === 6) {
      charge(on(4), "LUFTHANSA 2201234567890", 684.4);
      charge(on(5), "BOOKING.COM Hotel Lisboa", 912.3);
      charge(on(18), "TAP Air Portugal Bordverkauf", 18.5);
    }
    if (month === 11) {
      charge(on(6), "Kaufhaus Beispiel Berlin", 236.8);
      charge(on(12), "Thalia Buchhandlung", 64.97);
      charge(on(15), "MANUFACTUM Berlin", 149);
    }
    if (month === 3) charge(on(9), "Deutsche Bahn Fernverkehr", 129.8);
    // One genuine refund: negative, and NOT a settlement — the adapter keeps it a refund.
    if (m === -HISTORY_MONTHS + 9) {
      const refund = monthDay(today, m, 21);
      if (before(refund)) { amex({ date: refund, merchant: "ZALANDO SE Retoure", amount: -59.95 }); charged = cents(charged - 59.95); }
    }
    amexByMonth.set(m, charged);

    /* ---- last month's card bill, paid from Wise; the card records the payment a day later */
    const bill = amexByMonth.get(m - 1);
    if (bill) {
      wise({ date: on(15), amount: -bill, detail: "DIRECT_DEBIT", payee: "American Express Europe S.A.",
        description: "Direct debit American Express Europe S.A. Kartenabrechnung" });
      const received = on(16);
      if (before(received)) amex({ date: received, merchant: "ZAHLUNG/UEBERWEISUNG ERHALTEN BESTEN DANK", amount: -bill });
    }

    /* ---- investing: Wise funds Trade Republic, which runs the plan on the 2nd of the next month */
    const toBroker = (date: Ymd, amount: number, reference: string) => {
      wise({ date, amount: -amount, detail: "TRANSFER", payee: "Trade Republic Bank GmbH", payeeAccount: "DE00100110000000000421",
        description: "Sent money to Trade Republic Bank GmbH", reference });
      const lands = addDays(date, 1);
      if (before(lands)) { tr({ date: lands, category: "CASH", type: "CUSTOMER_INPAYMENT", amount, counterparty: DEMO_OWNER, reference }); trCash += amount; }
    };
    toBroker(on(26), 600, "Sparplan");
    if (m === -HISTORY_MONTHS) toBroker(on(6), 9_000, "Einmalanlage");

    const planDay = on(2);
    if (m > -HISTORY_MONTHS && before(planDay)) {
      for (const e of ETFS) {
        const eur = MONTHLY.savingsPlan[e.isin]!;
        const price = cents((e.from + (e.to - e.from) * progress) * (1 + rnd.between(-0.025, 0.025)));
        tr({ date: planDay, category: "TRADING", type: "SAVINGS_PLAN", assetClass: "FUND", name: e.name, symbol: e.isin,
          shares: Number((eur / price).toFixed(6)), price, amount: -eur });
        trCash -= eur;
      }
    }
    if (m === -HISTORY_MONTHS) {
      const buy = (date: Ymd, x: { isin: string; name: string; shares: number }, price: number, cls: string) => {
        const amount = cents(x.shares * price + 1);
        tr({ date, category: "TRADING", type: "BUY", assetClass: cls, name: x.name, symbol: x.isin, shares: x.shares, price, amount: -amount });
        trCash -= amount;
      };
      buy(on(9), DIST_ETF, DIST_ETF.price, "FUND");
      buy(on(10), ALLIANZ, ALLIANZ.price, "STOCK");
      buy(on(10), { isin: SAP.isin, name: SAP.name, shares: SAP.shares }, SAP.buy, "STOCK");
    }
    if (m === -6) {
      const date = on(14);
      const amount = cents(SAP.shares * SAP.sell - 1);
      tr({ date, category: "TRADING", type: "SELL", assetClass: "STOCK", name: SAP.name, symbol: SAP.isin,
        shares: -SAP.shares, price: SAP.sell, amount });
      trCash += amount;
    }
    // The distributing ETF pays quarterly; Allianz once a year, in May, with tax withheld.
    if ([2, 5, 8, 11].includes(month) && m > -HISTORY_MONTHS) {
      const amount = cents(DIST_ETF.shares * rnd.between(0.68, 0.84));
      tr({ date: on(27), category: "CASH", type: "DIVIDEND", name: DIST_ETF.name, symbol: DIST_ETF.isin, shares: DIST_ETF.shares, amount });
      trCash += amount;
    }
    if (month === 4 && m > -HISTORY_MONTHS) {
      const gross = cents(ALLIANZ.shares * 15.4);
      const tax = cents(gross * WITHHOLDING_RATE);
      tr({ date: on(13), category: "CASH", type: "DIVIDEND", name: ALLIANZ.name, symbol: ALLIANZ.isin, shares: ALLIANZ.shares, amount: gross, tax });
      trCash += gross - tax;
    }
    const interestDay = on(1);
    if (m > -HISTORY_MONTHS && trCash > 0 && before(interestDay)) {
      const amount = cents((trCash * BROKER_CASH_RATE) / 12);
      tr({ date: interestDay, category: "CASH", type: "INTEREST_PAYMENT", amount, reference: "Zinsen" });
      trCash += amount;
    }

    /* ---- crypto, bought at bunq: bitcoin monthly, ether every other month */
    const btcDay = on(10);
    if (before(btcDay)) L.crypto.push({ date: btcDay, coin: "BTC", eur: MONTHLY.bitcoin, price: Math.round(71_000 + 24_000 * progress + rnd.between(-4_000, 4_000)) });
    if (m % 2 === 0 && before(on(20))) L.crypto.push({ date: on(20), coin: "ETH", eur: 50, price: Math.round(2_100 + 900 * progress + rnd.between(-250, 250)) });
  }
  return L;
}

/* ------------------------------------------------------------ the files */

const WISE_HEADER = [
  "TransferWise ID", "Date", "Date Time", "Amount", "Currency", "Description",
  "Payment Reference", "Running Balance", "Exchange From", "Exchange To",
  "Exchange Rate", "Payer Name", "Payee Name", "Payee Account Number", "Merchant",
  "Card Last Four Digits", "Card Holder Full Name", "Attachment", "Note",
  "Total fees", "Exchange To Amount", "Transaction Type", "Transaction Details Type",
];

function wiseFile(today: Ymd, rows: WiseRow[]): DemoFile {
  /* Chronological for the running balance, then written newest first as Wise
     does. `sort` is stable, so same-day rows keep their schedule order — which is
     also what keeps the per-day number in each id the same in every export that
     contains that day. */
  const ordered = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  let balance = WISE_OPENING_BALANCE;
  const perDay = new Map<Ymd, number>();
  const out = ordered.map((r) => {
    balance = cents(balance + r.amount);
    const n = (perDay.get(r.date) ?? 0) + 1;
    perDay.set(r.date, n);
    const id = `${r.detail === "CARD" ? "CARD" : r.detail === "DIRECT_DEBIT" ? "DIRECT_DEBIT" : "TRANSFER"}-${r.date.replace(/-/g, "")}${String(n).padStart(2, "0")}`;
    const time = `${ddmmyyyy(r.date)} ${String(8 + (n % 12)).padStart(2, "0")}:${String((n * 7) % 60).padStart(2, "0")}:00.000`;
    return line([
      id, ddmmyyyy(r.date), time, money(r.amount), "EUR", r.description, r.reference, money(balance), "", "", "",
      r.payer, r.payee, r.payeeAccount, r.merchant, r.detail === "CARD" ? "4821" : "",
      r.detail === "CARD" ? DEMO_OWNER : "", "", "", "0.00", "", r.amount < 0 ? "DEBIT" : "CREDIT", r.detail,
    ]);
  });
  const from = monthDay(today, -HISTORY_MONTHS, 1);
  const to = addDays(today, -1);
  return {
    fileName: `statement_${WISE_BALANCE_ID}_EUR_${from}_${to}.csv`,
    content: [line(WISE_HEADER), ...out.reverse()].join("\n") + "\n",
  };
}

function amexFile(rows: AmexRow[]): DemoFile {
  const ordered = [...rows].sort((a, b) => b.date.localeCompare(a.date));
  return {
    fileName: "amex-activity.csv",
    content: [
      "Datum,Beschreibung,Karteninhaber,Konto #,Betrag",
      ...ordered.map((r) => line([slashDate(r.date), r.merchant, DEMO_OWNER.toUpperCase(), "-71004", deMoney(r.amount)])),
    ].join("\n") + "\n",
  };
}

const TR_HEADER = [
  "datetime", "date", "account_type", "category", "type", "asset_class", "name",
  "symbol", "shares", "price", "amount", "fee", "tax", "currency",
  "original_amount", "original_currency", "fx_rate", "description",
  "transaction_id", "counterparty_name", "counterparty_iban", "payment_reference", "mcc_code",
];

function tradeRepublicFile(rows: TrRow[]): DemoFile {
  const ordered = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  /* THE ID IS THE ROW'S CONTENT, never its position: a row index shifts with the
     export's range and re-imports everything as new (AGENTS.md § Non-negotiables).
     An occurrence number separates two identical rows on one day. */
  const seen = new Map<string, number>();
  const idOf = (r: TrRow) => {
    const key = `${r.date.replace(/-/g, "")}-${r.type}-${r.symbol ?? "cash"}-${r.amount ?? r.shares}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return `demo-tr-${key}${n > 1 ? `-${n}` : ""}`;
  };
  return {
    fileName: "traderepublic-transactions.csv",
    content: [line(TR_HEADER), ...ordered.map((r, i) => line([
      `${r.date}T09:${String(10 + (i % 50)).padStart(2, "0")}:00`, r.date,
      r.category === "TRADING" ? "SECURITIES" : "DEFAULT", r.category, r.type, r.assetClass ?? "",
      r.name, r.symbol, r.shares, r.price, r.amount === undefined ? "" : money(r.amount), "",
      r.tax === undefined ? "" : money(r.tax), "EUR", "", "", "", "",
      idOf(r), r.counterparty, "", r.reference, "",
    ]))].join("\n") + "\n",
  };
}

/** bunq's crypto export: semicolons, every cell quoted, fee INSIDE the source amount. */
function cryptoFile(rows: CryptoRow[]): DemoFile {
  const q = (v: string | number) => `"${v}"`;
  return {
    fileName: "bunq-crypto-export.csv",
    content: [
      ["Date", "Kind", "Source Amount", "Source Unit", "Target Amount", "Target Unit", "Target Price", "Target Price Unit", "Fee Paid", "Fee Unit"].map(q).join(";"),
      ...rows.map((r) => {
        const fee = cents(r.eur * CRYPTO_FEE_RATE);
        const units = Number(((r.eur - fee) / r.price).toFixed(8));
        const source = cents(units * r.price + fee);
        return [r.date, "BUY", money(source), "EUR", units.toFixed(8), r.coin, r.price, "EUR", money(fee), "EUR"].map(q).join(";");
      }),
    ].join("\n") + "\n",
  };
}

/** Khipu's own pension template: a workplace pension (bAV) held in two funds, as of the last statement. */
function pensionFile(today: Ymd): DemoFile {
  const asOf = monthDay(today, -1, 31);
  return {
    fileName: "khipu-pension.csv",
    content: [
      "plan,isin,fund,units,as_of,currency,cost_basis",
      line(["Betriebsrente Northwind (bAV)", "IE00BFY0GT14", "SPDR MSCI World UCITS ETF", "412.38", asOf, "EUR", "11240.00"]),
      line(["Betriebsrente Northwind (bAV)", "IE00BKM4GZ66", "iShares Core MSCI EM IMI UCITS ETF (Acc)", "96.12", asOf, "EUR", "3150.00"]),
    ].join("\n") + "\n",
  };
}

/** Every export the demo household would download, for the anchor `today` (YYYY-MM-DD). */
export function demoStatements(today: Ymd): DemoFile[] {
  const L = household(today);
  return [
    wiseFile(today, L.wise),
    amexFile(L.amex),
    tradeRepublicFile(L.tr),
    cryptoFile(L.crypto),
    pensionFile(today),
  ];
}
