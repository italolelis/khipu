import { num, date as toDate } from "../csv";
import type { FetchResult, RawAccount, RawTransaction, SourceAdapter } from "../types";

/* ---------------------------------------------------------------------------
   ING Germany — Umsatzanzeige CSV.

   In web banking: the account → Umsätze → scroll to the bottom of the list →
   CSV. Not available in the mobile app.

   VERIFIED against a year-to-date export.

   THREE THINGS MAKE THIS FILE DIFFERENT FROM EVERY OTHER ADAPTER, and each one
   silently produces wrong data if handled the obvious way.

   1. IT IS NOT UTF-8. The export is Windows-1252, and the only non-ASCII bytes
      in a typical file are 0xE4 (ä) and 0xFC (ü) — which appear in
      "Empfänger", "Währung" and any German counterparty name. Decoding as
      UTF-8 does not throw; it produces U+FFFD, so "Müller GmbH" becomes
      "M?ller GmbH" and then fails to match the categorisation rule the user
      wrote against the correct spelling. Every other adapter here does
      `.toString("utf8")`; this one must not.

   2. THE HEADER IS NOT THE FIRST LINE. Thirteen lines of preamble come first,
      carrying the IBAN, the account name and the current balance. That is
      useful metadata rather than noise, so it is parsed rather than skipped.

   3. THE HEADER HAS A DUPLICATE COLUMN NAME. `Währung` appears twice — once
      for the running balance, once for the amount. A row keyed by header name
      loses the first, which happens to be harmless today because both are EUR
      and last-write-wins picks the one we want. It would stop being harmless
      the moment ING exports a foreign-currency account. Parsed by POSITION.

   THE IDEMPOTENCY KEY IS THE RUNNING BALANCE. ING gives no transaction id, and
   the shared `syntheticId` helper mixes in the row index — which is documented
   in the Trade Republic adapter as the exact thing that breaks when you
   re-export a different date range: the same transaction lands at a different
   index, gets a different key and duplicates. This file offers something
   better. `Saldo` is the balance AFTER the booking, an absolute fact that does
   not depend on which window was exported, and two payments of the same amount
   on the same day necessarily leave different balances behind them. So the key
   is (date, amount, balance) and re-importing overlapping ranges is safe.
--------------------------------------------------------------------------- */

/** ING's own `Buchungstext` vocabulary, from a real export. */
const KNOWN_TYPES = new Set([
  "Lastschrift", "Gutschrift", "Überweisung", "Echtzeitüberweisung",
  // An incoming instant transfer is booked under this compound text. It was
  // missing, so each one raised "unfamiliar Buchungstext" and the warning
  // taught the reader to ignore warnings.
  "Gutschrift Echtzeitüberweisung",
  "Gehalt/Rente", "Entgelt", "Dauerauftrag", "Kartenzahlung", "Bargeldauszahlung",
  "Abschluss", "Storno", "Retoure",
]);

type Parsed = {
  iban: string | null;
  accountName: string;
  balance: number | undefined;
  currency: string;
  /** The date in "Datei erstellt am": the day the Saldo above was true. */
  createdOn: string | undefined;
  headerIndex: number;
  lines: string[];
};

/** Read the preamble and locate the real header row. */
function readPreamble(text: string): Parsed {
  const lines = text.split(/\r?\n/);
  const meta = new Map<string, string[]>();
  let headerIndex = -1;

  for (let i = 0; i < lines.length; i++) {
    const cells = lines[i]!.split(";").map((c) => c.trim());
    // The header is the first row that names the booking date AND an amount.
    if (/^buchung$/i.test(cells[0] ?? "") && cells.some((c) => /^betrag$/i.test(c))) {
      headerIndex = i;
      break;
    }
    if (cells[0]) meta.set(cells[0].toLowerCase(), cells.slice(1));
  }

  const saldo = meta.get("saldo") ?? [];
  // "Datei erstellt am: 26.07.2026 13:38", in the cell after the title. Matched
  // strictly: the lenient `date()` helper falls back to `new Date(...)`, which
  // would read a stray word as a day.
  const preamble = lines.slice(0, headerIndex === -1 ? lines.length : headerIndex).join("\n");
  const created = /Datei erstellt am:?\s*(\d{1,2})\.(\d{1,2})\.(\d{4})/i.exec(preamble);
  return {
    createdOn: created
      ? `${created[3]}-${created[2]!.padStart(2, "0")}-${created[1]!.padStart(2, "0")}`
      : undefined,
    // The IBAN is printed in human groups of four; the app matches on the
    // compact form when detecting transfers between the user's own accounts.
    iban: (meta.get("iban")?.[0] ?? "").replace(/\s+/g, "") || null,
    accountName: meta.get("kontoname")?.[0] || "ING Girokonto",
    balance: num(saldo[0]),
    currency: saldo[1] || "EUR",
    headerIndex,
    lines,
  };
}

/** Stable across export windows: the balance left behind is a fact, not a position. */
function keyFor(date: string, amount: number, balance: number | undefined): string {
  const s = `${date}|${amount.toFixed(2)}|${balance?.toFixed(2) ?? "?"}`;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `ing-${(h >>> 0).toString(36)}`;
}

export const ingAdapter: SourceAdapter = {
  id: "ing",
  name: "ING (DE)",
  kind: "csv",
  country: "DE",
  formats: ["csv"],
  category: "bank",
  description:
    "Umsatzanzeige CSV from web banking. Carries a running balance, so the account's " +
    "balance history is reconstructed alongside the transactions.",
  setupHint:
    "ing.de → Banking → your account → Umsätze → scroll to the bottom of the list → CSV. " +
    "Choose the widest range you can; re-importing an overlap is safe. " +
    "Do not open it in Excel first — saving from Excel rewrites the encoding and the delimiter.",
  capabilities: {
    accounts: true, transactions: true, balances: "reports", holdings: false, incremental: false,
  },

  detect(fileName, head) {
    if (!/\.csv$/i.test(fileName)) return false;
    if (/umsatzanzeige/i.test(fileName)) return true;
    const h = head.toLowerCase();
    return h.includes("umsatzanzeige") || (h.includes("bank;ing") && h.includes("buchung"));
  },

  async parse(content: Buffer, fileName: string): Promise<FetchResult> {
    // Windows-1252, not UTF-8. See the note at the top — decoding wrongly does
    // not throw, it just corrupts every umlaut.
    const text = new TextDecoder("windows-1252").decode(content);
    const warnings: string[] = [];

    const pre = readPreamble(text);
    if (pre.headerIndex === -1) {
      return {
        accounts: [], transactions: [], holdings: [],
        warnings: [
          `${fileName}: no "Buchung … Betrag" header row found. This does not look like an ` +
          `ING Umsatzanzeige export.`,
        ],
      };
    }

    const header = pre.lines[pre.headerIndex]!.split(";").map((c) => c.trim());
    const at = (name: string) =>
      header.findIndex((h) => h.toLowerCase().replace(/[^a-z]/g, "") === name);

    const iDate = at("buchung");
    const iParty = at("auftraggeberempfnger");   // Auftraggeber/Empfänger
    const iType = at("buchungstext");
    const iRef = at("verwendungszweck");
    const iBalance = at("saldo");
    // The two `Währung` columns: the first belongs to Saldo, the second to
    // Betrag. Taken by position because a name lookup silently returns one.
    const iAmount = at("betrag");
    const iCurrency = header.findIndex(
      (h, n) => n > iAmount && h.toLowerCase().replace(/[^a-z]/g, "") === "whrung",
    );

    if (iDate === -1 || iAmount === -1) {
      return {
        accounts: [], transactions: [], holdings: [],
        warnings: [`${fileName}: the header is missing Buchung or Betrag.`],
      };
    }

    const externalId = pre.iban ?? "girokonto";
    // An Extra-Konto (ING's savings account) exports in the same format as the
    // Girokonto, and the adapter hardcoded `checking` for both, so the emergency
    // fund missed it. Read from the Kontoname; the importer applies a kind only
    // to a NEW account, so a reader's own correction is never overwritten.
    const kind = /extra-konto|tagesgeld/i.test(pre.accountName) ? "savings" : "checking";
    const account: RawAccount = {
      externalId,
      name: pre.accountName,
      kind,
      currency: pre.currency,
      iban: pre.iban,
    };

    const transactions: RawTransaction[] = [];
    const seen = new Set<string>();
    let collisions = 0;
    let skipped = 0;

    for (const line of pre.lines.slice(pre.headerIndex + 1)) {
      if (!line.trim()) continue;
      const c = line.split(";").map((x) => x.trim());
      if (c.length < header.length) { skipped++; continue; }

      const date = toDate(c[iDate]);
      const amount = num(c[iAmount]);
      if (!date || amount === undefined) { skipped++; continue; }

      const balance = iBalance === -1 ? undefined : num(c[iBalance]);
      const id = keyFor(date, amount, balance);
      if (seen.has(id)) { collisions++; continue; }
      seen.add(id);

      const type = iType === -1 ? "" : c[iType] ?? "";
      const party = iParty === -1 ? "" : c[iParty] ?? "";
      const ref = iRef === -1 ? "" : c[iRef] ?? "";

      if (type && !KNOWN_TYPES.has(type)) {
        // Not a failure — ING adds types over time. Say so once so a new
        // category of transaction cannot pass unnoticed.
        warnings.push(`Unfamiliar Buchungstext "${type}" — imported, but worth a look.`);
      }

      transactions.push({
        externalId: id,
        accountExternalId: externalId,
        date,
        amount,
        currency: (iCurrency === -1 ? undefined : c[iCurrency]) || pre.currency,
        // The counterparty first: it is what a rule is usually written against,
        // and the reference is often a string of account numbers.
        description: [party, ref].filter(Boolean).join(" — ") || type || "ING transaction",
        counterparty: party || null,
      });
    }

    if (skipped) warnings.push(`${skipped} rows could not be read and were left out.`);
    if (collisions) {
      warnings.push(
        `${collisions} rows share a date, amount and resulting balance with another row and ` +
        `were treated as duplicates. If that looks wrong, say so — it would mean the balance ` +
        `column is not the unique key this adapter assumes.`,
      );
    }
    if (transactions.length && pre.balance === undefined) {
      warnings.push("No balance found in the file header, so the account balance was not set.");
    }

    // Newest first in the file; hand them over oldest first so any downstream
    // running total is built in the order it actually happened.
    transactions.reverse();

    /* THE SALDO IS DATED, OR IT IS NOT STORED. Left undefined, the importer
       stamps an imported balance with TODAY, so a July export entered in August
       reads as a fresh August figure. The Saldo in the preamble was true on the
       day the file was created; where that line is unreadable, the newest
       booking is the latest day it is known to have been true. With neither
       there is nothing to anchor it to, and a balance with no honest date is
       dropped with a warning rather than given today's. */
    if (pre.balance !== undefined) {
      const newest = transactions.length ? transactions[transactions.length - 1]!.date : undefined;
      const asOf = pre.createdOn ?? newest;
      if (asOf) {
        account.balance = pre.balance;
        account.balanceAsOf = asOf;
      } else {
        warnings.push(
          "The file carries a balance but no creation date and no readable booking to date it " +
          "by, so the balance was left out rather than stamped with today.",
        );
      }
    }

    return { accounts: [account], transactions, holdings: [], warnings };
  },
};
