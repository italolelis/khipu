/* ---------------------------------------------------------------------------
   What this section is about, in one place both sides can import.

   Subscriptions, memberships and policies: things you signed up to and could
   stop. That is also exactly the set where a notice period is worth knowing,
   which is why the page is built around it.

   Rent, childcare and the electricity bill recur too, and they are CASHFLOW —
   already reported there, with no decision attached. Mixing them in turned the
   page into a list of everything that leaves the account, which is a different
   and much less useful thing.

   A pure module with no database import, because the view is a client component
   and pulling `lib/subscriptions` into the browser bundle would drag
   better-sqlite3 with it — the build then fails on a bare `Can't resolve 'fs'`
   with no clue why. Same trap as `preferences.ts`; see AGENTS.md.
--------------------------------------------------------------------------- */

export const KIND_LABEL: Record<string, string> = {
  subscription: "Subscription",
  membership: "Membership",
  insurance: "Insurance",
  bill: "Bill",
  other: "Other",
};

/** The kinds this page is for. Everything else is a recurring cost, not a choice. */
export const PRIMARY_KINDS = new Set(["subscription", "membership", "insurance"]);

export const isPrimaryKind = (kind: string) => PRIMARY_KINDS.has(kind);
