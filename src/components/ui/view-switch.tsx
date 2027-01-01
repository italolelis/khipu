"use client";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   One control, for a choice between a few readings of the same thing.

   Cashflow grew this first — a Sankey, a ranked bar chart and a table, all
   describing one month, stacked so the reader scrolled past two of them to
   reach the one they wanted. Portfolio has the same problem one level up: six
   sections answering three unrelated questions on a single scroll.

   THE MARKUP WAS ABOUT TO EXIST TWICE, which is how this app previously ended
   up with four card headers and two filter bars that had each drifted a little.
   So it is a component before the second copy is written, not after. It then DID
   exist twice, once with icons and once without; the icons went (ADR-0048), and
   the two became this.

   WORDS, NOT GLYPHS. "Day, Week, Month, Year" each carried a small picture of a
   calendar, which nobody reads and which cost a phone the room for the words.

   THE CHOSEN ONE IS FILLED WITH INK. It was a paler tile inside a pale tray, one
   grey apart from the ones that were not chosen.

   IT OWNS NO STATE AND NO URL. Where the choice lives is the caller's decision
   and the two callers differ deliberately: Cashflow's view is `useState`,
   because it is one card's rendering of a month that IS in the URL; Portfolio's
   is in the query string, because it selects which half of the page exists and
   a reader who lands on Returns should be able to send that link.

   `aria-pressed` rather than `role="tablist"`. These are not tabs in the ARIA
   sense — there is no tab panel relationship to announce, the content below is
   the page — and a half-implemented tablist is worse for a screen reader than
   an honest group of toggle buttons.
--------------------------------------------------------------------------- */

export type ViewOption<K extends string> = { key: K; label: string };

/** The look of one toggle in a set. `FilterBar`'s tabs are the same thing and share it. */
export const choiceClass = (chosen: boolean) => cn(
  "min-h-10 rounded-lg border px-3 py-1.5 text-base font-medium transition-colors disabled:opacity-55",
  chosen
    ? "border-foreground bg-foreground text-background"
    : "border-border bg-background text-foreground hover:bg-accent",
);

export function ViewSwitch<K extends string>({
  views, value, onChange, label, disabled,
}: {
  views: readonly ViewOption<K>[];
  value: K;
  onChange: (key: K) => void;
  /** Names the group for a screen reader. "Cashflow view", "Portfolio view". */
  label: string;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={label} data-slot="view-switch" className="flex flex-wrap gap-2">
      {views.map((v) => (
        <button
          key={v.key} type="button" disabled={disabled} onClick={() => onChange(v.key)}
          aria-pressed={value === v.key}
          className={choiceClass(value === v.key)}
        >
          {v.label}
        </button>
      ))}
    </div>
  );
}
