"use client";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { Money } from "@/components/ui/money";
import { cn } from "@/lib/utils";
import { cordPath, cordsLayout, plyPaths } from "./cords-model";

/* ---------------------------------------------------------------------------
   What came in, and where it went, as a khipu: a trunk and the cords tied to it.

   THE ONE PICTURE THE OVERVIEW IS ABOUT, and the product's own name. It replaced a row
   of three tiles that asked the reader to subtract; here the subtraction is drawn.

   NOT RECHARTS, AND NOT A CHART WITH AN AXIS (ADR-0048). It is four shapes from a pure
   layout (`cords-model.ts`), in the server's markup, so it does not wait for the
   browser and its labels are text a reader can select and a test can find.

   THE LABELS CARRY EVERY FIGURE; the drawing is `aria-hidden`. A cord's colour is its
   bucket's everywhere (`lib/buckets.ts`), and its name is beside it, so nothing here is
   said by colour alone.
--------------------------------------------------------------------------- */

export type Cord = {
  key: string;
  label: string;
  amount: number;
  color: string;
  /** The darker step the cord is tied with. */
  knot: string;
  /** One short line under the label. Not on a phone, where the label column is narrow. */
  note?: ReactNode;
  /** The rows behind the figure. */
  href?: string;
};

export function Cords({ moneyIn, cords, currency, inLabel = "Money in", inHref, className }: {
  moneyIn: number; cords: Cord[]; currency: string;
  inLabel?: string; inHref?: string; className?: string;
}) {
  const [on, setOn] = useState<string | null>(null);
  const layout = useMemo(() => cordsLayout(moneyIn, cords), [moneyIn, cords]);
  if (!layout) return null;
  const at = (v: number) => `${(v / layout.height) * 100}%`;
  const of = new Map(cords.map((c) => [c.key, c]));
  const shorter = cords.reduce((n, c) => n + Math.max(c.amount, 0), 0) - moneyIn;

  return (
    <div data-slot="cords"
      className={cn("grid h-[300px] max-sm:mt-6 grid-cols-[minmax(0,1fr)_176px] gap-6 sm:h-[330px] sm:grid-cols-[minmax(0,1fr)_minmax(180px,300px)]", className)}>
      <div className="relative">
        <div aria-hidden>
          <svg viewBox={`0 0 1000 ${layout.height}`} preserveAspectRatio="none"
            className="absolute inset-y-0 left-3.5 h-full w-[calc(100%-1.75rem)]">
            {layout.cords.map((c) => (
              <g key={c.key} className="transition-opacity" opacity={on && on !== c.key ? 0.3 : 1}>
                <path d={cordPath(c)} style={{ fill: of.get(c.key)!.color }} />
                {plyPaths(c).map((d) => (
                  <path key={d} d={d} fill="none" vectorEffect="non-scaling-stroke"
                    style={{ stroke: "var(--background)", strokeOpacity: 0.28 }} />
                ))}
              </g>
            ))}
          </svg>
          <div className="absolute left-0 w-3.5 rounded-[5px] bg-foreground"
            style={{ top: at(layout.trunk.top), height: at(layout.trunk.height) }} />
          {layout.short && (
            <div data-slot="cords-short" className="absolute left-0 w-3.5 rounded-[5px] border-2 border-foreground bg-background"
              style={{ top: at(layout.short.top), height: at(layout.short.height) }} />
          )}
          {layout.cords.map((c) => (
            <div key={c.key} className={cn("absolute right-0 w-3.5 rounded-[5px] transition-opacity", on && on !== c.key && "opacity-30")}
              style={{ top: at(c.knot.top), height: at(c.knot.height), background: of.get(c.key)!.knot }} />
          ))}
        </div>
        {/* At the head of the trunk; on a phone above the whole drawing, because the first cord
            starts to climb before the words have ended. */}
        <p className="absolute left-0 -translate-y-8 text-base font-medium whitespace-nowrap max-sm:top-0!" style={{ top: at(layout.trunk.top) }}>
          <Go href={inHref}>{inLabel} <span className="font-semibold"><Money n={moneyIn} currency={currency} /></span></Go>
        </p>
        {layout.short && (
          <p className="absolute left-6 translate-y-1 text-sm whitespace-nowrap" style={{ top: at(layout.short.top + layout.short.height) }}>
            <span className="font-semibold"><Money n={shorter} currency={currency} /></span> more than came in
          </p>
        )}
      </div>
      <ul className="relative">
        {layout.cords.map((c) => {
          const part = of.get(c.key)!;
          return (
            <li key={c.key} data-cord={c.key} className="absolute inset-x-0 -translate-y-1/2" style={{ top: at(c.centre) }}
              onPointerEnter={() => setOn(c.key)} onPointerLeave={() => setOn(null)}>
              <Go href={part.href} block>
                <span className="flex items-baseline justify-between gap-3 text-base font-medium sm:text-xl">
                  <span>{part.label}</span>
                  <span className="font-semibold sm:font-medium"><Money n={part.amount} currency={currency} /></span>
                </span>
                {part.note && <span className="block text-base text-muted-foreground max-sm:hidden">{part.note}</span>}
              </Go>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** A figure that opens its rows when it has any to open. */
function Go({ href, block, children }: { href?: string; block?: boolean; children: ReactNode }) {
  if (!href) return <>{children}</>;
  return <Link href={href} className={cn("rounded-sm underline-offset-4 hover:underline", block && "block hover:no-underline")}>{children}</Link>;
}
