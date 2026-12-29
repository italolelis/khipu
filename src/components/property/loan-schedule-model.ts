/* ---------------------------------------------------------------------------
   What an open loan schedule holds, and what a year's reply does to it.

   A YEAR'S MONTHS ARRIVE WITH THE PLAN THEY BELONG TO, AND THE PANEL USED TO THROW
   THAT PLAN AWAY. It kept `months` and nothing else, so with the loan switched to
   act/365 in another tab, opening a year put act/365 months under a 30/360 heading
   and a 30/360 yearly total. Every figure was right for some loan and the panel as a
   whole was right for none.

   THE WHOLE PLAN IS COMPARED, NOT THE DAY COUNT. A changed rate, a new payout or an
   overpayment mixes two plans in the same way, and a list of the fields that matter
   is one a later field would be missing from.

   APART FROM THE COMPONENT so it can be tested: the rule is about two replies that
   disagree, which no rendered page shows.
--------------------------------------------------------------------------- */

/* TYPE ONLY: the module behind it reaches the database, and this one is in the browser. */
import type { LoanScheduleView } from "@/lib/property";

export type SchedulePanel = {
  view: LoanScheduleView;
  /** Every one of these belongs to `view`. A year of any other plan is not kept. */
  months: Record<number, NonNullable<LoanScheduleView["months"]>>;
  open: ReadonlySet<number>;
};

const plan = (view: LoanScheduleView) => JSON.stringify({ ...view, months: undefined });

/**
 * The panel once `year`'s reply is in.
 *
 * A REPLY ON A DIFFERENT PLAN REPLACES THE PANEL, and the other open years close. Their
 * months were the old plan's, and a year left open without any reads "No instalments
 * in this year", which is a claim about the loan and a false one.
 *
 * THE LATER REPLY IS THE NEWER PLAN because Next dispatches server actions one at a
 * time. Moved to a route handler, this would need to know which request came last.
 */
export function withYear(panel: SchedulePanel, year: number, reply: LoanScheduleView): SchedulePanel {
  const months = reply.months ? { [year]: reply.months } : {};
  if (plan(reply) === plan(panel.view)) {
    return { ...panel, months: { ...panel.months, ...months } };
  }
  return { view: reply, months, open: new Set(panel.open.has(year) ? [year] : []) };
}

export function toggled(panel: SchedulePanel, year: number): SchedulePanel {
  const open = new Set(panel.open);
  if (!open.delete(year)) open.add(year);
  return { ...panel, open };
}
