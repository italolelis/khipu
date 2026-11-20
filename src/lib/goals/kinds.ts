import type { AccountKind } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   Which accounts can fund a Goal, and why the rest cannot.

   A `Record<AccountKind, …>` RATHER THAN A SET OF THE ALLOWED ONES, and the
   difference is what happens when a ninth kind is added. A set would silently
   treat it as unfundable — which might be right, and nobody would have decided.
   This fails the build until somebody does, the way `ACCOUNT_KIND_LABEL`
   already does for the same reason. The kind is not cosmetic: it decides
   whether a balance is cash, and a Goal is a claim about cash.

   Each refusal is its own reason rather than a shared "not eligible", because
   they are genuinely different arguments and the picker shows them:

     credit    a card balance is a debt. Money "in" it is money owed, and a Goal
               funded by one would report borrowing as saving.
     pension   a Funded pension's value is its Holdings, not its balance. It is
               provision, which is a different question with its own reading.
     custody   the balance is deliberately not cash — the value is already
               counted as the Holding it belongs to, and reading it here would
               reintroduce exactly the double count that kind exists to prevent.
     other     unclassified by definition, so nothing can be assumed of it.
--------------------------------------------------------------------------- */

/** Why an account of this kind cannot fund a Goal. Null means it can. */
export const FUNDING_REFUSAL: Record<AccountKind, string | null> = {
  checking: null,
  savings: null,
  cash: null,
  /* Uninvested cash at a broker is money that can be pointed at something.
     What is INVESTED there is a Holding and is not this balance. */
  brokerage: null,
  credit: "a card balance is money owed, not money saved",
  pension: "pension provision is read from its holdings, not from its balance",
  custody: "a custody balance is already counted as the holding it belongs to",
  other: "an unclassified account could be anything, so nothing can be assumed of it",
};

export const FUNDABLE_KINDS: ReadonlySet<AccountKind> = new Set(
  (Object.keys(FUNDING_REFUSAL) as AccountKind[]).filter((k) => FUNDING_REFUSAL[k] === null),
);
