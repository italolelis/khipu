import { col, num, parseCsv, date as toDate, type Row } from "../csv";
import type { FetchResult, RawAccount, RawTransaction, SourceAdapter } from "../types";

/* ---------------------------------------------------------------------------
   Wise — per-balance statement CSV.

   In the web app: Transactions → download statement → CSV, per balance. One file
   per balance comes back, so a reader with five balances gets five files.

   VERIFIED against an export with several balances and against
   the live API with a Read-only personal token.

   READ FROM A FILE ALTHOUGH WISE HAS AN API, which is the surprising part and is
   argued in `docs/adr/0002-wise-is-a-statement-source.md`. The short version:
   `/balances` returns 200, the statement endpoint returns 403 with an SCA
   one-time token, and Wise has withdrawn the request-signing that used to clear
   it for personal accounts — so the 403 cannot be satisfied by any code. The two
   other endpoints that do answer are a display feed with formatted-string amounts
   and an outflow-only transfer list, and importing the latter alone counts the
   same money as spending twice.

   FOUR THINGS ABOUT THIS FILE THAT ARE NOT THE OBVIOUS THING:

   1. THE ACCOUNT IDENTITY IS IN THE FILENAME, not the contents. No column names
      the balance; `statement_10000001_EUR_2026-07-01_2026-07-31.csv` does, and
      `10000001` is byte-identical to the id `GET /profiles/{id}/balances`
      returns. So accounts key on that, which is also what lets an API path be
      added later without duplicating every account.

   2. DATES ARE DD-MM-YYYY. `31-07-2026`. The shared `date()` helper accepted `.`
      and `/` only until this adapter arrived; a hyphenated cell fell through to
      `new Date()`, which reads it month-first and then UTC-shifts it, so
      `11-07-2026` became `2026-11-06`. Fixed there rather than here, because it
      was wrong for anyone else who met the format.

   3. `Amount` IS ALREADY THE GROSS BALANCE IMPACT and `Total fees` is beside it,
      not inside it: a transfer reads `Amount −1000.00` with `Total fees 10.46`,
      and `Running Balance` reconciles against the −1000.00. So the transaction is
      stored at Wise's own figure and the fee is left for `transaction_splits`,
      which is the feature for one payment with two purposes. Splitting here would
      break the rule `docs/roadmap.md` § 3.3b states outright.

   4. A REFUNDED ROW HAS NO REVERSING ROW. Wise mutates the original's status
      instead of appending, so `TRANSFER-1700000011` sits at `Amount −350.00`
      with `Status REFUNDED` and nothing anywhere gives the €350 back. Importing
      it overstates spending by the whole amount, so it is skipped and named.

   AN EMPTY STATEMENT IS NOT AN EMPTY FILE, and it still emits its Account. Most
   of a multi-balance export's files can be header-only, and `app/import/actions.ts` rejects a
   parse that yields no transactions and no holdings with "the layout may have
   changed" — which would be a lie about a perfectly good statement for a balance
   that simply had no movement that month. The file still states the balance's id,
   currency and closing figure, and those are worth having.
--------------------------------------------------------------------------- */

/** The 23-column header, by the names Wise actually writes. */
const REQUIRED = ["TransferWise ID", "Date", "Amount", "Currency"] as const;

/**
 * `statement_<balanceId>_<CUR>_<from>_<to>.csv`.
 *
 * The currency is taken from here as well as from the rows, because an empty
 * statement has no rows to take it from and is exactly the case that needs it.
 */
const FILENAME = /^statement_(\d+)_([A-Z]{3})_(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})\.csv$/i;

type FileMeta = { balanceId: string; currency: string; from: string; to: string };

function readFilename(fileName: string): FileMeta | null {
  const m = FILENAME.exec(fileName.replace(/^.*[/\\]/, ""));
  if (!m) return null;
  return { balanceId: m[1]!, currency: m[2]!.toUpperCase(), from: m[3]!, to: m[4]! };
}

/**
 * Movements between the reader's OWN Wise balances, named structurally.
 *
 * Wise says what a row is, so this is a fact rather than the pattern-match the
 * port's comment warns about. A conversion is two rows in two currencies whose
 * amounts differ by the rate, and `findTransfers` pairs across currencies only
 * on a name, which these need not carry — without this the same money is spending
 * in one currency and income in the other.
 */
const OWN_MOVEMENT = new Set([
  "CONVERSION", "INCOMING_CROSS_BALANCE", "OUTGOING_CROSS_BALANCE",
]);

/**
 * A sortable instant for a row, so "the closing balance" is decided by the file
 * rather than by where a row happens to sit in it.
 *
 * `Date` ALONE IS TOO COARSE, and the first day tested had two rows on it: a
 * EUR 1,200 deposit at 18:03 leaving 1200.00, and a EUR 900 transfer at 18:05
 * leaving 300.00. Comparing dates only, the deposit won and the balance came out
 * EUR 900 high — a figure that looks perfectly plausible and reconciles against
 * nothing.
 *
 * Taking the first row instead would also have worked, because Wise writes newest
 * first. That is an assumption about Wise's ordering; `Date Time` is a fact in the
 * row, and the two cost the same.
 */
function instant(day: string, dateTime: string | undefined): string {
  const t = /(\d{2}:\d{2}:\d{2}(?:\.\d+)?)/.exec(dateTime ?? "");
  return `${day}T${t?.[1] ?? "00:00:00.000"}`;
}

/**
 * Wise names Jars with a NON-BREAKING SPACE: the API returns "EUR\u00a0Interest".
 *
 * Written as an escape rather than the character, so this line does not itself
 * contain the invisible byte it exists to remove. It survives `transfers.ts`
 * by luck — `norm` maps it to a space along with every other non-alphanumeric —
 * and does not survive a reader typing "EUR Interest" into a search box, or
 * pasting the name into a rule that then never matches anything.
 */
const tidy = (s: string) => s.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();

/**
 * WHAT A FOREIGN PAYMENT CHARGED, from the Exchange columns (#151).
 *
 * Only `Exchange To Amount` is a figure in the other currency: the file has no
 * `Exchange From Amount`. So a payment OUT of this balance into another currency
 * (a card payment abroad, a transfer to a BRL account) states what was charged,
 * and money converted INTO this balance states nothing — `Exchange To` is then
 * this balance's own currency. The other side would be `Amount ÷ Exchange Rate`,
 * a figure Khipu worked out rather than one Wise stated, so it is not stored.
 *
 * `Exchange To Amount` is net of `Total fees` on a transfer (what the recipient
 * got) and unsigned, so it takes the row's direction, as every original amount
 * does (`RawTransaction.originalAmount`).
 */
function original(row: Row, rowCurrency: string, amount: number):
  Pick<RawTransaction, "originalAmount" | "originalCurrency"> {
  const to = (col(row, "Exchange To") ?? "").trim().toUpperCase();
  const toAmount = num(col(row, "Exchange To Amount"));
  if (!/^[A-Z]{3}$/.test(to) || to === rowCurrency || toAmount === undefined || amount === 0) return {};
  return { originalAmount: Math.sign(amount) * Math.abs(toAmount), originalCurrency: to };
}

export const wiseAdapter: SourceAdapter = {
  id: "wise",
  name: "Wise",
  kind: "csv",
  country: "GB",
  formats: ["csv"],
  category: "bank",
  description:
    "One statement per currency balance. Carries a closing balance and Wise's own " +
    "transaction types, so conversions between your own balances are flagged for you.",
  setupHint:
    /* NOT THE TRANSACTIONS PAGE. Its download is a list of transfers, a different
       file; the statement is under Statements and reports. Wise's own help page
       (help article 2736049, read 2026-10-01) gives this path, and the hint used
       to send readers to the wrong one. Full guide: docs/guides/import/wise.md. */
    "wise.com → your initials → Statements and reports → Statements → Create a statement. "
    + "Select every currency balance, choose CSV. Not the download on the Transactions "
    + "page — that is a list of transfers. Up to 365 days per statement. " +
    "You get one file per balance — upload them all, unrenamed, including the empty ones, " +
    "since each one states what that balance holds. Re-importing an overlap is safe. " +
    "Wise's API cannot supply this: it stopped supporting statement access for " +
    "personal accounts, so the file is the only route.",
  capabilities: {
    accounts: true, transactions: true, balances: "reports", holdings: false, incremental: false,
    /* --- #157 --- */
    /* #151: money out into another currency carries `Exchange To`; a payment from a
       balance already in that currency is in it, so the row's own currency says so. */
    originalAmounts: "records",
    /* --- end #157 --- */
  },

  detect(fileName, head) {
    if (!/\.csv$/i.test(fileName)) return false;
    if (readFilename(fileName)) return true;
    // A renamed file can still be recognised: this header pair is Wise's alone.
    const h = head.toLowerCase();
    return h.includes("transferwise id") && h.includes("running balance");
  },

  async parse(content: Buffer, fileName: string): Promise<FetchResult> {
    const warnings: string[] = [];
    const meta = readFilename(fileName);
    const { rows, headers } = parseCsv(content.toString("utf8"));

    const missing = REQUIRED.filter(
      (r) => !headers.some((h) => h.toLowerCase() === r.toLowerCase()),
    );
    if (missing.length) {
      return {
        accounts: [], transactions: [], holdings: [],
        warnings: [
          `${fileName}: not a Wise statement — the header is missing ${missing.join(", ")}.`,
        ],
      };
    }

    /* The currency: the filename states it and the rows confirm it. An empty
       statement has only the filename, and a renamed file has only the rows. */
    const rowCurrency = rows.length ? col(rows[0]!, "Currency") : undefined;
    const currency = (meta?.currency ?? rowCurrency ?? "EUR").toUpperCase();
    if (meta && rowCurrency && meta.currency !== rowCurrency.toUpperCase()) {
      warnings.push(
        `${fileName} is named for ${meta.currency} but its rows are ${rowCurrency}. ` +
        `The rows were used. Check the file was not renamed.`,
      );
    }

    /* The account key. The filename is the only thing that names the balance, so
       a renamed file falls back to the currency — which is unique among STANDARD
       balances and ambiguous among Jars, hence the warning rather than silence. */
    const externalId = meta?.balanceId ?? `cur-${currency}`;
    if (!meta) {
      warnings.push(
        `${fileName} does not carry Wise's own name, so this balance is identified by its ` +
        `currency instead of its id. If you hold more than one ${currency} balance — a Jar, ` +
        `say — upload the files under their original names so they stay separate.`,
      );
    }

    const transactions: RawTransaction[] = [];
    let skipped = 0, refunded = 0;
    /* The closing balance and the day it was true, chosen by the latest instant
       in the file rather than by position. See `instant` above for why the date
       alone is not enough. */
    let closing: { date: string; at: string; balance: number } | undefined;

    for (const row of rows) {
      const id = col(row, "TransferWise ID");
      const day = toDate(col(row, "Date") ?? col(row, "Date Time"));
      const amount = num(col(row, "Amount"));
      if (!id || !day || amount === undefined) { skipped++; continue; }

      const status = (col(row, "Status") ?? "").toUpperCase();
      const balance = num(col(row, "Running Balance"));
      const at = instant(day, col(row, "Date Time"));
      /* Recorded even for a row skipped below: a refunded transfer's status says
         the value came back, not that the balance printed beside it was untrue. */
      if (balance !== undefined && (!closing || at > closing.at)) {
        closing = { date: day, at, balance };
      }

      /* REFUNDED is not a state a Transaction can hold: the value moved and then
         un-moved, and Wise recorded only the first half. Skipped and named,
         because the alternative is €400 of spending that never happened. */
      if (status === "REFUNDED" || status === "CANCELLED") {
        refunded++;
        warnings.push(
          `${id} (${amount.toFixed(2)} ${currency} on ${day}) is ${status.toLowerCase()} and ` +
          `was left out. Wise marks the original row rather than adding a reversing one, so ` +
          `importing it would count money that came back.`,
        );
        continue;
      }

      const detailType = (col(row, "Transaction Details Type") ?? "").toUpperCase();
      const merchant = tidy(col(row, "Merchant") ?? "");
      const payee = tidy(col(row, "Payee Name") ?? "");
      const payer = tidy(col(row, "Payer Name") ?? "");
      const counterparty = merchant || (amount < 0 ? payee : payer) || null;
      const rowCurrency = (col(row, "Currency") ?? currency).toUpperCase();

      transactions.push({
        externalId: id,
        accountExternalId: externalId,
        date: day,
        /* Wise's own figure, gross of fees. `Total fees` is a separate column and
           deliberately not subtracted — see note 3 at the top. */
        amount,
        currency: rowCurrency,
        description: tidy(col(row, "Description") ?? "") || detailType || "Wise transaction",
        counterparty,
        /* Not an IBAN outside SEPA — a row can read "(260) 12345678-9", a
           Brazilian branch and account. It is still the counterparty's account,
           and it is the only structural link to the receiving bank this file
           carries, so it goes here rather than nowhere. */
        counterpartyIban: col(row, "Payee Account Number") ?? null,
        ...(OWN_MOVEMENT.has(detailType) ? { isInternal: true } : {}),
        ...original(row, rowCurrency, amount),
      });
    }

    /* Named for the currency alone. The institution is stored beside it and
       `institutionLabel` renders it, so "Wise EUR" would print as "Wise · Wise
       EUR"; and every other balance on the page is also a balance, so the word
       adds nothing. A Jar keeps the name Wise gave it — but only the API knows
       that name, so from a file this is the currency either way.

       WHICH MEANS TWO BALANCES IN ONE CURRENCY GET THE SAME NAME: a STANDARD EUR
       balance and an EUR Jar both read "EUR". They are still separate accounts,
       because `externalId` differs, and `AccountsTable` prints that id under the
       name — so they are distinguishable on screen without the id being in the
       name, where it would be noise for the eight readers out of ten who hold one
       balance per currency. */
    const account: RawAccount = {
      externalId,
      name: currency,
      /* `checking`, not `savings`, even though a Jar is one: nothing in the file
         says which this is, and guessing from the balance id would be inventing a
         fact. `LIQUID_KINDS` holds both, so net worth and the liquid total are
         right either way — the cost is confined to how the row is labelled.

         AND THE READER CANNOT CORRECT IT DURABLY, which is worth knowing before
         relying on them to: `importer.ts` sets `name` and `kind` in its
         `onConflictDoUpdate`, so the next import of this file overwrites whatever
         they typed. That is true of every adapter here, not something this one
         introduces, but it is the reason this comment does not say "the reader can
         fix it". */
      kind: "checking",
      currency,
      balance: closing?.balance,
      /* The date the figure was true, which is the end of the window the reader
         chose and not today. Without this the importer stamps `today` and a July
         export reads as an August balance. */
      balanceAsOf: closing?.date ?? meta?.to,
      iban: null,
    };

    if (!rows.length) {
      warnings.push(
        `${fileName} has no transactions in ${meta ? `${meta.from} to ${meta.to}` : "its range"}. ` +
        `The balance was still recorded, so this balance is accounted for rather than missing.`,
      );
    }
    if (closing === undefined && rows.length) {
      warnings.push(`${fileName}: no Running Balance in any row, so no balance was recorded.`);
    }
    if (skipped) {
      warnings.push(`${skipped} rows were missing an id, a date or an amount and were left out.`);
    }
    if (refunded > 3) {
      warnings.push(
        `${refunded} refunded or cancelled rows in one file is unusual — worth checking that ` +
        `Wise has not started using those statuses for partial refunds, which this adapter ` +
        `would then be dropping in full.`,
      );
    }

    /* Wise writes newest first. Hand them over oldest first so anything
       downstream building a running total does it in the order it happened. */
    transactions.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

    return { accounts: [account], transactions, holdings: [], warnings };
  },
};
