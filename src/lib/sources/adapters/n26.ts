import { col, num, parseCsv, date as toDate } from "../csv";
import type { FetchResult, RawAccount, RawTransaction, SourceAdapter } from "../types";

/* ---------------------------------------------------------------------------
   N26 — the transactions CSV.

   VERIFIED against a multi-month export covering
   the main account and one Space. Only its shape is recorded here: no names,
   counterparties, IBANs or amounts.

   NOTHING ELSE HAD TO CHANGE. UTF-8 with no BOM, comma-delimited, ISO dates in
   both date columns, dot decimals with no thousands separator even on
   four-figure rows. `parseCsv`, `col`, `num` and `date` already read all of
   it. What makes this file hard is what it leaves out: no transaction id, no
   running or closing balance, and not even the holder's own IBAN. On top of
   that, one file covers every Space at once. Six things follow from that, and
   each produces a plausible wrong figure if it is handled the obvious way.

   1. `Account Name` IS THE ONLY IDENTITY A SPACE HAS. Each distinct name
      becomes one account, keyed on that name, because nothing else in the file
      names it. The filename is a random UUID and identifies nothing.
      THE CONSEQUENCE: RENAMING A SPACE IN N26 SPLITS ITS HISTORY. The next
      import starts a new account under the new name, and the old one stops
      receiving rows. Wise has the same weakness with its filename, and it
      states it rather than hiding it. So does this file.

   2. A MOVE BETWEEN SPACES IS IN THE FILE TWICE, AND BOTH LEGS ARE INTERNAL,
      but only once the second leg has been found. Main → Space is a
      `Debit Transfer` on the main account, mirrored by a `Credit Transfer` on
      the Space: same booking date, `Account Name` and `Partner Name` swapped,
      amount negated, no `Partner Iban` on either side. In the verified file,
      318 of 318 such legs pair on the same day, and most of them are
      round-ups. Nothing outside this adapter can catch them:
      `own.has(counterpartyIban)` in the importer has no IBAN to match on, and
      `findTransfers` finds nothing to corroborate a pair that names no
      institution and no account holder. Left unflagged, every round-up is
      spending on the main account and income on the Space. Both totals grow
      by the same amount, and every figure still looks plausible.
      THE PAIRED LEG IS THE EVIDENCE, NOT THE NAME. The port says "a false
      positive silently erases real spending", and a Space called "Holiday"
      can share its name with a real person or shop. So a row is flagged only
      when its mirror is in the same file. A row that names a Space but has no
      mirror stays counted, and a warning says how many there were.

   3. THERE IS NO ID, AND IDENTICAL ROWS ARE REAL. The verified file has 14
      groups of rows that match in all eleven columns: twelve are round-up legs
      and two are same-day card payments to one merchant for one amount. A bare
      content hash would merge each pair into one row and lose real spending. A
      row index changes when the export window changes, which AGENTS.md
      forbids. ING's `(date, amount, running balance)` key needs a balance
      column, and this file has none. So the key is Amex's: a hash of the row's
      content, plus an occurrence number counted WITHIN that content group and
      never within the file. Because an export covers whole days, the same
      group has the same members in any export that contains its day.

   4. `Amount (EUR)` IS ALREADY SIGNED. `Original Amount` IS NOT. Every
      `Presentment` (card payment) is negative and every `Credit Transfer` is
      positive, from the holder's point of view. `Original Amount` is always
      positive. The amount is stored exactly as N26 wrote it, and neither a
      sign nor a figure is ever taken from `Original Amount`. This is the same
      trap as the broker sell quantities in AGENTS.md § Broker data.

   5. THE CURRENCY IS IN THE HEADER, NOT IN THE ROWS. It is read from
      `Amount (XXX)` and never hard-coded. On a card payment abroad,
      `Amount (EUR)` is what left the account, and in the verified file
      `Original Amount × Exchange Rate` equals it on every foreign row. So the
      account-currency figure is booked, and the original amount and currency
      go into the description to keep the row readable, and into the row's
      original amount and currency (#151). They do not become the row's
      currency, because it would then disagree with its account's. N26 repeats
      Original Amount on domestic card payments too (`4.5 EUR` beside `-4.5`),
      so a row is foreign only when the original currency is not the account's.

   6. BOOKING DATE, NOT VALUE DATE. 34 verified rows differ between the two
      dates by a day, and most are card payments valued the day before they
      were booked. `Booking Date` is the day the account moved, and it matches
      what ING calls `Buchung`.

   NO BALANCE, AND IT STAYS A DASH. `balances: "derives"` is the honest
   description: each Space's rows are a complete ledger of that pot, and
   `false` would claim there is no cash in it. `lib/balances.ts` still refuses
   the verified file, for three independent reasons: the Source has two cash
   accounts (precondition 2); the main account opens on a card payment
   (precondition 5); and the Space opens on a round-up deposit but its window
   nets negative (precondition 5 again). The last case is exactly the partial
   history that the old "first movement is inbound" guard let through.
   `n26.test.ts` pins all three.

   OUT OF SCOPE: TRANSFERS INTO N26 FROM ANOTHER BANK. The file never states
   the holder's own N26 IBAN, so, say, a transfer from ING into N26 is not caught by
   the own-IBAN check on the ING side. It falls back to `findTransfers`
   corroboration. A transfer OUT of N26 to another imported bank is caught,
   because `Partner Iban` carries that bank's IBAN.

   NOT VERIFIED, AND NOT CLAIMED: a localised export, the older N26 layout
   (`Date, Payee, Account number, …`), whether an export can cover a single
   Space, and how a shared Space's other member appears. `detect` and the
   header check accept only the verified English header. An alias waits for a
   real sample.
--------------------------------------------------------------------------- */

/** `Amount (EUR)`. The column name is the only place the currency is written. */
const AMOUNT_COLUMN = /^amount \(([a-z]{3})\)$/i;

/** N26's `Type` vocabulary, from the verified export. */
const KNOWN_TYPES = new Set([
  "Debit Transfer", "Credit Transfer", "Presentment", "Direct Debit", "MoneyBeam", "Fee",
]);

/** One verified partner name carried its own padding; collapse it, as Amex does. */
const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

const cents = (n: number) => Math.round(n * 100);

/**
 * Deterministic, and stable across export windows.
 *
 * TWO 32-BIT LANES RATHER THAN AMEX'S ONE. The importer's unique index is
 * `(account_id, external_id)`, so two different rows that hash alike do not
 * fail. The second one silently lands on the first as "already present".
 * A Space here accumulates hundreds of round-up legs a year, and a 32-bit
 * key's birthday odds are small but not nothing. A second lane costs one line.
 */
function hash(s: string): string {
  let a = 5381, b = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = ((a << 5) + a + c) | 0;
    b = Math.imul(b ^ c, 0x01000193);
  }
  // Padded to a fixed width so the two lanes cannot run into each other.
  return (a >>> 0).toString(36).padStart(7, "0") + (b >>> 0).toString(36).padStart(7, "0");
}

type Row = {
  date: string;
  account: string;
  amount: number;
  partner: string;
  partnerIban: string;
  type: string;
  ref: string;
  original?: { amount: number; currency: string };
};

/**
 * The leg's identity as one side of a move, and the identity its mirror must have.
 *
 * The payment reference is part of it. Every verified pair carries the same
 * reference on both legs, and requiring it can only leave a leg unpaired,
 * counted and named. That is the safe direction.
 */
const legKey = (r: Row) => `${r.date}|${r.account}|${r.partner}|${cents(r.amount)}|${r.ref}`;
const mirrorKey = (r: Row) => `${r.date}|${r.partner}|${r.account}|${-cents(r.amount)}|${r.ref}`;

export const n26Adapter: SourceAdapter = {
  id: "n26",
  name: "N26",
  kind: "csv",
  country: "DE",
  formats: ["csv"],
  category: "bank",
  description:
    "Transactions CSV. One file covers every Space. Each Space becomes its own account, " +
    "and moves between them are netted out when both legs are in the file.",
  setupHint:
    /* No click path. The issue that added this adapter (khipu-private#352) asks that the
       steps come from the reporter's own route through N26, not from N26's
       help centre quoted from memory, and that route is not recorded yet. This
       hint says what the reader needs to know about the FILE instead. */
    "Export your N26 transactions as CSV, covering every Space and the longest period N26 " +
    "offers. Upload the file as it downloaded; its name is a random string, so Khipu " +
    "recognises it by its columns. Re-importing an overlap is safe. Renaming a Space in " +
    "N26 starts a new account on the next import, because the file names a Space only by " +
    "its name.",
  capabilities: {
    accounts: true, transactions: true, balances: "derives", holdings: false, incremental: false,
    /* --- #157 --- */
    /* #151: the export's Original Amount column. */
    originalAmounts: "records",
    /* --- end #157 --- */
  },

  detect(fileName, head) {
    if (!/\.csv$/i.test(fileName)) return false;
    /* The header alone, because the filename carries nothing. `Partner Iban`
       is in no other export here. The other three keep a different bank's
       statement that happens to say "Partner" from being claimed.
       `n26.test.ts` checks it in both directions, against every other file
       adapter. */
    const first = head.replace(/^﻿/, "").split(/\r?\n/, 1)[0]!.toLowerCase();
    return first.includes("partner iban") && first.includes("account name")
      && first.includes("booking date") && /amount \([a-z]{3}\)/.test(first);
  },

  async parse(content: Buffer, fileName: string): Promise<FetchResult> {
    const { rows, headers } = parseCsv(content.toString("utf8"));
    const warnings: string[] = [];

    const amountHeader = headers.find((h) => AMOUNT_COLUMN.test(h));
    const missing = ["Booking Date", "Account Name"]
      .filter((r) => !headers.some((h) => h.toLowerCase() === r.toLowerCase()));
    if (!amountHeader) missing.push("Amount (…)");
    if (missing.length) {
      return {
        accounts: [], transactions: [], holdings: [],
        warnings: [
          `${fileName}: the header is missing ${missing.join(", ")}. This does not look like an ` +
          `N26 export.`,
        ],
      };
    }
    // Point 5: the account currency comes from the column name, never a constant.
    const currency = AMOUNT_COLUMN.exec(amountHeader!)![1]!.toUpperCase();

    const parsed: Row[] = [];
    let skipped = 0;
    for (const row of rows) {
      // Point 6: the day the account moved, not the day the payment was valued.
      const date = toDate(col(row, "Booking Date"));
      // Point 4: signed by N26 already. Never re-signed, never from Original Amount.
      const amount = num(col(row, amountHeader!));
      const account = tidy(col(row, "Account Name") ?? "");
      if (!date || amount === undefined || !account) { skipped++; continue; }

      const originalCurrency = (col(row, "Original Currency") ?? "").toUpperCase();
      const originalAmount = num(col(row, "Original Amount"));
      parsed.push({
        date, account, amount,
        partner: tidy(col(row, "Partner Name") ?? ""),
        // Compact, the form the importer matches own accounts on.
        partnerIban: (col(row, "Partner Iban") ?? "").replace(/\s+/g, "").toUpperCase(),
        type: tidy(col(row, "Type") ?? ""),
        ref: tidy(col(row, "Payment Reference") ?? ""),
        ...(originalCurrency && originalCurrency !== currency && originalAmount !== undefined
          ? { original: { amount: originalAmount, currency: originalCurrency } }
          : {}),
      });
    }

    /* Point 1: one account per Space, in the order the file first mentions
       each one. */
    const spaces = [...new Set(parsed.map((r) => r.account))];
    const isSpace = new Set(spaces);

    /* Point 2: a leg is internal only when its mirror is in this file.

       COUNTED, NOT MERELY LOOKED UP, because identical legs are real (point
       3). Two identical round-ups on one day are two legs on each side. If
       only one of the two mirrors survived, flagging both would erase a real
       movement. So each group can pair at most as many legs as its mirror
       group has. */
    const isLeg = (r: Row) => r.partner !== r.account && isSpace.has(r.partner) && !r.partnerIban;
    const legs = new Map<string, number>();
    for (const r of parsed) if (isLeg(r)) legs.set(legKey(r), (legs.get(legKey(r)) ?? 0) + 1);
    const budget = new Map<string, number>();
    for (const r of parsed) {
      if (!isLeg(r) || budget.has(legKey(r))) continue;
      budget.set(legKey(r), Math.min(legs.get(legKey(r)) ?? 0, legs.get(mirrorKey(r)) ?? 0));
    }

    const transactions: RawTransaction[] = [];
    /* Point 3: scoped to the content group, never to the file. */
    const occurrences = new Map<string, number>();
    const unfamiliar = new Map<string, number>();
    let paired = 0, unpaired = 0, foreign = 0;

    for (const r of parsed) {
      let internal = false;
      if (isLeg(r) && (budget.get(legKey(r)) ?? 0) > 0) {
        budget.set(legKey(r), budget.get(legKey(r))! - 1);
        internal = true;
        paired++;
      } else if (isSpace.has(r.partner) && r.partner !== r.account) {
        // Names a Space and is still counted. Either the mirror is missing or
        // the row carried an IBAN. Either way it is not evidence of a move.
        unpaired++;
      }

      if (r.type && !KNOWN_TYPES.has(r.type)) unfamiliar.set(r.type, (unfamiliar.get(r.type) ?? 0) + 1);

      const groupKey = [r.account, r.date, r.amount.toFixed(2), r.partner, r.partnerIban, r.type, r.ref].join("|");
      const n = (occurrences.get(groupKey) ?? 0) + 1;
      occurrences.set(groupKey, n);

      /* The original figure is kept on the row so a card payment abroad still
         reads as what it was. It is description only; point 5 says why. */
      let description = [r.partner, r.ref].filter(Boolean).join(" — ") || r.type || "N26 transaction";
      if (r.original) {
        foreign++;
        description += ` · ${r.original.amount.toFixed(2)} ${r.original.currency}`;
      }

      transactions.push({
        externalId: `n26-${hash(groupKey)}${n > 1 ? `-${n}` : ""}`,
        accountExternalId: r.account,
        date: r.date,
        amount: r.amount,
        currency,
        description,
        counterparty: r.partner || null,
        counterpartyIban: r.partnerIban || null,
        ...(internal ? { isInternal: true } : {}),
        /* #151: the figure itself, as N26 states it, with the row's direction.
           Point 4: Original Amount is unsigned, so the sign is the booked
           amount's and never the column's. A zero booked amount moved nothing,
           so there is no direction to give it. */
        ...(r.original && r.amount !== 0
          ? { originalAmount: Math.sign(r.amount) * Math.abs(r.original.amount), originalCurrency: r.original.currency }
          : {}),
      });
    }

    const accounts: RawAccount[] = spaces.map((name) => ({
      /* The name is the key and the label, and point 1 says what that costs.
         The institution is stored beside it, so "N26 Main Account" would print
         as "N26 · N26 Main Account". */
      externalId: name,
      name,
      /* `checking` for every Space, for the reason `wise.ts` gives for a Jar:
         nothing in the file says a Space is savings. `importer.ts` sets the
         kind only when the account is new, so a reader who reclassifies a
         Space keeps that choice. */
      kind: "checking",
      currency,
      iban: null,
    }));

    if (!rows.length) warnings.push(`${fileName}: no rows.`);
    if (skipped) {
      warnings.push(`${skipped} rows had no readable booking date, account or amount and were left out.`);
    }
    if (paired) {
      warnings.push(
        `${paired / 2} moves between N26 Spaces marked as internal transfers. Both legs of each ` +
        `are in this file, so they count as neither spending nor income.`,
      );
    }
    if (unpaired) {
      warnings.push(
        `${unpaired} rows name another Space in this file but have no matching leg on the other ` +
        `side, so they were left counted as spending or income. If they are moves between your ` +
        `own Spaces, this export is missing the other side.`,
      );
    }
    /* ONCE PER TYPE, WITH A COUNT. ING pushes its equivalent from inside the
       row loop, and `warnings.ts` has to collapse the repeats afterwards. */
    for (const [type, n] of unfamiliar) {
      warnings.push(`Unfamiliar Type "${type}" on ${n} row${n === 1 ? "" : "s"}. Imported with N26's own sign, but worth a look.`);
    }
    if (foreign) {
      warnings.push(
        `${foreign} rows were originally in a different currency. The settled ${currency} amount ` +
        `is stored, and the original amount and currency are kept beside it.`,
      );
    }

    /* The verified file is oldest first with one row out of order. Sorted
       here, stably, so anything building a running total downstream does it
       in the order it happened. */
    transactions.sort((a, b) => a.date.localeCompare(b.date));
    return { accounts, transactions, holdings: [], warnings };
  },
};
