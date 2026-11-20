"use client";
import type { ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./../../lib/utils";

/* ---------------------------------------------------------------------------
   The controls above a table, in one shape.

   Transactions grew a filter bar of its own — pill tabs, two selects, a search
   box and a count — and the next paged table would have grown a slightly
   different one, as the settings pages and the transaction table had already
   each grown their own card header before `Section` existed. This is that
   shape, once.

   IT WRITES TO THE URL AND NOTHING ELSE. Every control here is a filter, every
   filter belongs in the query string, and the caller decides what a change
   means. That keeps the bar dumb enough to reuse and keeps a filtered view a
   link that survives a reload.

   THE COUNT IS THE SERVER'S, NOT THE ARRAY'S LENGTH. It reads "1,635 matches ·
   page 1 of 33" because a table that is one page of many cannot honestly
   describe itself from the rows it holds — and reporting the page size as the
   total is exactly how 80% of a transaction history came to be invisible.
--------------------------------------------------------------------------- */

export type FilterTab = { key: string; label: string; count?: number };

export function FilterBar({
  tabs, active, onTab, children, summary, actions,
}: {
  tabs?: FilterTab[];
  active?: string;
  onTab?: (key: string) => void;
  /** Selects, date inputs, a search field — whatever this table filters on. */
  children?: ReactNode;
  /** The server's answer: how many match, and where you are in them. */
  summary?: ReactNode;
  /** Buttons that act rather than filter, pushed to the right. */
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2.5">
      {(tabs?.length || actions) && (
        <div className="flex flex-wrap items-center gap-2">
          {tabs?.map((t) => (
            <button
              key={t.key} onClick={() => onTab?.(t.key)} aria-pressed={active === t.key}
              className={cn(
                "rounded-full border px-3.5 py-1.5 text-[12.5px] font-semibold transition-colors",
                active === t.key
                  ? "border-foreground bg-foreground text-background"
                  : "border-border text-muted-foreground hover:border-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}
              {/* A SPACE, WRITTEN OUT, BETWEEN THE LABEL AND THE COUNT.
                  JSX strips the newline between two expressions, so a tab's
                  accessible name was "Uncategorised1,635" — and once the realised
                  view put YEARS in these tabs it became "20190": a year and a
                  count reading as one five-digit number. The margin spaces them
                  for anyone looking; nothing spaced them for anything reading. A
                  test looking for a tab named `/^\d{4}$/` had already failed to
                  find a control that was plainly on screen. */}
              {t.count !== undefined && (
                <>
                  {" "}
                  <span className="font-medium opacity-60 tnum">
                    {t.count.toLocaleString()}
                  </span>
                </>
              )}
            </button>
          ))}
          {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
        </div>
      )}

      {(children || summary) && (
        <div className="flex flex-wrap items-center gap-2">
          {children}
          {summary && (
            <span className="ml-auto text-[11.5px] tnum text-muted-foreground">{summary}</span>
          )}
        </div>
      )}
    </div>
  );
}

/** The look every filter control in the bar shares, so they line up. */
export const filterControl =
  "rounded-lg border border-border bg-background px-2.5 py-1.5 text-[12.5px] "
  + "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/** A "clear everything" button, shown only when something is set. */
export function ClearFilters({ show, onClear }: { show: boolean; onClear: () => void }) {
  if (!show) return null;
  return <Button size="sm" variant="ghost" onClick={onClear}>Clear</Button>;
}
