import type { FinanceData } from "@/lib/schema";
import { PENSION_ACCOUNT_KINDS } from "@/lib/selectors";

/* ---------------------------------------------------------------------------
   What retirement provision is worth TODAY, listed (khipu-private#60).

   PURE, LIKE `planGoals` BESIDE IT: no scope, no clock, no database. It is the
   surfacing of the split `netWorth` says it owes the reader — a Funded pension
   and a Reported one are summed into one `pensions` figure on different bases,
   and the Retirement reading is the first surface with anywhere to say which is
   which.

   TWO KINDS, AND THEY ARE NOT THE SAME CLAIM.
     reported  the provider's own figure, with the date they gave it. Nothing
               can refresh it, so the date is part of the figure.
     funded    an account of kind `pension` plus the holdings filed under it.
               Valued the way net worth values it — `value`, which is cost until
               something prices it — so this list adds up to the total net worth
               already holds. `marketValue` rides beside it only when EVERY
               holding is priced: a part-priced total set beside a full cost is
               a gain figure that is simply wrong.

   `value` IS COST AND `marketValue` IS WORTH, and a projection grows the second:
   compounding a cost basis forward answers a question nobody asked. `unpriced`
   names the holdings that keep `marketValue` null, so a refusal can name the fund.

   THE SAME PLAN RECORDED TWICE IS A CONFLICT, NOT A SUM. A Reported pension and a
   Funded one whose normalised names match are, almost certainly, one plan typed
   in by hand AND imported as an account: net worth adds both, so the pot is
   counted twice with nothing on screen to betray it. `pensionConflicts` names
   each pair; neither side is dropped (which one is right is the reader's to say,
   and a manual figure outranks a computed one only when somebody has said it is
   the same plan), the Retirement reading and Net worth both say so, and the
   projection REFUSES while one stands.

   NOT A PROJECTION. A projected pot is conditional by construction and is
   never summed with anything; this is only what exists today.

   A FUNDED PENSION WHOSE CASH HAS NO EXCHANGE RATE IS WITHHELD, not shown at
   its holdings alone: the holdings would be a figure that quietly left money
   out, and it is kept out of `total` and named in `excluded` — the treatment
   `netWorth` gives `unconvertible`.
--------------------------------------------------------------------------- */

export type ProvisionItem = {
  id: string;
  name: string;
  basis: "reported" | "funded";
  /** What the reader called the plan's kind (reported), or null (funded). */
  provider: string | null;
  /** Reporting currency, or null with `withheld` saying why. */
  value: number | null;
  /** `YYYY-MM-DD` the provider gave the figure for. Funded pensions have none: they are read live. */
  valueDate: string | null;
  /** Funded only, and only when every holding is priced (cash-only counts as priced). */
  marketValue: number | null;
  /** Funded only: the holdings with no market value, which are why `marketValue` is null. */
  unpriced: string[];
  withheld: string | null;
};

export type PensionConflict = {
  /** The shared, normalised name. */
  plan: string;
  reported: { id: string; name: string };
  funded: { id: string; name: string };
};

/** Case, accents, punctuation and spacing do not make a different plan. */
export const normalisePlanName = (n: string): string =>
  n.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** Every Reported pension that shares a plan name with a Funded one. */
export function conflictsAmong(
  items: Array<{ id: string; name: string; basis: "reported" | "funded" }>,
): PensionConflict[] {
  const funded = items.filter((i) => i.basis === "funded" && normalisePlanName(i.name) !== "");
  return items.filter((i) => i.basis === "reported").flatMap((r) => {
    const key = normalisePlanName(r.name);
    return funded.filter((f) => normalisePlanName(f.name) === key).map((f) => ({
      plan: key, reported: { id: r.id, name: r.name }, funded: { id: f.id, name: f.name },
    }));
  });
}

/** The same check from the read model, for a surface that does not build the provision (net worth). */
export function pensionConflicts(d: Pick<FinanceData, "accounts" | "pensions">): PensionConflict[] {
  return conflictsAmong([
    ...d.pensions.map((p) => ({ id: p.id, name: p.name, basis: "reported" as const })),
    ...d.accounts.filter((a) => PENSION_ACCOUNT_KINDS.has(a.kind))
      .map((a) => ({ id: a.id, name: a.name, basis: "funded" as const })),
  ]);
}

export type Provision = {
  items: ProvisionItem[];
  /** A plan recorded both ways. Both stay in `items` and `total`, as net worth counts them. */
  conflicts: PensionConflict[];
  /** Sum of the items that have a value. Zero when nothing is recorded, which is true. */
  total: number;
  excluded: Array<{ id: string; name: string; reason: string }>;
};

export function provisionFrom(
  d: Pick<FinanceData, "accounts" | "holdings" | "pensions">,
): Provision {
  const items: ProvisionItem[] = [];

  for (const p of d.pensions) {
    items.push({
      id: p.id, name: p.name, basis: "reported", provider: p.kind ?? null,
      value: p.currentValue, valueDate: p.valueDate ?? null, marketValue: null, unpriced: [], withheld: null,
    });
  }

  for (const a of d.accounts.filter((x) => PENSION_ACCOUNT_KINDS.has(x.kind))) {
    const held = d.holdings.filter((h) => h.accountId === a.id);
    /* NO RATE, AND SOMETHING IN IT, IS WITHHELD. A zero balance needs no rate. */
    if (a.baseBalance === null && a.balance !== 0) {
      items.push({
        id: a.id, name: a.name, basis: "funded", provider: null, value: null, valueDate: null,
        marketValue: null, unpriced: [],
        withheld: `no exchange rate available for ${a.currency}, so what is held here `
          + "cannot be stated in your reporting currency",
      });
      continue;
    }
    const cash = a.baseBalance ?? 0;
    const value = held.reduce((s, h) => s + h.value, 0) + cash;
    const unpriced = held.filter((h) => h.marketValue === undefined).map((h) => h.name);
    /* NO HOLDINGS IS NOT UNPRICED: cash alone is worth what it says. */
    const allPriced = unpriced.length === 0;
    items.push({
      id: a.id, name: a.name, basis: "funded", provider: null, value, valueDate: null,
      marketValue: allPriced ? held.reduce((s, h) => s + (h.marketValue ?? 0), 0) + cash : null,
      unpriced, withheld: null,
    });
  }

  return {
    items,
    conflicts: conflictsAmong(items),
    total: items.reduce((s, i) => s + (i.value ?? 0), 0),
    excluded: items.filter((i) => i.value === null)
      .map((i) => ({ id: i.id, name: i.name, reason: i.withheld! })),
  };
}
