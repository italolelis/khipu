import { money } from "@/lib/format";

/* ---------------------------------------------------------------------------
   MONEY THAT MOVED TO OR FROM AN ACCOUNT KHIPU DOES NOT HOLD, NAMED WHEREVER A
   SAVINGS RATE OR A SURPLUS IS SHOWN.

   A leg whose counterparty is the owner's own name and that no imported account
   pairs with was flagged `own_name` by netting (`lib/transfers.ts`): it is neither
   income nor spending, because it only moved. That is right for the arithmetic and
   leaves the rate blind — a month whose pay arrived in a held account and was
   sent on to one that is not held has a small income and a large "surplus" that
   is simply the part Khipu cannot see. So the amounts are named, with one sentence,
   on every surface that prints the rate (Cashflow, the Overview, the health score
   and the API); and when the gap is most of the month's income the rate is
   withheld outright, because a percentage of a remainder is not a savings rate.

   ONE SENTENCE AND ONE THRESHOLD, HERE, because four surfaces wording or judging it
   four ways is how two of them end up printing a rate the others refuse.
--------------------------------------------------------------------------- */

/** Gross, positive, in `currency` — the base currency the month was read in. */
export type OwnTransfers = { in: number; out: number; currency: string; unconverted?: number };

/**
 * The share of a month's remaining income that the own-name legs may reach, gross
 * (in plus out), before its savings rate is withheld.
 *
 * GROSS IS CONSERVATIVE: a round trip — money out to an account Khipu cannot see
 * and the same sum back — counts in both directions. 0.5 and not 0.25 because at
 * a quarter, half of the complete months withheld on round trips alone; at a half,
 * only a month whose unmatched inflow is about its whole income does.
 */
export const OWN_TRANSFER_GAP_SHARE = 0.5;

/**
 * THE ONE ACTION A SOLE TRADER HAS (ADR-0029). Their business account carries their
 * own name, so a client's payment into it reads as money moved to an account Khipu
 * does not hold and leaves their income, month after month. A Rule scoped to that
 * counterparty with an income Category outranks the own-name guess, so the notice
 * says so rather than leaving a withheld rate to look like a fault.
 */
export const OWN_TRANSFER_REMEDY = "If this is your business paying you, file it as income with a Rule.";

/** The note that goes beside a savings rate or a surplus whose period had own-name legs. */
export function ownTransfersNote(t: OwnTransfers): string {
  return `Moved to or from accounts Khipu does not hold: in ${money(Math.round(t.in), t.currency)}, `
    + `out ${money(Math.round(t.out), t.currency)} this period.`
    + (t.unconverted ? ` ${t.unconverted} transfer ${t.unconverted === 1 ? "has" : "have"} no exchange rate, so the gap could not be assessed.` : "");
}

/**
 * Why a month's savings rate is withheld for its own-name legs, or undefined when it
 * is not. `income` is the REMAINING income — what the income read counted, which
 * already leaves the own-name legs out. A month with none is withheld by the
 * no-income rule before this is asked.
 */
export function ownTransfersWithheld(
  t: OwnTransfers | undefined, income: number,
): string | undefined {
  if (!t) return undefined;
  if (t.unconverted) return "The transfer gap could not be assessed because an exchange rate is missing";
  const gross = t.in + t.out;
  if (!(gross > OWN_TRANSFER_GAP_SHARE * income)) return undefined;
  return `${money(Math.round(gross), t.currency)} moved to or from accounts Khipu does not hold, `
    + `against ${money(Math.round(income), t.currency)} of income Khipu can see: a share of that income `
    + `would not be a savings rate. ${OWN_TRANSFER_REMEDY}`;
}

/** A Variable Category that holds payments to or from the owner's own name, and how many. */
export type OwnNameSpend = { categoryId: string; category: string; count: number };

/**
 * The sentence for the Variable Categories holding own-name payments (ADR-0029: they are
 * spending, because a Category outranks the own-name guess). It names the Category and the
 * count and never an amount: the rows can be in several currencies. It does not say who
 * filed them: a Rule and a hand both file under a Category, and this read does not tell
 * them apart. Empty when there is none, so the caller renders nothing.
 */
export function ownNameSpendingNote(items: readonly OwnNameSpend[]): string {
  if (items.length === 0) return "";
  const named = items
    .map((i) => `${i.category} (${i.count} ${i.count === 1 ? "payment" : "payments"})`)
    .join(", ");
  return `Counted as spending: ${named} to or from your own name, filed in the Variable Bucket. `
    + "If they only move your own money, re-file them.";
}
