import type { ReactNode } from "react";
import { Money } from "@/components/ui/money";
import { pct } from "@/lib/format";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   One whole and its parts, as one bar. A length, because a reader judges a length
   accurately and an angle they do not: this is what the app has instead of a donut.

   HTML AND NOT A CHART (ADR-0048). There is one row, no axis and nothing to scale, so
   the browser's own flexbox is the layout: each part grows by its value. It is in the
   server's markup, it prints, and it is right at every width without being measured.

   THE BAR IS `aria-hidden` AND THE LEGEND IS THE FIGURE. A part is named inside the bar
   only where the name fits, so every caller gives the names and amounts as text:
   `PartsLegend`, or labels of its own.
--------------------------------------------------------------------------- */

export type Part = {
  key: string;
  label: string;
  value: number;
  color: string;
  /** The text colour that can be read on `color`. Without one the part is not named inside the bar. */
  on?: string;
};

/** A part this wide has room for one word at 16px, on a phone too. */
const NAMED_FROM = 0.2;

export function PartsBar({ parts, tall = false, className }: {
  parts: Part[];
  /** 80px instead of 56, for the page the bar is the subject of. */
  tall?: boolean;
  className?: string;
}) {
  const live = parts.filter((p) => p.value > 0);
  const sum = live.reduce((n, p) => n + p.value, 0);
  if (!live.length) return null;
  return (
    <div data-slot="parts-bar" aria-hidden
      className={cn("flex w-full gap-0.5 overflow-hidden rounded-lg", tall ? "h-14 sm:h-20" : "h-12 sm:h-14", className)}>
      {live.map((p) => (
        <div key={p.key} data-part={p.key} title={p.label}
          className="flex min-w-[3px] items-center overflow-hidden"
          style={{ flex: `${p.value} 1 0`, background: p.color, color: p.on }}>
          {p.on && p.value / sum >= NAMED_FROM && (
            <span className="truncate px-4 text-base font-semibold">{p.label}</span>
          )}
        </div>
      ))}
    </div>
  );
}

/** Every part by name, with its amount. */
export function PartsLegend({ parts, currency, share = false, className }: {
  parts: Array<Part & { note?: ReactNode }>; currency: string;
  /** Print each part's share of the whole after its amount. */
  share?: boolean;
  className?: string;
}) {
  const live = parts.filter((p) => p.value > 0);
  const sum = live.reduce((n, p) => n + p.value, 0);
  return (
    <ul data-slot="parts-legend" className={cn("flex flex-wrap gap-x-6 gap-y-2 text-base", className)}>
      {live.map((p) => (
        <li key={p.key} className="flex items-center gap-2">
          <Swatch color={p.color} />
          <span>{p.label}</span>
          <span className="font-semibold"><Money n={p.value} currency={currency} /></span>
          {share && <span className="text-muted-foreground">{pct((p.value / sum) * 100, 0)}</span>}
        </li>
      ))}
    </ul>
  );
}

/** The square that ties a name to its colour, everywhere a legend is drawn. */
export function Swatch({ color, className }: { color: string; className?: string }) {
  return <span aria-hidden className={cn("size-3 shrink-0 rounded-[3px]", className)} style={{ background: color }} />;
}
