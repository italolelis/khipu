"use client";
import type { ReactNode } from "react";
import { formatDate } from "@/lib/format";
import { DateFormatContext, useDateFormat } from "@/components/ui/date-format";

/* ---------------------------------------------------------------------------
   Every date the app writes, in the spelling the reader chose.

   A CONTEXT RATHER THAN A PROP, and the alternative is why. There are seventy-odd
   places that render a date, most of them deep inside tables inside dialogs
   inside views, and threading a format through all of them means every component
   in the chain grows a parameter it does not care about. The next date somebody
   adds would then be the one that forgets it — and a table where one column is
   11.05.2026 and the next is 2026-05-11 is worse than either spelling alone.

   `<Dt>` RATHER THAN A HOOK AT EVERY CALL SITE, because most of those places are
   rendering a date and nothing else, and `<Dt iso={c.dueOn} />` is the whole
   change. `useDateFormat` next door is for the few that need the string — a
   template inside prose, a `note` prop, an aria-label.

   NAME-MATCHING THE FIELDS DID NOT WORK, and that is worth recording. Three
   passes of "replace anything called `*Date` or `*On`" each left survivors:
   `nextRenewal`, `maxDrawdownFrom`, `span.first`. A date is not identifiable by
   the name of the property holding it. What catches them is a browser test that
   reads the rendered page and fails on any YYYY-MM-DD outside a `<time>` — see
   "every date on screen respects the reader's chosen format".
--------------------------------------------------------------------------- */

export function DateFormatProvider({ value, children }: {
  value: Parameters<typeof DateFormatContext.Provider>[0]["value"];
  children: ReactNode;
}) {
  return <DateFormatContext.Provider value={value}>{children}</DateFormatContext.Provider>;
}

/**
 * Formats a YYYY-MM-DD. Renders `fallback` when there is no date.
 *
 * The `<time>` wrapper is load-bearing twice over: it is the correct element for
 * a date, and it is what the sweep uses to tell a formatted date from a raw one.
 */
export function Dt({ iso, fallback = "\u2014" }: { iso: string | null | undefined; fallback?: string }) {
  const format = useDateFormat();
  if (!iso) return <>{fallback}</>;
  /* ONE WORD: a date set in ISO order broke at its hyphen, "2026-12-" on one line and the day
     on the next. */
  /* The ISO string stays reachable in the tooltip. A reader comparing the screen
     against a bank export needs the machine spelling occasionally. */
  return <time dateTime={iso} title={iso} className="whitespace-nowrap">{formatDate(iso, format)}</time>;
}

/**
 * A sentence with its ISO dates shown as the reader's dates.
 *
 * FOR TEXT WRITTEN ELSEWHERE, a finding's title above all: the subscriptions
 * engine writes "decide by 2026-10-29" into a string, and every surface that
 * prints that string would otherwise print the machine's spelling — which the
 * page contract fails. Each date becomes a `Dt`; the words around it are left
 * as they were.
 */
export function WithDates({ text }: { text: string }) {
  const parts = text.split(/(\b\d{4}-\d{2}-\d{2}\b)/);
  return <>{parts.map((p, i) => (i % 2 ? <Dt key={i} iso={p} /> : p))}</>;
}
