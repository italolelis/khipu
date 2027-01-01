import type { FinanceData } from "@/lib/schema";
import { LIQUID_KINDS } from "@/lib/schema";
import { PENSION_ACCOUNT_KINDS, portfolioHoldings, type NetWorth } from "@/lib/selectors";

/* ---------------------------------------------------------------------------
   What the total is made of, by how soon each part could be used.

   PURE, and it adds nothing up: every amount is one `netWorth()` already returned, so the
   table and the bar above it cannot disagree. What is counted here is only the words
   beside each: how many accounts, positions or contracts the amount is made of.
--------------------------------------------------------------------------- */

export type OwnedKey = "cash" | "investments" | "property" | "pension";

export type UsableRow = {
  key: OwnedKey;
  /** How soon it could be spent. Not advice about whether to. */
  when: string;
  what: string;
  madeOf: string;
  amount: number;
  /** Percent of everything owned. */
  share: number;
};

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export function usableRows(d: FinanceData, nw: NetWorth): UsableRow[] {
  const cash = d.accounts.filter((a) => LIQUID_KINDS.has(a.kind) && !a.balanceWithheld).length;
  const held = portfolioHoldings(d);
  const brokers = new Set(held.map((h) => h.accountId).filter(Boolean)).size;
  const brokerCash = d.accounts.some((a) => a.kind === "brokerage" && (a.baseBalance ?? 0) > 0);
  const properties = d.properties.filter((p) => p.baseValue != null);
  const valued = properties.filter((p) => p.valueBasis === "valuation").length;
  const funded = d.accounts.filter((a) => PENSION_ACCOUNT_KINDS.has(a.kind)).length;

  const rows: Omit<UsableRow, "share">[] = [
    { key: "cash", when: "Today", what: "Cash", amount: nw.liquid, madeOf: n(cash, "bank account") },
    {
      key: "investments", when: "In a few days", what: "Investments", amount: nw.investmentsValue,
      madeOf: held.length === 0 ? "Cash at a broker"
        : `${n(held.length, "position")}${brokers > 1 ? ` at ${brokers} brokers` : ""}${brokerCash ? ", and cash" : ""}`,
    },
    {
      /* WHICH OF THE TWO CLAIMS IT IS, because they are different ones: what a property cost
         is a fact and what it would fetch is not (`netWorth`, `valueBasis`). */
      key: "property", when: "In months", what: "Property", amount: nw.property,
      madeOf: `${n(properties.length, "property", "properties")}, ${valued === 0 ? "at what it cost"
        : valued === properties.length ? "at the valuation you chose" : `${valued} at a valuation, ${properties.length - valued} at cost`}`
        .replace("at what it cost", properties.length === 1 ? "at what it cost" : "at what they cost"),
    },
    { key: "pension", when: "At retirement", what: "Pension", amount: nw.pensions, madeOf: n(funded + d.pensions.length, "contract") },
  ];
  const total = rows.reduce((s, r) => s + Math.max(r.amount, 0), 0);
  return rows.filter((r) => r.amount !== 0).map((r) => ({ ...r, share: total > 0 ? (Math.max(r.amount, 0) / total) * 100 : 0 }));
}

/**
 * How much of the property is the reader's, or null when there is nothing to split: no
 * property, no loan on one, or a loan or a value with no exchange rate (which `netWorth`
 * already names as left out).
 */
export function propertyShare(d: FinanceData): {
  value: number; owed: number; yours: number; pct: number;
  /** The property's own name when there is one, and null for several. */
  name: string | null; atCost: boolean;
} | null {
  const ids = new Set(d.properties.map((p) => p.id));
  const loans = d.loans.filter((l) => l.propertyId !== null && ids.has(l.propertyId));
  if (!loans.length || loans.some((l) => l.baseOutstanding == null) || d.properties.some((p) => p.baseValue == null)) return null;
  const value = d.properties.reduce((s, p) => s + p.baseValue!, 0);
  const owed = loans.reduce((s, l) => s + l.baseOutstanding!, 0);
  if (value <= 0 || owed <= 0) return null;
  return {
    value, owed, yours: value - owed, pct: ((value - owed) / value) * 100,
    name: d.properties.length === 1 ? d.properties[0]!.name : null,
    atCost: d.properties.every((p) => p.valueBasis !== "valuation"),
  };
}
