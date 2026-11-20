"use client";
import { RangePicker } from "@/components/ui/range-picker";
import {
  PRESET_GROUPS, PRESET_LABEL, spanOf, type PeriodChoice, type PresetKey, type Resolved,
} from "@/lib/overview-period";

/* ---------------------------------------------------------------------------
   The overview's timeframe, as `ui/range-picker.tsx` draws one: this file only
   says what the overview's presets are called, what each covers today, and which
   months a range may be made of — every closed month on record, and no other.

   Each preset's line is resolved on the server, with the same function the
   window is, so "Last quarter · Jul–Aug 2026" in the list is the window a pick
   will draw, and a preset with nothing in it says why in a few words ("Sep 2026
   not closed yet") rather than looking like a broken option.
--------------------------------------------------------------------------- */

export function Timeframe({ choice, resolved, presets, closed, pending, onChange }: {
  choice: PeriodChoice;
  /** The window the figures on the page are for. */
  resolved: Resolved;
  /** What each preset covers today, resolved on the server with the same function as the window. */
  presets: Record<PresetKey, string>;
  /** Every closed month on record, newest first: the only months a range may hold. */
  closed: string[];
  /** A window has been asked for and has not arrived. */
  pending: boolean;
  onChange: (choice: PeriodChoice) => void;
}) {
  const years = closed.map((m) => Number(m.slice(0, 4)));
  /* With nothing closed there is no range to make; the grid shows this year, empty. */
  const fallback = Number(new Date().toISOString().slice(0, 4));
  const have = new Set(closed);
  return (
    <RangePicker
      label={"preset" in choice ? PRESET_LABEL[choice.preset] : spanOf([choice.from, choice.to])}
      /* The months beside a PRESET's name; a custom range's name already is its months. */
      detail={pending ? "loading…" : "preset" in choice && "ids" in resolved ? resolved.span : undefined}
      presets={PRESET_GROUPS.map((g) => g.map((k) => ({ key: k, label: PRESET_LABEL[k], detail: presets[k] })))}
      value={choice}
      range={"ids" in resolved ? { from: resolved.ids.at(-1)!, to: resolved.ids[0]! } : undefined}
      selectable={(m) => have.has(m)}
      minYear={years.length ? Math.min(...years) : fallback}
      maxYear={years.length ? Math.max(...years) : fallback}
      onChange={onChange} />
  );
}
