"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { DataTable } from "@/components/ui/data-table";
import { ExpandableRow } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import type { LoanScheduleView } from "@/lib/property";
import { forecastBasis } from "@/lib/property/labels";
import { fetchLoanSchedule } from "@/app/property/loan-actions";
import { toggled, withYear, type SchedulePanel } from "./loan-schedule-model";
import { Dt } from "@/components/ui/date-text";

/* ---------------------------------------------------------------------------
   Thirty years of a loan, at a size a person can read.

   SEVERAL HUNDRED ROWS IS NOT A DISCLOSURE. A thirty-year annuity is 360
   instalments; printing them is the same shape of dishonesty as a table headed
   "all 2000" that means the first 2000 of 10,000 — technically everything,
   actually unreadable. So the year is the row and the months are there for the
   one year somebody wants to check.

   THE MONTHS ARE FETCHED, NOT SHIPPED. Handing the whole schedule to the browser
   to draw thirty rows is what Cashflow did: 81.2 kB of a 90.3 kB read model to
   render 1.8 kB of figures. Honest caveat: this fetches through a server action,
   and an action's reply carries the caller's re-rendered RSC payload with it, so
   the saving is smaller than the row counts suggest. A route handler would be the
   cleaner shape and is the obvious next step if this ever shows up in a
   measurement — it has not been measured, so it is not claimed.

   BUILT ON `ExpandableRow` AND `DataTable`, not on a hand-rolled `<table>`.
   The first version wrote two of them, which the primitives table forbids
   outright — and it had already drifted from `ExpandableRow`'s padding. Two-level
   expansion is not something `DataTable` does, so the year list is
   `ExpandableRow` and the months inside it are a `DataTable`; nothing here
   reimplements either.

   WHAT EACH YEAR SHOWS is interest against principal, because that split is what
   a borrower cannot see from a payment amount and is the whole reason the early
   years feel as though nothing is happening.
--------------------------------------------------------------------------- */

/**
 * What to say when there is no plan, one sentence per reason.
 *
 * THE CONDITION, NOT THE ABSENCE. "No schedule" tells a reader what they can
 * already see; whether to wait for a drawdown or to go and enter a term is the
 * thing they came for. Keyed off the view's own reason, so a third reason is a
 * compiler error here rather than a wrong sentence on screen.
 */
const NO_PLAN: Record<NonNullable<LoanScheduleView["withheld"]>, string> = {
  "no-terms":
    "No schedule: this loan has no agreed term or no first payment date, so there is nothing to"
    + " work out. What is drawn is shown as owed.",
  "nothing-drawn":
    "No repayment plan yet: nothing has been drawn, so there is no instalment to work out. The"
    + " plan is quoted from the balance on the day the money arrives, which is why a lender"
    + " re-quotes at completion.",
};

/** A basis as a sentence. The list is written to be read in the API's `derived_from` too. */
const sentence = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}.`;

/**
 * MOUNT IT WITH A KEY THAT CHANGES WITH THE LOAN'S TERMS AND EVENTS. It fetches once, when it
 * mounts, and the buttons that edit the loan sit in the same open row: without the key a
 * saved change left the old totals and months on screen.
 *
 * AN EDIT MADE IN ANOTHER TAB CHANGES NO KEY HERE, so a year can arrive on newer terms
 * than the schedule it opens under. `withYear` keeps the panel on one plan. The currency is
 * the plan's own for the same reason, and not the loan row's.
 */
export function LoanSchedule({ loanId }: { loanId: number }) {
  const [panel, setPanel] = useState<SchedulePanel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<Set<number>>(new Set());

  /* REQUEST IDENTITY, because the first version had none: open 2021 and then
     2022 quickly and 2021's slower reply landed last, rendering one year's months
     under the other year's heading. Keyed by year, so a late reply for a year
     that is no longer open is simply dropped. */
  const latest = useRef(0);

  useEffect(() => {
    const token = ++latest.current;
    void fetchLoanSchedule(loanId).then((r) => {
      if (token !== latest.current) return;
      if ("error" in r) setError(r.error);
      else setPanel({ view: r, months: {}, open: new Set() });
    });
  }, [loanId]);

  async function toggle(year: number) {
    setPanel((prev) => prev && toggled(prev, year));
    // Already fetched, or being closed — nothing to load.
    if (!panel || panel.months[year] || panel.open.has(year)) return;

    setLoading((prev) => new Set(prev).add(year));
    const r = await fetchLoanSchedule(loanId, year);
    setLoading((prev) => { const n = new Set(prev); n.delete(year); return n; });
    if (!("error" in r)) setPanel((prev) => prev && withYear(prev, year, r));
  }

  if (error) return <p className="text-[12.5px] text-destructive">{error}</p>;
  if (!panel) {
    return (
      <p className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" /> Working out the schedule…
      </p>
    );
  }
  const { view, months, open } = panel;
  if (view.withheld) {
    /* SAYING SO BEATS AN EMPTY TABLE, and beats a guessed plan by a great deal
       more. THE REASON ARRIVES WITH THE VIEW rather than being inferred here:
       there are two reasons a plan cannot be derived, and the second one used to
       be the fiction this state replaced — thirty-eight years of zero rows under
       a six-figure total, for a facility that had not been drawn. The type
       carries a plan or a reason and never both, so there is no branch here for
       a case that cannot happen. */
    return <p className="text-[12.5px] text-muted-foreground">{NO_PLAN[view.withheld]}</p>;
  }
  const { currency } = view;

  return (
    <div className="flex flex-col gap-2">
      <p className="text-[12px] text-muted-foreground">
        <Money n={view.totalInterest} currency={currency} /> of interest over the whole loan
        {view.totalCostOfCredit > view.totalInterest && (
          <> · <Money n={view.totalCostOfCredit} currency={currency} /> including fees and commitment charges</>
        )}
      </p>
      <p className="text-[12px] text-muted-foreground">{forecastBasis(view).map(sentence).join(" ")}</p>

      {view.yearly.map((y) => (
        <ExpandableRow
          key={y.year}
          testId={`loan-year-${y.year}`}
          open={open.has(y.year)}
          onToggle={() => void toggle(y.year)}
          title={String(y.year)}
          summary={<>
            <Money n={y.interest} currency={currency} /> interest ·{" "}
            <Money n={y.principal + y.extra} currency={currency} /> off the balance
          </>}
          trailing={
            <span className="tnum text-[12.5px]"><Money n={y.closing} currency={currency} /></span>
          }
        >
          {loading.has(y.year) ? (
            <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <Loader2 className="size-3 animate-spin" /> Loading {y.year}…
            </span>
          ) : (
            <DataTable
              rows={months[y.year] ?? []}
              rowKey={(m) => m.date}
              pageSize={12}
              empty="No instalments in this year."
              columns={[
                { key: "date", header: "Due", render: (m) => <Dt iso={m.date} /> },
                {
                  key: "interest", header: "Interest", align: "right",
                  render: (m) => <span className="tnum"><Money n={m.interest} currency={currency} /></span>,
                  total: (rows) => (
                    <span className="tnum">
                      <Money n={rows.reduce((n, m) => n + m.interest, 0)} currency={currency} />
                    </span>
                  ),
                },
                {
                  key: "principal", header: "Off the balance", align: "right",
                  render: (m) => (
                    <span className="tnum"><Money n={m.principal + m.extra} currency={currency} /></span>
                  ),
                },
                {
                  key: "payment", header: "Paid", align: "right",
                  render: (m) => <span className="tnum"><Money n={m.payment} currency={currency} /></span>,
                },
                {
                  key: "closing", header: "Owed after", align: "right",
                  render: (m) => <span className="tnum"><Money n={m.closing} currency={currency} /></span>,
                },
              ]}
            />
          )}
        </ExpandableRow>
      ))}
    </div>
  );
}
