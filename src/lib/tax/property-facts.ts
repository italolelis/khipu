/* ---------------------------------------------------------------------------
   THE PROPERTY FACTS A TAX YEAR READS (#48, ADR-0036).

   ONE BATCHED READ PER PACK. `getTaxYears` builds every year's pack, so a rule
   that queried per line would be a loop of queries inside a loop of years. The
   tables read here are bounded by human effort (a row is a flat, an invoice, a
   loan), the same argument `lib/property` makes for reading them whole, so this
   is five reads for any number of properties and the rules fold what they are
   handed.

   EVERY AMOUNT IS CONVERTED HERE, AT ITS OWN DATE, AND A MISSING RATE IS A GAP
   NAMED ON THE PROPERTY, NEVER AN UNCONVERTED NUMBER. A cost is converted at the
   day it was paid and a loan's interest at the end of the year (its schedule is
   by year, so the year-end rate is the one rate that exists for it, and the
   workings of the figure do not claim more). Summing a real quote and a euro one
   is the failure that looks fine; a rule never sees one.

   WHAT THIS DOES NOT DECIDE. Which line a cost goes on, what is deductible and
   what is capitalised are the German pack's (`germany-property.ts`) and the Cost
   kind's (`lib/property/kinds`); this only reads and converts.
--------------------------------------------------------------------------- */

import { convert, loadFxRates } from "@/lib/money/currency";
import { round2 } from "@/lib/utils";
import { loanSchedule, proposalsAmong, unclaimedCharges, type UnclaimedRows } from "@/lib/property";
import type { CostProposal } from "@/lib/property/detect";
import { costKind, purposeOf } from "@/lib/property/kinds";
import type { Scope } from "@/lib/scope";
import type { PropertyTaxFact } from "./types";

const WITHHELD_WHY: Record<string, string> = {
  "no-terms": "it has no agreed term or first payment date",
  "nothing-drawn": "nothing has been drawn on it yet",
};

/**
 * The reads every year's property facts share: the tables, the rates and each
 * loan's schedule, which is by year already. Read once per Operation, so the
 * years list does not repeat four reads and a schedule per loan for every year it
 * lists. Memoised per caller, never at module level: it would outlive the import
 * that changed it.
 */
export type PropertyReads = () => Promise<{
  props: Awaited<ReturnType<Scope["store"]["properties"]["list"]>>;
  costs: Awaited<ReturnType<Scope["store"]["properties"]["costs"]>>;
  loans: Awaited<ReturnType<Scope["store"]["loans"]["list"]>>;
  rates: Awaited<ReturnType<typeof loadFxRates>>;
  schedule(loanId: number): ReturnType<typeof loanSchedule>;
  /** What the property's pack recognises in the unclaimed transactions: once per property, whatever the years. */
  proposals(propertyId: number): Promise<CostProposal[]>;
}>;

export function propertyReads(scope: Scope): PropertyReads {
  let base: ReturnType<PropertyReads> | undefined;
  const schedules = new Map<number, ReturnType<typeof loanSchedule>>();
  const proposals = new Map<number, Promise<CostProposal[]>>();
  let charges: Promise<UnclaimedRows> | undefined;
  return () => (base ??= Promise.all([
    scope.store.properties.list(),
    scope.store.properties.costs(),
    scope.store.loans.list(),
    loadFxRates(scope),
  ]).then(([props, costs, loans, rates]) => ({
    props, costs, loans, rates,
    schedule(loanId: number) {
      let s = schedules.get(loanId);
      if (!s) { s = loanSchedule(scope, loanId); schedules.set(loanId, s); }
      return s;
    },
    proposals(propertyId: number) {
      let found = proposals.get(propertyId);
      if (!found) {
        const property = props.find((x) => x.id === propertyId);
        found = property
          ? (charges ??= unclaimedCharges(scope)).then((rows) => proposalsAmong(scope, property, rows, loans))
          : Promise.resolve([]);
        proposals.set(propertyId, found);
      }
      return found;
    },
  })));
}

export async function readPropertyFacts(
  scope: Scope, window: { from: string; to: string }, currency: string,
  reads: PropertyReads = propertyReads(scope),
): Promise<PropertyTaxFact[]> {
  const { props, costs, loans, rates, schedule: scheduleOf, proposals } = await reads();
  /* `currency` is the PACK's, not the reader's reporting currency: the forms are
     filled in the residence's currency whatever the reader reports in. */
  return Promise.all(props.map(async (p): Promise<PropertyTaxFact> => {
    let fxGap: string | null = null;
    const to = (amount: number, from: string, date: string, currency: string): number => {
      const v = convert(amount, from, currency, date, rates);
      if (v === null) {
        fxGap ??= `no exchange rate is stored for ${from} on ${date}, so its amounts cannot be stated in ${currency}`;
        return 0;
      }
      return v;
    };
    const own = costs.filter((c) => c.propertyId === p.id && c.paidOn);
    const inYear = own.filter((c) => c.paidOn! >= window.from && c.paidOn! <= window.to);

    const acquisitionCosts = own
      .filter((c) => purposeOf(c.kind) === "acquisition" && c.paidOn! <= window.to)
      .reduce((n, c) => n + to(c.amount, c.currency, c.paidOn!, currency), 0);

    const claimed = inYear
      .filter((c) => c.kind === "loan-interest")
      .map((c) => ({
        amount: to(c.amount, c.currency, c.paidOn!, currency), paidOn: c.paidOn!,
        linked: c.transactionId !== null || c.splitId !== null,
      }));
    const paidCosts = inYear
      .filter((c) => c.kind !== "loan-interest")
      .map((c) => ({
        kind: c.kind, label: costKind(c.kind)?.label ?? c.kind,
        amount: to(c.amount, c.currency, c.paidOn!, currency), paidOn: c.paidOn!,
      }));

    const ownLoans = loans.filter((l) => l.propertyId === p.id);
    let schedule: PropertyTaxFact["interest"]["schedule"] = null;
    if (ownLoans.length) {
      let amount = 0;
      const stuck: string[] = [];
      for (const l of ownLoans) {
        const s = await scheduleOf(l.id);
        if (s.withheld) { stuck.push(`${l.name} has no schedule because ${WITHHELD_WHY[s.withheld]}`); continue; }
        amount += to(s.yearly.find((y) => y.year === Number(window.to.slice(0, 4)))?.interest ?? 0, l.currency, window.to, currency);
      }
      schedule = stuck.length
        ? { withheld: stuck.join("; ") }
        : { amount: round2(amount), loans: ownLoans.map((l) => l.name) };
    }

    /* INTEREST DEBITS SITTING IN THE TRANSACTIONS, UNCLAIMED. The pack's words
       found them (`lib/property/detect`); they count for nothing until the reader
       confirms them, which records them as Costs and moves them into `claimed`. */
    const found = (await proposals(p.id))
      .filter((x) => x.best.kind === "loan-interest" && x.date >= window.from && x.date <= window.to)
      .map((x) => ({ key: x.key, amount: to(x.amount, x.currency, x.date, currency), paidOn: x.date, description: x.description }))
      .sort((a, b) => a.paidOn.localeCompare(b.paidOn));

    return {
      id: p.id, name: p.name, countryCode: p.countryCode, use: p.use, ownershipShare: p.ownershipShare,
      contractDate: p.contractDate, completionDate: p.completionDate, handoverDate: p.handoverDate,
      soldDate: p.soldDate, landSharePct: p.landSharePct, landShareSource: p.landShareSource,
      purchasePrice: p.purchasePrice === null
        ? null
        : to(p.purchasePrice, p.currency, p.contractDate ?? p.handoverDate ?? window.to, currency),
      acquisitionCosts: round2(acquisitionCosts),
      paidCosts, interest: { claimed, schedule, found }, fxGap,
    };
  }));
}
