"use client";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { MONTHS_SHORT } from "@/lib/format";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   A timeframe: presets beside a grid, applied with a button.

   THE OWNER'S CHOICE OF SHAPE, from a picker they liked elsewhere: the presets a
   reader reaches for most ("This year", "Last 3 months") in a list on the left,
   a grid on the right for any other range, and Apply/Cancel so a half-made
   range never reaches the page. Meant to be the one way a span of time is
   chosen in this app; the overview is its first caller.

   A GRID OF MONTHS, NOT OF DAYS — and that is not only because the first caller
   counts months. `date-input.tsx` records why this app does not hand-build a day
   calendar: the keyboard model, the locale's week start and the screen-reader
   semantics are the browser's to get right. A month grid has the smaller half of
   that problem — no week start, no locale-dependent layout, twelve buttons in a
   fixed three-by-four — and this file takes on what is left: arrow keys move
   between months, a month inside the range says so to a screen reader, and the
   two ends are read out as the range's value. A caller that needs DAYS needs a
   day panel written beside this grid; the presets, the popover and Apply are what
   it would share. Until then, days are typed into `DateInput`.

   PRESETS APPLY AT ONCE; A CUSTOM RANGE WAITS FOR APPLY. A preset is one
   decision, and making it two clicks would be ceremony. A range is two clicks
   that are only meaningful together, so nothing is changed until it is whole.

   THE POPOVER IS RADIX'S (already a dependency through `ui/`): focus moves in and
   back, Escape and an outside click close it, and none of that is re-written
   here. The panel is its own export so it renders — and is tested — without it.

   Knows nothing about this application, as everything in `ui/` must not: the
   caller says which presets exist, what each covers and which months can be
   chosen.
--------------------------------------------------------------------------- */

/** A preset or an inclusive range of months, `YYYY-MM`. */
export type RangeValue<K extends string> = { preset: K } | { from: string; to: string };

export type RangePreset<K extends string> = {
  key: K;
  label: string;
  /** What it covers today, "Jun–Aug 2026", or why it covers nothing. */
  detail?: string;
};

/** A range being made: `picking` says which end the next click sets. */
export type Draft = { from: string; to: string; picking: "start" | "end" } | null;

/**
 * Where a click on `month` leaves the range being made.
 *
 * The first click is both ends; the second is the other end, whichever side of
 * the first it falls; a third starts a new range. No click can make a backwards
 * range, so Apply never has to refuse one.
 */
export function nextRange(draft: Draft, month: string): Exclude<Draft, null> {
  if (!draft || draft.picking === "start") return { from: month, to: month, picking: "end" };
  return month < draft.from
    ? { from: month, to: draft.from, picking: "start" }
    : { from: draft.from, to: month, picking: "start" };
}

const id = (year: number, i: number) => `${year}-${String(i + 1).padStart(2, "0")}`;
const label = (m: string) => `${MONTHS_SHORT[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

type PanelProps<K extends string> = {
  presets: RangePreset<K>[][];
  value: RangeValue<K>;
  draft: Draft;
  /** The year the grid is showing. */
  year: number;
  minYear: number;
  maxYear: number;
  /** Whether a month can be part of a range at all. */
  selectable: (month: string) => boolean;
  onPreset: (key: K) => void;
  onMonth: (month: string) => void;
  onYear: (year: number) => void;
  onCancel: () => void;
  onApply: () => void;
};

/**
 * Where an arrow key moves focus in a three-column grid of `n` buttons: one
 * step left or right, a row up or down, past any that cannot be chosen, and no
 * further than the edge.
 */
export function arrowTarget(key: string, from: number, enabled: boolean[]): number {
  const step = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : key === "ArrowUp" ? -3 : key === "ArrowDown" ? 3 : 0;
  if (step === 0) return from;
  for (let i = from + step; i >= 0 && i < enabled.length; i += step) if (enabled[i]) return i;
  return from;
}

/** The picker's contents, without the popover around them. */
export function RangePanel<K extends string>(p: PanelProps<K>) {
  const grid = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(grid.current?.querySelectorAll("button") ?? [])];
    const from = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (from < 0) return;
    const to = arrowTarget(e.key, from, buttons.map((b) => !b.disabled));
    if (to !== from) { e.preventDefault(); buttons[to]!.focus(); }
  };
  const where = (m: string) => {
    if (!p.draft) return undefined;
    if (m === p.draft.from) return "start";
    if (m === p.draft.to) return "end";
    return m > p.draft.from && m < p.draft.to ? "inside" : undefined;
  };
  const step = (dir: -1 | 1, name: string, Icon: typeof ChevronLeft) => {
    const to = p.year + dir;
    const off = to < p.minYear || to > p.maxYear;
    return (
      <button type="button" aria-label={name} disabled={off} onClick={() => p.onYear(to)}
        className="grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-surface-2 hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent">
        <Icon className="size-4" aria-hidden />
      </button>
    );
  };
  /* `<output>`, NOT AN INPUT: the two ends are the range the clicks below have
     made, and a box styled as a field that cannot be typed into is a promise the
     control does not keep. */
  const field = (m: string | undefined, which: string): ReactNode => (
    <output aria-label={which} className="flex-1 rounded-lg bg-surface-2 px-3 py-1.5 text-[13px] tnum">
      {m ? label(m) : <span className="text-muted-foreground">Pick a month</span>}
    </output>
  );

  return (
    <div data-slot="range-panel" className="flex flex-col sm:flex-row">
      <div className="flex flex-col border-border bg-surface-2/60 py-1 sm:w-56 sm:border-r">
        {p.presets.map((group, gi) => (
          /* TWO TO A ROW ON A PHONE: stacked one per row the presets and the grid
             together were taller than the screen, and the popover's top fell off it. */
          <div key={gi} data-slot="range-presets-group" className={cn("grid grid-cols-2 py-1 sm:flex sm:flex-col", gi > 0 && "border-t border-border")}>
            {group.map((x) => {
              const on = "preset" in p.value && p.value.preset === x.key;
              return (
                <button key={x.key} type="button" aria-pressed={on} onClick={() => p.onPreset(x.key)}
                  className="flex items-start gap-2 px-3 py-1.5 text-left hover:bg-surface-2">
                  <Check className={cn("mt-0.5 size-3.5 shrink-0", on ? "text-foreground" : "invisible")} aria-hidden />
                  <span className="flex min-w-0 flex-col">
                    <span className={cn("text-[13px]", on ? "font-semibold text-foreground" : "text-muted-foreground")}>{x.label}</span>
                    {x.detail && <span className="text-[11px] text-muted-foreground tnum">{x.detail}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-center gap-2">
          {field(p.draft?.from, "From")}<span aria-hidden className="text-muted-foreground">–</span>{field(p.draft?.to, "To")}
        </div>
        <div className="flex items-center justify-between">
          {step(-1, "Previous year", ChevronLeft)}
          <span className="text-[13.5px] font-semibold tnum">{p.year}</span>
          {step(1, "Next year", ChevronRight)}
        </div>
        <div ref={grid} role="group" aria-label={`Months of ${p.year}`} onKeyDown={onKey} className="grid grid-cols-3 gap-1">
          {MONTHS_SHORT.map((name, i) => {
            const m = id(p.year, i);
            const at = where(m);
            const can = p.selectable(m);
            return (
              <button key={m} type="button" disabled={!can} data-range={at}
                aria-label={at === "inside" ? `${label(m)}, in the range` : label(m)}
                aria-pressed={at === "start" || at === "end" ? true : undefined}
                onClick={() => p.onMonth(m)}
                className={cn(
                  "rounded-lg py-2 text-[13px] tnum transition-colors",
                  !can && "text-muted-foreground/40",
                  can && !at && "hover:bg-surface-2",
                  at === "inside" && "bg-[color-mix(in_oklab,var(--brand)_14%,transparent)]",
                  (at === "start" || at === "end") && "bg-primary font-semibold text-primary-foreground",
                )}>
                {name}
              </button>
            );
          })}
        </div>
        <div className="mt-1 flex justify-end gap-2">
          <button type="button" onClick={p.onCancel}
            className="rounded-lg border border-border px-3 py-1.5 text-[13px] hover:bg-surface-2">Cancel</button>
          <button type="button" disabled={!p.draft} onClick={p.onApply}
            className="rounded-lg bg-primary px-3 py-1.5 text-[13px] font-medium text-primary-foreground disabled:opacity-40">Apply</button>
        </div>
      </div>
    </div>
  );
}

/**
 * The trigger and its popover. Holds what is being made; the caller holds what
 * is applied.
 */
export function RangePicker<K extends string>({
  label: text, detail, presets, value, range, selectable, minYear, maxYear, onChange, name = "Timeframe",
}: {
  /** The trigger's words: the preset's name, or the range for a custom one. */
  label: string;
  /** Beside it, quieter: the months it covers. */
  detail?: string;
  presets: RangePreset<K>[][];
  value: RangeValue<K>;
  /** The months the applied value covers, to start the grid on. */
  range?: { from: string; to: string };
  selectable: (month: string) => boolean;
  minYear: number;
  maxYear: number;
  onChange: (value: RangeValue<K>) => void;
  /** Names the control for a screen reader. */
  name?: string;
}) {
  const [open, setOpen] = useState(false);
  const start = (): Draft => (range ? { ...range, picking: "start" } : null);
  const [draft, setDraft] = useState<Draft>(start);
  const [year, setYear] = useState(() => Number((range?.to ?? `${maxYear}`).slice(0, 4)));

  /* EVERY OPENING STARTS FROM WHAT IS APPLIED, so a range abandoned with Escape
     is not waiting the next time. */
  const toggle = (next: boolean) => {
    if (next) { setDraft(start()); setYear(Number((range?.to ?? `${maxYear}`).slice(0, 4))); }
    setOpen(next);
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={toggle}>
      <PopoverPrimitive.Trigger asChild>
        <button type="button" data-slot="range-picker" aria-label={`${name}: ${text}${detail ? `, ${detail}` : ""}`}
          className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-[13px] shadow-xs hover:bg-surface-2">
          <CalendarDays className="size-4 text-muted-foreground" aria-hidden />
          <span className="font-medium text-[var(--brand)]">{text}</span>
          {detail && <span className="hidden text-[12px] text-muted-foreground tnum sm:inline">{detail}</span>}
          <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content align="end" sideOffset={6} collisionPadding={12}
          /* NEVER TALLER THAN THE ROOM RADIX MEASURED, and scrolls inside when it
             must, so no part of the picker can sit off the screen. */
          className="z-50 max-h-[var(--radix-popover-content-available-height)] w-[min(94vw,560px)] overflow-y-auto rounded-xl border border-border bg-card shadow-lg">
          <RangePanel presets={presets} value={value} draft={draft} year={year}
            minYear={minYear} maxYear={maxYear} selectable={selectable}
            onPreset={(k) => { onChange({ preset: k }); setOpen(false); }}
            onMonth={(m) => setDraft((d) => nextRange(d, m))}
            onYear={setYear}
            onCancel={() => setOpen(false)}
            onApply={() => { if (draft) { onChange({ from: draft.from, to: draft.to }); setOpen(false); } }} />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
