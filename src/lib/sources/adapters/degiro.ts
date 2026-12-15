import { createHash } from "node:crypto";
import {
  accumulate, held, ISIN, ISIN_CHANGE_IN, ISIN_CHANGE_OUT, toHolding, type PositionMove,
} from "../positions";
import type { FetchResult, RawAccount, RawTransaction, SourceAdapter } from "../types";

/* ---------------------------------------------------------------------------
   Degiro — the Account Statement and the Transactions Statement.

   DEGIRO HAS NO API KHIPU CAN USE, so this is a Statement source, and the two
   Statements overlap on purpose: every trade is a row in the Transactions
   Statement and a handful of rows in the Account Statement (the fill, both legs
   of its currency conversion, the per-order fee). Importing both naively counts
   every trade twice.

   THE ORDER ID IS THE OWNERSHIP SEAM, and it is the whole design:

     Transactions Statement   owns every row that carries an Order ID
     Account Statement        owns every row that does not

   So the Account Statement SKIPS every row with an Order ID, and says how many
   orders that was. Nothing is merged and nothing is matched: neither file needs
   the other, and either can arrive first. The rejected alternative was one row
   per trade built from both files under a shared external id — the importer's
   conflict clause never refreshes quantity or price on re-import
   (`IMPORTER_OWNS`), so whenever the Account Statement happened to arrive first
   the trade would have kept no quantity for ever.

   THE LAYOUTS, READ BY POSITION. Both files have blank column names — the
   currency cells beside Change, Balance, Price and Local value are headed with
   nothing — so a reader keyed on header text collapses three columns into one.
   The Account Statement is 12 columns. The Transactions Statement is 17, or 18
   in older exports, which put an empty cell between Total EUR and the Order ID
   (and head it, misaligned, with a trailing blank name).

   FORMATS KHIPU HAS NOT OBSERVED ARE REFUSED, NOT GUESSED. `detect` claims a
   file on its SHAPE — column count, a DD-MM-YYYY date, a time, an ISIN, a
   currency — and deliberately not on header text, so that a Portuguese-headed
   export is claimed and then refused by `parse` with a sentence that says
   what to do, instead of falling through to "no adapter recognised this file".
   Descriptions are German; a description Khipu does not know is imported uncategorised and
   named in a warning, never dropped and never guessed at.

   NUMBERS ARE DECIMAL-COMMA WITH DOT THOUSANDS (`9.915,7576`), AND A LONE COMMA
   IS ALWAYS A DECIMAL. The shared `num()` helper reads `0,001` as one thousand,
   because it has to guess between conventions; Degiro is never ambiguous, so
   this file does not guess.
--------------------------------------------------------------------------- */

const DEPOT = "depot";

/* ------------------------------ shapes ------------------------------------ */

const DAY = /^\d{2}-\d{2}-\d{4}$/;
const CLOCK = /^\d{1,2}:\d{2}$/;
const CURRENCY = /^[A-Z]{3}$/;

const ACCOUNT_COLUMNS = 12;
const TRADE_COLUMNS: readonly number[] = [17, 18];

type Statement = "account" | "trades";

/** Which Statement a heading of this many cells belongs to, if either. */
const statementOf = (width: number): Statement | null =>
  width === ACCOUNT_COLUMNS ? "account" : TRADE_COLUMNS.includes(width) ? "trades" : null;

/** The heading lines Khipu has seen, compared lower-cased with trailing commas dropped. */
const HEADER: Readonly<Record<Statement, string>> = {
  account: "Date,Time,Value date,Product,ISIN,Description,FX,Change,,Balance,,Order Id",
  trades:
    "Date,Time,Product,ISIN,Reference exchange,Venue,Quantity,Price,,Local value,,Value EUR," +
    "Exchange rate,AutoFX Fee,Transaction and/or third party fees EUR,Total EUR,Order ID",
};

const TITLE: Readonly<Record<Statement, string>> = {
  account: "Account Statement", trades: "Transactions Statement",
};

/** `3 rows`, `1 row`. Every warning here counts something. */
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const cashAccount = (ccy: string): RawAccount => ({
  externalId: `cash-${ccy}`, name: `Degiro cash (${ccy})`, kind: "checking", currency: ccy, iban: null,
});

/**
 * Cells from a CSV text, honouring double quotes and quoted line breaks.
 *
 * OWN SPLITTER, BECAUSE `parseCsv` KEYS ROWS BY HEADER NAME and these files
 * have three headings named nothing. Fully empty lines are dropped here; a
 * continuation line (every cell empty but one) is NOT, because it means
 * something.
 */
function readCells(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const body = text.replace(/^﻿/, "");
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell.trim()); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && body[i + 1] === "\n") i++;
      row.push(cell.trim()); cell = "";
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}

/**
 * Degiro's own number format and nothing else: plain digits, or digits grouped
 * by a dot in threes, then an optional decimal comma.
 *
 * THE CELL IS CHECKED AS WRITTEN, BEFORE ANY DOT IS REMOVED. Stripping every
 * dot first read `9.5` as 95 and `-1,083.40` as -1.0834 — a different
 * convention is an unknown format, and rescaling it by two orders of magnitude
 * is a confidently wrong figure where a warning belongs.
 */
const DEGIRO_NUMBER = /^[+-]?(\d+|\d{1,3}(\.\d{3})+)(,\d+)?$/;

/**
 * A Degiro number, or undefined. Strict: the whole cell must be a number, so a
 * malformed cell is a warning and never a `NaN` on its way to a stored amount.
 */
function degiroNumber(cell: string | undefined): number | undefined {
  if (!cell || !DEGIRO_NUMBER.test(cell)) return undefined;
  const n = Number(cell.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : undefined;
}

/** DD-MM-YYYY → YYYY-MM-DD. The caller has already checked the shape. */
const isoDay = (d: string) => `${d.slice(6, 10)}-${d.slice(3, 5)}-${d.slice(0, 2)}`;

/** A sortable moment. ONE COPY: the time unpadded ("9:30") sorted after "10:00"
 *  once, because each parser built this string its own way (287d360). */
const stamp = (day: string, time: string) => `${isoDay(day)}T${time.padStart(5, "0")}`;

/** Stable and exact enough: 80 bits of a SHA-1 over the identifying cells. */
const digest = (parts: string[]) =>
  createHash("sha1").update(parts.join("\u0001")).digest("hex").slice(0, 20);

/** The longest description kept for a ledger line, wrapped pieces included. Real ones
 *  are a sentence; the cap is what makes joining them cost linear time. */
const MAX_DESC = 500;

const isContinuation = (c: string[]) =>
  c[5] !== "" && c.every((x, i) => i === 5 || x === "");

/**
 * Does this file have the SHAPE of an Account Statement (12) or a Transactions
 * Statement (17/18)? Header text is not consulted — see the block comment.
 *
 * Judged over whatever rows the head holds. A final row cut short by the head's
 * 4,000-byte limit has fewer cells than the header and is ignored rather than
 * counted against the file.
 */
function shapeOf(rows: string[][]): Statement | null {
  const width = rows[0]?.length ?? 0;
  const kind = statementOf(width);
  if (!kind) return null;

  const data = rows.slice(1).filter((c, i, all) => c.length === width || i < all.length - 1);
  let seen = 0;
  for (const c of data) {
    /* THE OLDER TRANSACTIONS EXPORT IS NOT ONE WIDTH: under an 18-cell heading
       most rows are 17 cells and the rest 18 (see `parseTransactionsStatement`). */
    if (kind === "trades" ? !TRADE_COLUMNS.includes(c.length) : c.length !== width) return null;
    if (kind === "account") {
      if (isContinuation(c)) continue;
      const ok = DAY.test(c[0]!) && CLOCK.test(c[1]!) && DAY.test(c[2]!)
        && (c[4] === "" || ISIN.test(c[4]!)) && (c[7] === "" || CURRENCY.test(c[7]!));
      if (!ok) return null;
    } else {
      const ok = DAY.test(c[0]!) && CLOCK.test(c[1]!) && ISIN.test(c[3]!);
      if (!ok) return null;
    }
    seen++;
  }
  return seen ? kind : null;
}

/* ----------------------------- the vocabulary ----------------------------- */

/**
 * WHAT A LEDGER LINE IS, as one explicit table, so that a language is words
 * added here and not logic added elsewhere. Order matters: first match wins.
 *
 *   income         booked with the file's own sign — a reversal is a negative
 *                  income row, and the pair nets to what was actually paid
 *   cost           a fee or a withheld tax
 *   capital-return Kapitalrückzahlung. Income, but under its own description
 *                  prefix so a Rule can file it apart from a dividend: a REIT
 *                  that returns capital has not raised its yield
 *   internal       money that did not leave Degiro: a conversion with no order,
 *                  the sweep to the flatexDEGIRO bank, a reinvestment
 *   deposit        money in, NOT marked internal — Khipu's transfer matcher
 *   withdrawal     pairs it with the bank's side, which only works if it is
 *                  still a movement
 *   order          the trade line, a conversion leg or the per-order fee. Only
 *                  ever reaches here WITH an Order ID, and is the other
 *                  Statement's
 *   corporate      a split, an ISIN change or a spin-off. The share side is in
 *                  the Transactions Statement; the Account Statement keeps only
 *                  a line that carries CASH (in lieu of a fractional share),
 *                  as income on the Security
 */
type Kind =
  | "income" | "cost" | "capital-return" | "internal" | "deposit" | "withdrawal"
  | "order" | "corporate";

type Entry = {
  readonly re: RegExp; readonly kind: Kind; readonly label: string;
  readonly detail?: boolean;
};

const VOCABULARY: readonly Entry[] = [
  { re: /^Dividende$/, kind: "income", label: "Dividend" },
  { re: /^Dividendensteuer$/, kind: "cost", label: "Dividend tax withheld" },
  { re: /^Kupon$/, kind: "income", label: "Coupon" },
  /* CASH IN LIEU OF SHARES — "Barausgleich – Aktien", the dash an en dash in the files
     seen and a replacement character when the file was not UTF-8, so the dash is
     not matched. Income on the Security, as a spin-off's cash in lieu is. It was
     imported uncategorised, and named in a warning, until it was added here. */
  { re: /^Barausgleich\b.*\bAktien/, kind: "income", label: "Cash in lieu of shares" },
  { re: /^Interest Income Distribution$/, kind: "income", label: "Interest distribution" },
  { re: /^Flatex Interest( Income)?$/, kind: "income", label: "Interest" },
  /* NO UMLAUT IN A PATTERN: a file that was not UTF-8 decodes its ü to U+FFFD,
     and a literal ü then fails to match what a `.` still matches. Kapitalr.ckzahlung
     is what W.hrungswechsel and the others below already do. */
  { re: /^Kapitalr.ckzahlung$/, kind: "capital-return", label: "Return of capital" },
  { re: /^Geldmarktfonds Preis.nderung/, kind: "income", label: "Money-market fund price change" },
  { re: /^Geldmarktfonds Kompensation/, kind: "income", label: "Money-market fund compensation" },
  { re: /^Geldmarktfonds Umwandlung/, kind: "internal", label: "Money-market fund conversion" },
  { re: /^Einrichtung von Handelsmodalit/, kind: "cost", label: "Exchange connection fee", detail: true },
  { re: /^SOFORT Zahlungsgeb/, kind: "cost", label: "SOFORT payment fee" },
  { re: /^DEGIRO Transaktionsgeb/, kind: "cost", label: "Transaction fee" },
  { re: /^W.hrungswechsel \((Ein|Aus)buchung\)/, kind: "internal", label: "Currency conversion" },
  { re: /^Degiro Cash Sweep Transfer/, kind: "internal", label: "Cash sweep" },
  { re: /^Wiederveranlagung Dividende/, kind: "internal", label: "Dividend reinvestment" },
  { re: /^(SOFORT Einzahlung|Soforteinzahlung|flatex Einzahlung|Einzahlung|Reservation iDEAL)$/,
    kind: "deposit", label: "Deposit", detail: true },
  { re: /^(flatex Auszahlung|Processed Flatex Withdrawal|SEPA Instant Auszahlung)$/,
    kind: "withdrawal", label: "Withdrawal", detail: true },
  { re: /^(Kauf|Verkauf) .+ zu je /, kind: "order", label: "Trade" },
  { re: /^(SPLIT ANPASSUNG|ISIN-.NDERUNG|SPIN-OFF):/, kind: "corporate", label: "Corporate action cash" },
];

/**
 * A corporate action's share leg as its cash line words it: "3 BETA zu je 30,00 USD".
 * Cash in lieu of a fractional share names no shares and no price.
 */
/*
 * BOUNDED, BECAUSE A FAILING MATCH IS THE COST. `.+ zu je ` rescanned to the end of
 * the cell from every `: 1 ` start, so one description of repeated starts and no
 * " zu je " was quadratic on the shared server process (F-3aedc10d21). A share
 * leg's name is a product name, well under MAX_LEG_NAME characters, so each start
 * now looks that far and no further: linear in the cell, the same match on every
 * description a real statement writes.
 */
const MAX_LEG_NAME = 200;
const SHARE_LEG = new RegExp(`: \\d[\\d.,]* .{1,${MAX_LEG_NAME}}? zu je \\d`);

/**
 * The corporate actions whose cash is NEVER income or spending: an ISIN change
 * and a split's adjustment book the old line out and the new one in, and the two
 * cash lines are one event in two currencies' worth of bookkeeping. A spin-off is
 * not here — its cash is cash in lieu of a fractional share, which really is paid.
 *
 * BY PREFIX, NOT BY WORDING. The share-leg test above catches a line that names
 * its shares ("3 BETA zu je 30,00 USD"), and an ISIN change whose line does not
 * slipped past it as ordinary income and ordinary spending: one leg filed under
 * Investments by a rule and the other under Fuel by another, thousands each way
 * in a single month, net zero and wrong on both sides. The ISIN-change prefix
 * has an umlaut, so the vowel is a dot, as everywhere in this file.
 */
const OWN_ACCOUNT_CORPORATE = /^(SPLIT ANPASSUNG|ISIN-.NDERUNG):/;

/** The refusal for a file in a language Khipu has not seen. */
const refusal = (fileName: string, kind: Statement) =>
  `${fileName} has the shape of a Degiro ${TITLE[kind]}, but not the wording Khipu has seen — ` +
  `Degiro writes these files in the language set on your account. Switch Degiro's ` +
  `language to German (Deutsch) and export the Statement again.`;

/* ------------------------ the Account Statement --------------------------- */

type Ledger = {
  date: string; time: string; value: string; product: string; isin: string;
  desc: string; ccy: string; changeCell: string; change?: number;
  balCcy: string; balCell: string; balance?: number; order: string;
};

/* --- #47 TAX AT SOURCE -------------------------------------------------------
   Degiro books a dividend at its gross and the tax taken abroad as its own line,
   "Dividendensteuer", on the same day, at the same minute, on the same Security,
   in the same currency. That is the Tax at source shape, already in the file; what
   it lacked was the link, so a Tax pack could not say which payment a tax came from.

   LINKED ONLY WHEN THE PAIRING IS UNAMBIGUOUS: one dividend line of the opposite
   sign at that minute. A restatement (credit, reversal, re-credit) books its legs
   minutes apart and each pairs with its own tax line; two dividends on one Security
   at one minute is a case Khipu has not seen, and a tax line left unlinked is named
   by the Tax pack rather than attached to the wrong payment. No country is set:
   Degiro's line does not state one. */
type TaxLeg = { t: RawTransaction; role: "payment" | "tax"; key: string };

function linkDividendTax(legs: TaxLeg[]): void {
  /* INDEXED BY MINUTE, SECURITY, CURRENCY AND SIGN, not filtered per tax line. The filter
     was O(taxes × legs), and the legs are the uploader's: tens of thousands of dividend
     and tax lines on one Security at one minute made the parse quadratic on the shared
     event loop. The answer is the same: a tax line links when exactly one payment of the
     opposite sign shares its key. */
  const payments = new Map<string, TaxLeg[]>();
  for (const l of legs) {
    if (l.role !== "payment") continue;
    const bucket = `${l.key}|${Math.sign(l.t.amount)}`;
    const list = payments.get(bucket);
    if (list) list.push(l); else payments.set(bucket, [l]);
  }
  for (const tax of legs) {
    if (tax.role !== "tax") continue;
    const found = payments.get(`${tax.key}|${-Math.sign(tax.t.amount)}`);
    if (found?.length === 1) tax.t.taxOf = found[0]!.t.externalId;
  }
}
/* --- end #47 --- */

function parseAccountStatement(rows: string[][], fileName: string): FetchResult {
  const warnings: string[] = [];

  /* Continuation lines first: Degiro wraps a long description onto a second
     physical line with every other cell empty, and read as a row of its own it
     would be a phantom transaction with no date. */
  const lines: Ledger[] = [];
  let malformed = 0;
  /* THE WRAPPED PIECES OF THE LAST LINE, joined ONCE when the next row arrives. Joining
     and trimming on every continuation copied the whole description so far each time:
     quadratic over a file of one-cell lines (F-ac1c62ead4). Capped, so the stored
     description and the warnings that echo it stay a sentence however many lines wrap. */
  let wrapped: string[] = [], wrappedLen = 0;
  const joinWrapped = () => {
    if (wrapped.length) {
      const last = lines.at(-1)!;
      last.desc = [last.desc, ...wrapped].join(" ").trim().slice(0, MAX_DESC);
    }
    wrapped = []; wrappedLen = 0;
  };
  for (const c of rows.slice(1)) {
    if (isContinuation(c) && lines.length) {
      if (wrappedLen < MAX_DESC) { wrapped.push(c[5]!); wrappedLen += c[5]!.length + 1; }
      continue;
    }
    joinWrapped();
    if (!DAY.test(c[0] ?? "") || !CLOCK.test(c[1] ?? "")) { malformed++; continue; }
    lines.push({
      date: c[0]!, time: c[1]!, value: c[2] ?? "", product: c[3] ?? "", isin: c[4] ?? "",
      desc: c[5] ?? "", ccy: c[7] ?? "", changeCell: c[8] ?? "", change: degiroNumber(c[8]),
      balCcy: c[9] ?? "", balCell: c[10] ?? "", balance: degiroNumber(c[10]), order: c[11] ?? "",
    });
  }
  joinWrapped();
  if (malformed) warnings.push(`${plural(malformed, "row")} had no usable date and were left out.`);

  /* EVERY ROW IMPORTS, REVERSALS INCLUDED. Degiro reverses a payment by booking the
     negative and then booking it again (credit 10, reversal -10, credit 10), and
     cancelling such a pair here was tried and removed: it is decided per FILE, and
     Statements overlap. A monthly export that holds only the original credit, then
     an all-time export that cancels a different member of the pair, leave two
     credits stored — cash doubled, and import no longer idempotent on
     (account_id, external_id). Kept as three rows the cash nets to what was paid.
     What this re-opened was the dividend analysis, which counted only positive rows
     and so read twenty on ten (#31); it now nets credit, reversal and re-credit per
     security and day where it counts (`dividend-payments.sql`), not here. Each
     dividend reversal is still counted and named in a warning. */
  const transactions: RawTransaction[] = [];
  const currencies = new Set<string>();
  const closing = new Map<string, { date: string; at: string; balance: number }>();
  const orders = new Set<string>();
  let orderRows = 0, corporate = 0, recognised = 0, withChange = 0, orphanTrades = 0, reversals = 0;
  const unknown = new Map<string, number>();
  const ownCashLines: string[] = [];
  const taxLegs: TaxLeg[] = [];

  for (const l of lines) {
    /* THE LATEST BALANCE COMES FROM EVERY ROW THAT STATES ONE — including the
       order rows this file then skips and the informational sweep lines, because
       a trade at four o'clock moves the balance and a dividend at nine does not
       get to be "the last row" just because it is the one imported. The first
       row among equals wins: the file is newest-first. */
    if (l.balance !== undefined && CURRENCY.test(l.balCcy)) {
      currencies.add(l.balCcy);
      const at = stamp(l.date, l.time);
      const prev = closing.get(l.balCcy);
      if (!prev || at > prev.at) closing.set(l.balCcy, { date: isoDay(l.date), at, balance: l.balance });
    }
    if (l.ccy) currencies.add(l.ccy);

    const entry = VOCABULARY.find((v) => v.re.test(l.desc));
    if (l.changeCell !== "") withChange++;
    if (entry) recognised++;

    if (l.order) { orders.add(l.order); orderRows++; continue; }
    /* A CORPORATE-ACTION LINE IS SKIPPED WHEN IT MOVES NO CASH, OR WHEN IT IS A
       LEG OF THE ACTION'S OWN MECHANICS. One that moves real cash (cash in lieu
       of a fractional share: the Transactions Statement has the shares, not the
       cash) goes on as income on the Security through the path every line takes.
       A split books the old shares out and the new ones in as a -X and a +X, and
       imported that is X of income and X of spending in one month, net zero and
       wrong on both sides.

       DECIDED FROM THE ROW ITSELF, never by pairing legs within a file: Statements
       overlap, and a pairing that one window completes and another cuts in half
       books a lone leg as income or spending. A mechanics leg describes shares
       ("3 BETA zu je 30,00 USD"); a cash-in-lieu line does not. Every export
       therefore makes the same call for the same row, which is what import being
       idempotent on (account_id, external_id) needs. */
    if (entry?.kind === "corporate"
      && (l.changeCell === "" || l.change === 0 || SHARE_LEG.test(l.desc))) { corporate++; continue; }
    // An informational line: Degiro prints a balance and no amount.
    if (l.changeCell === "") continue;
    if (l.change === undefined || !CURRENCY.test(l.ccy)) {
      warnings.push(`A row on ${isoDay(l.date)} ("${l.desc}") has a Change Khipu cannot read and was left out.`);
      continue;
    }
    if (l.change === 0) continue;

    if (!entry) unknown.set(l.desc, (unknown.get(l.desc) ?? 0) + 1);
    /* A TRADE LINE WITH NO ORDER ID cannot be the Transactions Statement's — that
       file owns rows BY the id — so nothing else will ever carry it, and booked
       as ordinary cash it is a purchase counted as spending. Kept, because the
       cash did leave the account, but as an own-account move, and named. */
    if (entry?.kind === "order") orphanTrades++;
    // DG-3: only a DIVIDEND-typed reversal (label "Dividend", the one the dividend figures net).
    if (entry?.label === "Dividend" && l.change < 0) reversals++;
    /* A CORPORATE LINE THAT REACHED HERE MOVES CASH AND IS NOT A SHARE LEG. If its
       prefix says the cash is the action's own mechanics it is emitted INTERNAL
       rather than skipped, so a re-import refreshes a row an earlier version
       stored as income (`isInternal` is one of the importer's own facts). */
    const ownCash = entry?.kind === "corporate" && OWN_ACCOUNT_CORPORATE.test(l.desc);
    if (ownCash) {
      ownCashLines.push(
        `${isoDay(l.date)} ${l.change > 0 ? "+" : ""}${l.change.toFixed(2)} ${l.ccy}` +
        `${l.product ? ` (${l.product})` : ""}`,
      );
    }

    const named = l.product;
    const description = entry
      ? `${entry.label}${named ? ` — ${named}` : entry.detail ? ` — ${l.desc}` : ""}`
      : l.desc;
    const t: RawTransaction = {
      /* Product name is NOT in the id: Degiro renames products between exports,
         and including it duplicated rows of a monthly export against the
         all-time one. The Balance is what tells two genuinely repeated rows
         apart. No row index, because a different export range shifts every one. */
      externalId: `acct-${digest([l.date, l.time, l.value, l.isin, l.desc, l.ccy, l.changeCell, l.balCell])}`,
      accountExternalId: `cash-${l.ccy}`,
      date: isoDay(l.date), amount: l.change, currency: l.ccy,
      description, counterparty: named || "Degiro",
      ...(entry?.kind === "internal" || entry?.kind === "order" || ownCash ? { isInternal: true } : {}),
      ...(l.isin && ISIN.test(l.isin) ? { securityIsin: l.isin } : {}),
    };
    /* #47: what a dividend or its tax was paid on, said in the field a Tax pack
       reads. `securityIsin` above already carries it, for the reads that know a
       Degiro cash row does; `paidOnIsin` is the one every Source fills. */
    const role = entry?.label === "Dividend" ? "payment" : entry?.label === "Dividend tax withheld" ? "tax" : null;
    if (role && l.isin && ISIN.test(l.isin)) t.paidOnIsin = l.isin;
    if (role) taxLegs.push({ t, role, key: [l.date, l.time, l.isin, l.ccy].join("|") });
    transactions.push(t);
  }

  linkDividendTax(taxLegs);

  if (withChange > 0 && recognised === 0) throw new Error(refusal(fileName, "account"));

  if (orders.size) {
    warnings.push(
      `${plural(orders.size, "order")} (${orderRows} rows) belong to the ` +
      `Transactions Statement and were skipped here — the trade, its currency conversion and ` +
      `its fee are carried there once. Import the Transactions Statement too if you have not.`,
    );
  }
  if (orphanTrades) {
    warnings.push(
      `${plural(orphanTrades, "trade line")} with no Order ID kept as ` +
      `own-account movements, not spending. They cannot be matched to the Transactions ` +
      `Statement, so their shares are not in your depot.`,
    );
  }
  if (corporate) {
    warnings.push(
      `${plural(corporate, "corporate-action line")} (split, ISIN change, ` +
      `spin-off) left to the Transactions Statement.`,
    );
  }
  if (ownCashLines.length) {
    warnings.push(
      `${plural(ownCashLines.length, "corporate-action cash line")} imported as ` +
      `own-account movements, not income or spending (the cash side of an ISIN change or split): ` +
      `${ownCashLines.join(", ")}.`,
    );
  }
  if (reversals) {
    warnings.push(
      `${plural(reversals, "reversed dividend payment")} imported. Cash nets to what was paid, ` +
      `and the dividend figures net each reversal against the payment it reverses per security and day.`,
    );
  }
  if (unknown.size) {
    warnings.push(
      `Imported uncategorised, because Khipu does not recognise the description: ` +
      `${[...unknown.entries()].map(([d, n]) => `"${d}" (${n}×)`).join(", ")}.`,
    );
  }

  const accounts = [...currencies].sort().map((ccy): RawAccount => {
    const last = closing.get(ccy);
    return { ...cashAccount(ccy), ...(last ? { balance: last.balance, balanceAsOf: last.date } : {}) };
  });

  return { accounts, transactions, holdings: [], warnings };
}

/* ---------------------- the Transactions Statement ------------------------ */

type Fillrow = {
  date: string; time: string; product: string; isin: string; order: string;
  qty: number; price: number; valueEur: number; autofx: number; fee: number; total: number;
  /** The raw cells that identify the row, so an id never depends on number formatting. */
  cells: string[];
};

/** How a warning names a fill, so the three that do read alike. */
const orderLabel = (f: Fillrow) => `Order ${f.order.slice(0, 8)} on ${isoDay(f.date)} (${f.product})`;

/**
 * Value, AutoFX fee and fee are each rounded to the cent by Degiro, and so is
 * the Total, so they can disagree by a cent and a half without anything being
 * wrong. 0.01 was the first guess and flagged real orders in testing —
 * every one of them exactly one cent, which is also what float error does to `> 0.01`.
 */
const TOTAL_TOLERANCE = 0.015;

/** Rounded the way a price is quoted, so 909.09 / 10 is 90.909 and not 90.90900000000001. */
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * A pair of rows is a split when it is one Security, on one day, with no order,
 * quantities of opposite sign in a WHOLE-NUMBER ratio, and cash that nets to
 * zero. Degiro books a split as one row out and one row in, so what is checked
 * is the shape of that pair and not the word "split", which this file does not
 * contain.
 */
function isSplitPair(a: Fillrow, b: Fillrow): boolean {
  if (a.isin !== b.isin || a.date !== b.date) return false;
  if (!(a.qty > 0 && b.qty < 0) && !(a.qty < 0 && b.qty > 0)) return false;
  const big = Math.max(Math.abs(a.qty), Math.abs(b.qty));
  const small = Math.min(Math.abs(a.qty), Math.abs(b.qty));
  const ratio = big / small;
  return ratio >= 2 && Math.abs(ratio - Math.round(ratio)) < 1e-9
    && Math.abs(a.valueEur + b.valueEur) < 0.005;
}

/**
 * A split pair as the price feed would state it: new shares per old. The leg
 * going out is the old count and the leg coming in the new one, so 3 out and 9
 * in is "3:1", and 9 out and 3 in, a reverse split, is "1:3" rather than a
 * forward split the reader would look for in vain.
 */
function splitLabel(a: Fillrow, b: Fillrow): string {
  const [old, now] = a.qty < 0 ? [a, b] : [b, a];
  const ratio = Math.abs(now.qty) / Math.abs(old.qty);
  return ratio >= 1 ? `${Math.round(ratio)}:1` : `1:${Math.round(1 / ratio)}`;
}

/** More order-less legs than this on one day and Security (or day and size) are not a corporate action. */
const PAIRING_BUCKET_CAP = 200;

/**
 * An ISIN change: two Securities, one day, equal and opposite quantities. THAT IS A
 * CANDIDATE, NOT A PROOF: a spin-off beside an unrelated transfer out has the same
 * shape. The label this writes is a claim, and `accumulate` and `lib/isin-change.ts`
 * check it against the positions before any cost follows.
 */
const isIsinChange = (a: Fillrow, b: Fillrow) =>
  a.isin !== b.isin && a.date === b.date && a.qty !== 0 && a.qty === -b.qty;

/**
 * One Transactions row, or undefined if any cell it needs is unreadable. Parsed
 * whole or not at all, so a `Fillrow` that exists has every figure.
 */
function readFill(c: string[]): Fillrow | undefined {
  const [date = "", time = "", product = "", isin = ""] = c;
  if (!TRADE_COLUMNS.includes(c.length) || !DAY.test(date) || !CLOCK.test(time) || !ISIN.test(isin)) {
    return undefined;
  }
  // The two fee cells are blank on a fill that paid none, which is a zero, not a gap.
  const orZero = (cell: string | undefined) => (cell ? degiroNumber(cell) : 0);
  const qty = degiroNumber(c[6]), price = degiroNumber(c[7]), valueEur = degiroNumber(c[11]);
  const autofx = orZero(c[13]), fee = orZero(c[14]), total = degiroNumber(c[15]);
  if (qty === undefined || price === undefined || valueEur === undefined
    || autofx === undefined || fee === undefined || total === undefined) return undefined;
  return {
    date, time, product, isin,
    /* THE ORDER ID IS IN CELL 16 OR 17, ROW BY ROW. A 17-cell row has it in the
       last cell; an older 18-cell row has an empty cell first. The older export
       mixes both under one heading, so a position fixed by the header misreads
       most of a real file as "no order". */
    order: c[16] || c[17] || "",
    qty, price, valueEur, autofx, fee, total,
    cells: [date, time, c[6]!, c[7]!, c[11]!, c[15]!],
  };
}

function parseTransactionsStatement(rows: string[][]): FetchResult {
  const warnings: string[] = [];
  const fills: Fillrow[] = [];

  for (const c of rows.slice(1)) {
    const fill = readFill(c);
    if (fill) { fills.push(fill); continue; }
    warnings.push(
      `A trade on ${DAY.test(c[0] ?? "") ? isoDay(c[0]!) : "an unreadable date"} ` +
      `(${c[2] || "no product"}) has a figure Khipu cannot read and was left out.`,
    );
  }

  /* THE SHARE MOVEMENT TRAVELS WITH THE ROW IT BELONGS TO, so the depot is folded
     from the SAME sorted list that is stored. Three push sites each built their
     own timestamp, and one forgot the padding: "9:30" sorted after "10:00". */
  type Emitted = RawTransaction & { at: string; seq: number; move?: PositionMove };
  const out: Emitted[] = [];
  const emit = (t: RawTransaction, f: Fillrow, seq: number, move?: PositionMove) =>
    out.push({ ...t, at: stamp(f.date, f.time), seq, ...(move ? { move } : {}) });
  const names = new Map<string, string>();
  let needsEuroCash = false;

  /** Shares that moved with no money: an ISIN change leg or a spin-off. `tag` keeps
      two Securities that did the same thing at the same minute apart in the id. */
  const transfer = (f: Fillrow, seq: number, tag: string, label: string, leg?: "out" | "in") => {
    emit({
      externalId: `corp-${digest([tag, f.isin, ...f.cells])}`, accountExternalId: DEPOT, date: isoDay(f.date),
      amount: 0, currency: "EUR", description: `${label} — ${f.product}`, counterparty: f.product,
      isInternal: true, securityIsin: f.isin, quantity: f.qty, movement: "transfer",
    }, f, seq, {
      securityId: f.isin, name: f.product, quantity: f.qty,
      /* THE LEGS OF AN ISIN CHANGE ARE MARKED so the old identifier's cost follows
         the shares (P4); a spin-off has no partner and carries no mark. */
      ...(leg ? { isinChange: { leg, where: `${DEPOT}|${isoDay(f.date)}` } } : {}),
    });
    names.set(f.isin, f.product);
  };

  /* THE TRANSACTIONS STATEMENT OWNS EVERY ROW THAT CARRIES AN ORDER ID. */
  const occurrences = new Map<string, number>();
  fills.forEach((f, seq) => {
    if (!f.order) return;
    /* A QUANTITY OF ZERO HAS NO PRICE: |value| / 0 is Infinity, and Infinity as a
       price per share is a cost basis the depot rebuild would then multiply. */
    if (f.qty === 0) {
      warnings.push(
        `${orderLabel(f)} has a quantity of zero ` +
        `and was left out, with its fees.`,
      );
      return;
    }
    /* TWO PARTIAL FILLS OF ONE ORDER CAN BE IDENTICAL IN EVERY CELL (the fee is on
       the first only), and the importer drops the second as a re-import. So an
       occurrence number, counted within the content, tells them apart — the file
       is read in one order every time, as n26.ts and amex.ts rely on. */
    const content = digest([f.order, ...f.cells]);
    const n = (occurrences.get(content) ?? 0) + 1;
    occurrences.set(content, n);
    const id = `fill-${content}${n > 1 ? `-${n}` : ""}`;
    /* PER SHARE IN EUROS, derived from the euro value, and not the dollar price
       the file prints. The importer's rebuild costs a position as price ×
       quantity, so a USD price here would put dollars into a euro cost basis —
       the row's own currency is EUR, and a price travels in the currency of its
       row. */
    const price = round6(Math.abs(f.valueEur) / Math.abs(f.qty));
    /* A HUGE BUT FINITE CELL OVERFLOWS WHEN DERIVED: round6 multiplies by 1e6, and the
       depot's cost is price × quantity, rounded to the cent by × 100. Each of those is
       a figure that is later stored, so each is checked, and an Infinity is never one. */
    if (![price, price * Math.abs(f.qty) * 100, f.valueEur * 100, f.total * 100].every(Number.isFinite)) {
      warnings.push(
        `${orderLabel(f)} has a figure too large to ` +
        `price, so it was left out, with its fees.`,
      );
      return;
    }
    emit({
      externalId: id, accountExternalId: DEPOT, date: isoDay(f.date), amount: f.valueEur,
      currency: "EUR", description: `${f.qty > 0 ? "Buy" : "Sell"} — ${f.product}`,
      counterparty: f.product, isInternal: true,
      securityIsin: f.isin, quantity: f.qty, pricePerShare: price, movement: "trade",
    }, f, seq, { securityId: f.isin, name: f.product, quantity: f.qty, pricePerShare: price, amount: f.valueEur });
    names.set(f.isin, f.product);

    for (const [suffix, amount, label] of [
      ["autofx", f.autofx, "AutoFX fee"], ["fee", f.fee, "Transaction fee"],
    ] as const) {
      if (amount === 0) continue;
      needsEuroCash = true;
      emit({
        externalId: `${id}-${suffix}`, accountExternalId: "cash-EUR", date: isoDay(f.date),
        amount, currency: "EUR", description: `${label} — ${f.product}`, counterparty: "Degiro",
      }, f, seq);
    }
    if (Math.abs(f.valueEur + f.autofx + f.fee - f.total) > TOTAL_TOLERANCE) {
      warnings.push(
        `${orderLabel(f)}: its value and fees ` +
        `do not add up to Degiro's Total EUR, so check it against Degiro.`,
      );
    }
  });

  /* THE ROWS WITH NO ORDER ID: corporate actions. ADR-0018 — a split is the
     price feed's to apply, never a Statement's, so a split pair is dropped. */
  let unordered = fills.map((f, seq) => ({ f, seq })).filter(({ f }) => !f.order);
  /* PAIRED WITHIN A BUCKET, NEVER ACROSS THE WHOLE LIST. Both matchers need the same day,
     and the ISIN change the same size, so a candidate partner always shares the bucket
     key; the first match found, in file order, is the one the old whole-list scan found.
     That scan was O(n²) in the rows with no Order ID, which the uploader controls: a
     200 000-row file of them held the event loop for minutes. A real corporate action is
     a handful of legs, so a bucket larger than `PAIRING_BUCKET_CAP` is not one and is left
     unpaired, to be named by the "no Order ID" warning below like any other order-less
     row. That bounds the work at n × the cap. */
  const takePairs = (
    keyOf: (f: Fillrow) => string, match: (a: Fillrow, b: Fillrow) => boolean,
  ) => {
    const buckets = new Map<string, number[]>();
    unordered.forEach(({ f }, idx) => {
      const key = keyOf(f);
      const list = buckets.get(key);
      if (list) list.push(idx); else buckets.set(key, [idx]);
    });
    const taken = new Set<number>();
    const pairs: Array<[typeof unordered[number], typeof unordered[number]]> = [];
    for (let i = 0; i < unordered.length; i++) {
      if (taken.has(i)) continue;
      const bucket = buckets.get(keyOf(unordered[i]!.f))!;
      if (bucket.length > PAIRING_BUCKET_CAP) continue;
      const j = bucket.find((k) => k > i && !taken.has(k) && match(unordered[i]!.f, unordered[k]!.f));
      if (j === undefined) continue;
      pairs.push([unordered[i]!, unordered[j]!]);
      taken.add(i); taken.add(j);
    }
    unordered = unordered.filter((_, idx) => !taken.has(idx));
    return pairs;
  };

  const splits = takePairs((f) => `${f.isin}|${f.date}`, isSplitPair);
  if (splits.length) {
    /* WITH ITS DATE AND RATIO, because this warning is the only check on a
       split the price feed lacks. For a derived depot `reconcilePositions()`
       compares two figures built from the same restated trades, so it agrees
       whatever the split; the reader comparing this line with the feed's
       splits is what catches one missing. */
    const named = splits.map(([a, b]) =>
      `${a.f.product} ${splitLabel(a.f, b.f)} on ${isoDay(a.f.date)}`);
    warnings.push(
      `${plural(splits.length, "split pair")} dropped (${named.join(", ")}). ` +
      `Splits come from the price feed and never from a Statement, so applying them here too ` +
      `would restate the position twice.`,
    );
  }

  for (const [gone, arrived] of takePairs((f) => `${f.date}|${Math.abs(f.qty)}`, isIsinChange)) {
    const [leaving, joining] = gone.f.qty < 0 ? [gone, arrived] : [arrived, gone];
    for (const [{ f, seq }, label, leg] of [
      [leaving, ISIN_CHANGE_OUT, "out"], [joining, ISIN_CHANGE_IN, "in"],
    ] as const) {
      transfer(f, seq, label, label, leg);
    }
  }

  const unclassified: Fillrow[] = [];
  for (const { f, seq } of unordered) {
    if (f.qty > 0 && f.price === 0 && f.valueEur === 0) transfer(f, seq, "spin-off", "Spin-off");
    else unclassified.push(f);
  }
  if (unclassified.length) {
    warnings.push(
      `${plural(unclassified.length, "row")} with no Order ID ` +
      `${unclassified.length === 1 ? "is" : "are"} not a split, an ISIN change or a spin-off, ` +
      `and ${unclassified.length === 1 ? "was" : "were"} left out — their shares are not in your ` +
      `depot: ${[...new Set(unclassified.map((f) => f.product))].join(", ")}.`,
    );
  }

  /* OLDEST FIRST, and the file's newest-first order reversed within a minute.
     The importer rebuilds the depot in the order rows were stored, and an
     outbound movement with no price takes cost at the running average, so it
     has to see the purchases that came before it. */
  out.sort((a, b) => a.at.localeCompare(b.at) || b.seq - a.seq);
  const positions = accumulate(out.flatMap((o) => (o.move ? [o.move] : [])));
  const holdings = held(positions).map((p) =>
    toHolding({ ...p, name: names.get(p.securityId) ?? p.name }, DEPOT));
  const costless = held(positions).filter((p) => p.costUnknown);
  if (costless.length) {
    warnings.push(
      `${plural(costless.length, "position")} gained shares with no price and ` +
      `no cash behind them (an ISIN change or a spin-off), so the cost basis is not known from ` +
      `this file and is understated: ${costless.map((p) => names.get(p.securityId) ?? p.name).join(", ")}.`,
    );
  }

  const accounts: RawAccount[] = [
    { externalId: DEPOT, name: "Degiro depot", kind: "brokerage", currency: "EUR", iban: null },
    ...(needsEuroCash ? [cashAccount("EUR")] : []),
  ];
  return {
    accounts,
    transactions: out.map(({ at: _at, seq: _seq, move: _move, ...t }) => t),
    holdings, warnings,
  };
}

/* ------------------------------ the adapter ------------------------------- */

/** A heading line as compared: lower-cased, trailing empty names dropped. */
const normalHeading = (line: string) => line.replace(/,+$/, "").toLowerCase();

/**
 * The labels this adapter flags internal (the vocabulary's `internal` and `order`
 * kinds), derived from `VOCABULARY` so a new internal line cannot be forgotten here.
 * A stored description is `<label>` or `<label> — <product>`.
 */
const INTERNAL_LABELS = VOCABULARY.filter((v) => v.kind === "internal" || v.kind === "order").map((v) => v.label);

export const degiroAdapter: SourceAdapter = {
  id: "degiro",
  name: "Degiro",
  kind: "csv",
  category: "broker",
  /* The labels Degiro books as internal, AND a corporate action's own-cash line
     (`OWN_ACCOUNT_CORPORATE`), which `parse` emits internal with the raw text after
     the label when no product names it. Leaving the second out let the upgrade
     clear those rows into income until a CSV was re-imported. A line whose product
     replaced that text cannot be recognised and is cleared; a re-import restores it. */
  flagsInternal: (row) =>
    INTERNAL_LABELS.some((l) => row.description === l || row.description.startsWith(`${l} — `))
    || OWN_ACCOUNT_CORPORATE.test(row.description.split(" — ").slice(1).join(" — ")),
  description:
    "Two Statements, in either order: the Account Statement (dividends, withheld tax, " +
    "interest, fees, and one cash balance per currency) and the Transactions Statement " +
    "(the trades that build your depot). A trade in both is counted once.",
  setupHint:
    "In Degiro, set the language to German first — Khipu reads German descriptions. " +
    "Account Statement: Inbox → Account Statement, choose the period, Export → CSV. The " +
    "all-time export and a Monthly one are the same file shape. Transactions Statement: " +
    "Inbox → Transactions, choose the period, Export → CSV. Upload both, unrenamed; " +
    "re-importing an overlap is safe.",
  capabilities: {
    accounts: true, transactions: true, balances: "reports", holdings: "derives", incremental: false,
    /* #47. Gross with its "Dividendensteuer" line beside it, each tax its own line,
       and no German tax deducted by Degiro itself (docs/research/tax-germany-research.md
       § Sources). */
    taxAtSource: { payments: "gross", deductsFor: [], breakdown: "itemised" },
  },

  detect(fileName, head) {
    if (!/\.csv$/i.test(fileName)) return false;
    return shapeOf(readCells(head)) !== null;
  },

  async parse(content: Buffer, fileName: string): Promise<FetchResult> {
    const rows = readCells(content.toString("utf8"));
    const heading = rows[0] ?? [];
    const kind = statementOf(heading.length);
    if (!kind) {
      throw new Error(`${fileName} is not a Degiro Statement: it has ${heading.length} columns, and Degiro writes 12, 17 or 18.`);
    }
    if (normalHeading(heading.join(",")) !== normalHeading(HEADER[kind])) throw new Error(refusal(fileName, kind));
    return kind === "account" ? parseAccountStatement(rows, fileName) : parseTransactionsStatement(rows);
  },
};
