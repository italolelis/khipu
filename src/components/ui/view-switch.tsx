"use client";
import type { ComponentType } from "react";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   One control, for a screen that has more than one reading of the same data.

   Cashflow grew this first — a Sankey, a ranked bar chart and a table, all
   describing one month, stacked so the reader scrolled past two of them to
   reach the one they wanted. Portfolio has the same problem one level up: six
   sections answering three unrelated questions on a single scroll.

   THE MARKUP WAS ABOUT TO EXIST TWICE, which is how this app previously ended
   up with four card headers and two filter bars that had each drifted a little.
   So it is a component before the second copy is written, not after.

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

export type ViewOption<K extends string> = {
  key: K;
  label: string;
  /** Required. A view with an icon beside two without is a broken row, and
   *  every reading of a screen has a shape worth naming. */
  icon: ComponentType<{ className?: string }>;
};

export function ViewSwitch<K extends string>({
  views, value, onChange, label,
}: {
  views: readonly ViewOption<K>[];
  value: K;
  onChange: (key: K) => void;
  /** Names the group for a screen reader. "Cashflow view", "Portfolio view". */
  label: string;
}) {
  return (
    <div
      role="group" aria-label={label} data-slot="view-switch"
      className="flex shrink-0 gap-0.5 rounded-lg bg-surface-2 p-0.5"
    >
      {views.map((v) => (
        <button
          key={v.key} type="button" onClick={() => onChange(v.key)}
          aria-pressed={value === v.key}
          className={cn(
            "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] transition-colors",
            value === v.key
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <v.icon className="size-3.5" aria-hidden /> {v.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The same control without icons, for a short choice inside a form: expiry,
 * access level. ViewSwitch insists on an icon because a reading of a screen
 * has a shape worth naming; four lengths of time do not, and a decorative icon
 * on each would be noise. Same classes, so the two cannot drift apart.
 */
export function Segmented<K extends string>({
  options, value, onChange, label, disabled,
}: {
  options: readonly { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <div
      role="group" aria-label={label} data-slot="segmented"
      className="flex w-fit max-w-full flex-wrap gap-0.5 rounded-lg bg-background p-0.5 ring-1 ring-border"
    >
      {options.map((o) => (
        <button
          key={o.key} type="button" disabled={disabled} onClick={() => onChange(o.key)}
          aria-pressed={value === o.key}
          className={cn(
            "rounded-md px-2.5 py-1 text-[12px] transition-colors disabled:opacity-55",
            value === o.key
              ? "bg-secondary text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
