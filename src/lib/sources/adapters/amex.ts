import { num, date as toDate, parseCsv, col } from "../csv";
import type { FetchResult, RawAccount, RawTransaction, SourceAdapter } from "../types";

/* ---------------------------------------------------------------------------
   American Express — activity CSV.

   Web only: americanexpress.com → Umsätze → download → CSV.

   VERIFIED against a multi-month export with two cardholders on one
   account.

   THE SIGN IS INVERTED, AND THIS IS THE WHOLE ADAPTER.

   Amex writes a CHARGE as a POSITIVE number and a payment or refund as a
   negative one — the opposite of every bank statement, because the file is
   written from the card issuer's point of view: what you owe them goes up.
   Import it as-is and every purchase becomes income. The totals stay
   plausible, the savings rate improves, and nothing anywhere says the sign is
   backwards. Amounts are negated on the way in.

   NEGATIVE DOES NOT MEAN "PAYMENT". In the verified file, nine rows are
   negative: seven are settlements ("ZAHLUNG/ÜBERWEISUNG ERHALTEN") and two are
   merchant REFUNDS — a partly refunded ticket, and a cancelled 3,30 fare.
   Treating every negative as a settlement would net two genuine refunds out of
   the spending figures. Only the settlement wording is treated as a transfer.

   A CARD IS A LIABILITY, SO A SETTLEMENT IS NOT INCOME. Paying the card from a
   current account moves money between two things the user owns. The bank
   export already records it going out; if the card export records it arriving
   without marking it internal, the same euros are counted as income here and
   as spending there. Cross-checked in testing: Amex shows a settlement on
   one day and the bank export shows the same amount leaving the current
   account a couple of days later. One movement, two files. These rows are
   flagged `isInternal` so they net out.

   THE WHOLE FILE RECONCILES, which is the check that matters: spending net
   of refunds plus settlements equals the sum of the raw Betrag column,
   negated. If a future export stops balancing,
   something in this adapter has started guessing.

   TWO CARDHOLDERS, ONE ACCOUNT. The file carries a `Karteninhaber` and a
   `Konto #` per row — a primary and a supplementary card. They are imported as
   ONE account on purpose: the settlements only ever land on the primary, so
   splitting them would leave the supplementary card's balance climbing forever
   and the primary's looking overpaid. The cardholder is appended to the
   description so a rule can still target one person's spending.
--------------------------------------------------------------------------- */

/* Amex's wording for "you paid us". Everything else negative is a refund.

   THREE PATTERNS AND A CUT, NOT ONE REGEX. This was `(zahlung|überweisung|uberweisung).*(erhalten|dank)`,
   and `.*` runs to the end of the cell and backtracks once per occurrence of the first
   group, so a megabyte of "zahlung zahlung …" with no "erhalten" cost O(n²) and held the
   server's event loop for minutes (the cell is the uploader's, and only the 10 MB file limit
   bounds it). The meaning is unchanged: a first-group word, then a second-group word
   somewhere after it. The earliest first-group word leaves the longest tail, so testing
   the tail after it is exactly equivalent, and each scan is linear. The text has been through
   `tidy` by now, so there is no line break for `.` to stop at. */
const PAYMENT_WORD = /zahlung|überweisung|uberweisung/i;
const RECEIPT_WORD = /erhalten|dank/i;
const SETTLEMENT_PHRASE = /payment\s+received|thank\s+you/i;

function isSettlement(text: string): boolean {
  const first = PAYMENT_WORD.exec(text);
  if (first && RECEIPT_WORD.test(text.slice(first.index + first[0].length))) return true;
  return SETTLEMENT_PHRASE.test(text);
}

/** Collapse the fixed-width padding Amex pads merchant names with. */
const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

/** Deterministic, and stable across export windows. */
function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export const amexAdapter: SourceAdapter = {
  id: "amex",
  name: "American Express",
  kind: "csv",
  country: "DE",
  formats: ["csv"],
  category: "card",
  description:
    "Activity CSV. Charges are re-signed to the app's convention, card settlements are " +
    "netted against the bank account that paid them, and merchant refunds are kept as refunds.",
  setupHint:
    "americanexpress.com → Umsätze → pick the period → download → CSV. Web only; the app " +
    "does not export. Do not open it in Excel first.",
  // A settlement is flagged on the merchant text alone, so a stored row answers it.
  flagsInternal: (row) => isSettlement(tidy(row.counterparty ?? row.description)),
  capabilities: {
    /* `"derives"` IS TRUE OF THE EXPORT AND STILL PRODUCES NOTHING TODAY, and
       both halves are worth stating. A card statement is a complete ledger of its
       period, which is what this field means. What refuses Amex is one level down
       in `lib/balances.ts`: a card opens on a PURCHASE rather than a deposit, so
       there is no cheap evidence that the stored history reaches its opening —
       394 rows here start at a €2.33 purchase on a card years older than them.
       The day this source hands over a current account, it derives. */
    accounts: true, transactions: true, balances: "derives", holdings: false, incremental: false,
  },

  detect(fileName, head) {
    if (!/\.csv$/i.test(fileName)) return false;
    if (/amex|american.?express/i.test(fileName)) return true;
    const h = head.toLowerCase();
    // The German header is distinctive: no other export here has Karteninhaber.
    return h.includes("karteninhaber") || (h.includes("card member") && h.includes("account #"));
  },

  async parse(content: Buffer, fileName: string): Promise<FetchResult> {
    // UTF-8, unlike the ING export. Verified: the only non-ASCII sequences are
    // C3 9C and C3 BC, i.e. Ü and ü correctly encoded.
    const { rows } = parseCsv(content.toString("utf8"));
    const warnings: string[] = [];
    if (!rows.length) {
      return { accounts: [], transactions: [], holdings: [], warnings: [`${fileName}: no rows.`] };
    }

    const first = rows[0]!;
    const hasShape =
      col(first, "Datum", "Date") !== undefined && col(first, "Betrag", "Amount") !== undefined;
    if (!hasShape) {
      return {
        accounts: [], transactions: [], holdings: [],
        warnings: [`${fileName}: no Datum/Betrag columns. This does not look like an Amex export.`],
      };
    }

    /* One account, deliberately — see the note above. The card numbers are put
       in the NAME rather than the id so that adding a supplementary card does
       not silently create a second account and split the history. */
    const cards = new Set<string>();
    const externalId = "amex";

    const transactions: RawTransaction[] = [];
    /* Amex gives no transaction id and no running balance, so the key is the
       content. Two genuinely identical charges on one day — the same coffee
       twice — would collide, so repeats within a single (date, merchant, card,
       amount) group get an occurrence number.

       Scoped to the GROUP, never to the file. A global row index is what
       breaks on re-export: the same charge lands at a different index in a
       different window and imports again as new. An occurrence number within
       a day's identical charges is the same in every export that contains
       that day. */
    const occurrences = new Map<string, number>();
    let skipped = 0;
    let settlements = 0;
    let refunds = 0;

    for (const row of rows) {
      const date = toDate(col(row, "Datum", "Date"));
      const raw = num(col(row, "Betrag", "Amount"));
      if (!date || raw === undefined) { skipped++; continue; }

      const merchant = tidy(col(row, "Beschreibung", "Description") ?? "");
      const holder = tidy(col(row, "Karteninhaber", "Card Member") ?? "");
      const card = tidy(col(row, "Konto #", "Account #", "Kartennummer") ?? "");
      if (card) cards.add(card);

      const settlement = isSettlement(merchant);
      if (settlement) settlements++;
      else if (raw < 0) refunds++;

      const groupKey = `${date}|${merchant}|${card}|${raw.toFixed(2)}`;
      const n = (occurrences.get(groupKey) ?? 0) + 1;
      occurrences.set(groupKey, n);

      transactions.push({
        externalId: `amex-${hash(groupKey)}${n > 1 ? `-${n}` : ""}`,
        accountExternalId: externalId,
        date,
        // NEGATED. Amex counts up what you owe; the app counts money leaving.
        amount: -raw,
        currency: "EUR",
        description: holder ? `${merchant} · ${holder}` : merchant,
        counterparty: merchant || null,
        // A settlement is the bank account paying this card. Both sides of it
        // are in the data, so it must net out rather than count twice.
        isInternal: settlement || undefined,
      });
    }

    const account: RawAccount = {
      externalId,
      name: cards.size
        ? `American Express (${[...cards].sort().join(", ")})`
        : "American Express",
      /* "credit", not "checking" and not "other".
         Two things follow from the kind, and both are wrong otherwise: a card
         balance is money OWED, so it must never land in the liquid-cash
         bucket; and NOTHING ON A CARD IS INCOME. Every positive is either a
         settlement (already internal) or a merchant refund, so the rollup
         treats card credits as negative spending rather than as earnings. */
      kind: "credit",
      currency: "EUR",
      iban: null,
    };

    if (skipped) warnings.push(`${skipped} rows had no readable date or amount and were left out.`);
    if (cards.size > 1) {
      warnings.push(
        `${cards.size} cards on this account (${[...cards].sort().join(", ")}) imported together, ` +
        `because settlements only land on the primary card. The cardholder is on each row, so a ` +
        `rule can still split spending by person.`,
      );
    }
    if (settlements) {
      warnings.push(
        `${settlements} card settlements marked as internal transfers, so they do not count as ` +
        `income. Make sure the account that paid them is imported too, or the money will look ` +
        `like it left without arriving.`,
      );
    }
    if (refunds) warnings.push(`${refunds} merchant refunds kept as refunds, not as payments.`);

    transactions.sort((a, b) => a.date.localeCompare(b.date));
    return { accounts: [account], transactions, holdings: [], warnings };
  },
};
