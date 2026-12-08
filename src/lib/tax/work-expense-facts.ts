/* ---------------------------------------------------------------------------
   THE WORK EXPENSE FACTS A TAX YEAR READS (#60, ADR-0037).

   ONE READ PER PACK, SHARED BY EVERY YEAR. `getTaxYears` builds every year's pack,
   and an item bought in 2023 and spread over five years has a slice in each of
   them, so the whole set is read once (`workExpenseReads`) and each year takes
   the part dated on or before its last day.

   EACH AMOUNT IS CONVERTED HERE, AT THE PURCHASE'S OWN DATE, AND A MISSING RATE IS
   A GAP NAMED ON THE ITEM, NEVER AN UNCONVERTED NUMBER: the same rule as the
   property facts. What a Work expense deducts, over how many years, and whether it
   is under the limit are the German pack's (`germany/work-items.ts`); this only reads and
   converts.
--------------------------------------------------------------------------- */

import { convert, loadFxRates } from "@/lib/money/currency";
import type { Scope } from "@/lib/scope";
import type { WorkExpenseFact } from "./types";

export type WorkExpenseReads = () => Promise<{
  rows: Awaited<ReturnType<Scope["store"]["workExpenses"]["confirmedThrough"]>>;
  rates: Awaited<ReturnType<typeof loadFxRates>>;
}>;

/** Memoised per caller, never at module level: it would outlive the confirmation that changed it. */
export function workExpenseReads(scope: Scope): WorkExpenseReads {
  let read: ReturnType<WorkExpenseReads> | undefined;
  return () => (read ??= Promise.all([
    scope.store.workExpenses.confirmedThrough("9999-12-31"), loadFxRates(scope),
  ]).then(([rows, rates]) => ({ rows, rates })));
}

export async function readWorkExpenseFacts(
  scope: Scope, to: string, currency: string, reads: WorkExpenseReads = workExpenseReads(scope),
): Promise<WorkExpenseFact[]> {
  const { rows, rates } = await reads();
  return rows.filter((r) => r.date <= to).map((r): WorkExpenseFact => {
    /* A confirmed row always has its share and kind; a row without a share is not one the Operations
       write, and is read as unstated rather than as all for work, so it can never be defaulted upward. */
    const paid = Math.abs(r.amount);
    const converted = convert(paid, r.currency, currency, r.date, rates);
    return {
      transactionId: r.transactionId, name: r.description, date: r.date,
      amount: converted ?? 0, workShare: r.workShare ?? 0, itemKind: r.itemKind, usefulLifeYears: r.usefulLifeYears,
      fxGap: converted === null
        ? `no exchange rate is stored for ${r.currency} on ${r.date}, so its amount cannot be stated in ${currency}`
        : null,
    };
  });
}
