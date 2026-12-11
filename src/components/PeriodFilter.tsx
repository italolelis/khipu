"use client";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { MONTHS_SHORT } from "@/lib/format";
import { notClosed } from "@/lib/cashflow-month";
import type { MonthRef } from "@/db/rollup";

/* ---------------------------------------------------------------------------
   One month, and a way to reach the others.

   THIS WAS THIRTY-ODD PILLS ON THREE WRAPPED ROWS. It was fine at six months
   and became unreadable the moment a full brokerage history was imported, in
   three separate ways:

   1. THE LABELS WERE AMBIGUOUS. The pill said "Mar" because `shortLabel` is
      the month name with the year cut off. Across four years of history the
      row read Mar … Mar … Mar, three different months with one name, and no
      way to tell which was which except by counting position.
   2. "partial" ON ALMOST EVERY PILL. A qualifier that applies to nearly all
      the options tells you nothing about any of them; it just doubled the
      width of the row. It is still true and still worth saying — once, about
      the month you are actually looking at, where it can be read.
   3. THIRTY EQUAL INVITATIONS. Nobody picks a month by scanning thirty
      buttons. They step to the one before, or they jump to a known month.

   So: step, or jump. The arrows do the common thing, and the menu does the
   rare one as a year-by-year grid where position carries the meaning instead
   of a label — January is always leftmost, so a month is found by its shape
   rather than read. Months with no data are rendered but disabled, because an
   absent February is itself a fact about the data.
--------------------------------------------------------------------------- */

/** `2026-07` → 2026 and 6. Ids come from the rollup as `YYYY-MM`. */
function parseId(id: string): { year: number; month: number } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(id);
  return m ? { year: Number(m[1]), month: Number(m[2]) - 1 } : null;
}

export function PeriodFilter({
  periods, value, closedThrough, onChange, pending = false,
}: {
  /* `MonthRef`, not `Period`. This only ever read `id`, `label` and `coverage`,
     and taking the full type meant the page had to ship every month's category
     lines to render a month picker — 81.2 kB to draw a dropdown. */
  periods: MonthRef[];
  value: string;
  /**
   * The last Closed month (`baseline()`), or undefined when none is.
   *
   * WHAT THE MARKER MEANS IS DECIDED HERE AND NOT READ FROM `coverage`. `coverage` is
   * "partial" for every month with no hand-built aggregate behind it, which for a
   * reader who imports is every month: the picker said "partial" on the month the
   * page had just opened because it was the last Closed one. A month is marked when
   * it comes after the last Closed month, which is when it is short in a way that
   * matters: still running, or a source has not synced past it.
   */
  closedThrough: string | undefined;
  onChange: (id: string) => void;
  /**
   * Whether the month the reader just asked for is still on its way.
   *
   * A PROP AND NOT A HOOK, because the navigation is not here. `onChange` is
   * whatever the caller does with an id — in `Cashflow` it is a `router.push`,
   * which is a server round trip on a `force-dynamic` route — so only the
   * caller knows when it has landed. Owning a `useTransition` here would also
   * make the busy state untestable: a transition can never be in flight during
   * a server render, so `renderToStaticMarkup` would only ever see the resting
   * state, which is the one that was already fine.
   */
  pending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  /* THE MENU IS HIDDEN WHILE A MONTH IS ON ITS WAY, AND THAT IS DERIVED RATHER
     THAN AN EFFECT. The first version was
     `useEffect(() => { if (pending) setOpen(false) }, [pending])`, which review
     caught as near-vacuous: every pointer path already closes the menu in the
     same handler that calls `onChange`, so `open` is false by the time `pending`
     first renders true. The one path that reaches it — tabbing to an arrow with
     the menu open — is served by simply not rendering it, with no extra render
     and nothing for `react-hazards.test.ts` to police. */
  const menuOpen = open && !pending;

  // Escape closes, because a menu that only closes by re-clicking its trigger
  // is the second most common way these go wrong.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const short = (p: MonthRef) => notClosed(p.id, closedThrough);

  const i = Math.max(0, periods.findIndex((p) => p.id === value));
  const current = periods[i];
  if (!current) return null;

  // Newest first, so "older" is forward through the array.
  const older = periods[i + 1];
  const newer = periods[i - 1];

  const byYear = new Map<number, Map<number, MonthRef>>();
  const undated: MonthRef[] = [];
  for (const p of periods) {
    const at = parseId(p.id);
    if (!at) { undated.push(p); continue; }
    if (!byYear.has(at.year)) byYear.set(at.year, new Map());
    byYear.get(at.year)!.set(at.month, p);
  }
  const years = [...byYear.keys()].sort((a, b) => b - a);

  /* DISABLED WHILE A MONTH IS LOADING, AND NOT ONLY FOR TIDINESS. A second
     click during the wait queues a second navigation — so the reader who taps
     "previous" twice because nothing happened ends up two months back, having
     asked for one. */
  const step = (p: MonthRef | undefined, label: string, Icon: typeof ChevronLeft) => (
    <button
      type="button" disabled={!p || pending} onClick={() => p && onChange(p.id)}
      aria-label={p ? `${label}: ${p.label}` : label}
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-lg border border-border transition-colors",
        p ? "text-muted-foreground hover:bg-accent hover:text-foreground" : "opacity-30",
        /* `p &&` IS LOAD-BEARING: both utilities have the same specificity, so
           source order wins, and an arrow already dimmed to 0.3 at the end of
           the history would have become MORE opaque while busy. */
        pending && p && "opacity-40",
      )}
    >
      <Icon className="size-3.5" />
    </button>
  );

  return (
    /* `aria-busy` ON THE GROUP RATHER THAN ON EACH CONTROL, because it is the
       picker as a whole that is mid-answer — and WITH A NAME, which review
       caught missing. Every control inside is disabled while busy, so focus
       drops to the body; an unnamed, role-less div announces nothing at all,
       and `aria-busy` on it would have been decoration.
       `(dashboard)/loading.tsx` pairs the two for the same reason. */
    <div
      className="flex flex-wrap items-center gap-1.5" ref={box}
      aria-busy={pending || undefined}
      aria-label={pending ? "Loading month" : undefined}
    >
      {step(older, "Previous month", ChevronLeft)}

      <div className="relative">
        <button
          type="button" onClick={() => setOpen((o) => !o)} disabled={pending}
          aria-haspopup="dialog" aria-expanded={open}
          className={cn(
            "flex items-center gap-1.5 rounded-lg border border-border px-3 py-1 text-[13px] font-medium",
            pending ? "opacity-60" : "hover:bg-accent",
          )}
        >
          {/* THE MONTH STAYS NAMED WHILE THE NEXT ONE LOADS. The figures behind
              it are still this month's until the navigation lands; replacing
              the label would claim the reader had already arrived. Only the
              chevron becomes a spinner. */}
          {current.label}
          {pending
            ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden />
            : (
              <ChevronDown
                className={cn("size-3.5 text-muted-foreground transition-transform", menuOpen && "rotate-180")}
              />
            )}
        </button>

        {menuOpen && (
          <>
            <button
              type="button" aria-hidden tabIndex={-1}
              className="fixed inset-0 z-40 cursor-default" onClick={() => setOpen(false)}
            />
            <div
              role="dialog" aria-label="Choose a month"
              className="absolute left-0 z-50 mt-1.5 max-h-[min(60vh,26rem)] w-[19rem] overflow-y-auto rounded-xl border border-border bg-popover p-2.5 shadow-lg"
            >
              {years.map((y) => (
                <div key={y} className="mb-1.5 last:mb-0">
                  <p className="px-0.5 pb-1 text-[11px] font-medium text-muted-foreground">
                    {y}
                  </p>
                  {/* A fixed twelve-cell grid, so a month is found by POSITION.
                      A gap is a month with no data, which is worth seeing. */}
                  <div className="grid grid-cols-6 gap-1">
                    {MONTHS_SHORT.map((name, m) => {
                      const p = byYear.get(y)!.get(m);
                      const active = p?.id === value;
                      return (
                        <button
                          /* `|| pending` IS BELT AND BRACES, and worth having:
                             the menu is not rendered while busy, so these are
                             unreachable anyway — but "unreachable" depends on
                             the trigger's `disabled` and on `menuOpen`, and if
                             either is ever relaxed these become live
                             second-navigation paths. Review caught the comment
                             here claiming they were disabled when they were not. */
                          key={name} type="button" disabled={!p || pending}
                          onClick={() => { if (p) { onChange(p.id); setOpen(false); } }}
                          aria-current={active || undefined}
                          title={p ? `${p.label}${short(p) ? " — not closed yet" : ""}` : undefined}
                          className={cn(
                            "relative rounded-md py-1 text-[11.5px] transition-colors",
                            !p && "cursor-default text-muted-foreground/25",
                            p && !active && "text-foreground hover:bg-accent",
                            active && "bg-foreground font-medium text-background",
                          )}
                        >
                          {name}
                          {/* Partial coverage as a dot, not a word. Thirty
                              instances of "partial" was noise; a mark you can
                              scan past is not. */}
                          {p && short(p) && !active && (
                            <span
                              aria-hidden
                              className="absolute top-1 right-1 size-1 rounded-full bg-[var(--chart-4)]"
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}

              {undated.map((p) => (
                <button
                  key={p.id} type="button"
                  onClick={() => { onChange(p.id); setOpen(false); }}
                  className={cn(
                    "mt-1 w-full rounded-md px-2 py-1 text-left text-[12px]",
                    p.id === value ? "bg-foreground text-background" : "hover:bg-accent",
                  )}
                >
                  {p.label}
                </button>
              ))}

              <p className="mt-2 border-t border-border pt-1.5 text-[11px] text-muted-foreground">
                <span className="mr-1 inline-block size-1 -translate-y-0.5 rounded-full bg-[var(--chart-4)]" />
                Not closed yet: the month is still running, or a source has not synced past it.
              </p>
            </div>
          </>
        )}
      </div>

      {step(newer, "Next month", ChevronRight)}

      {/* Said once, about the month on screen, where it can actually be read. */}
      {short(current) && (
        <span className="ml-0.5 text-[11.5px] text-[var(--chart-4)]">not closed yet</span>
      )}
    </div>
  );
}
