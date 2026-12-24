"use client";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";
import { EvilRadialChart } from "@/components/evilcharts/charts/recharts-radial-chart";

const { RadialBar } = EvilRadialChart;

/* ---------------------------------------------------------------------------
   Concentric rings, one per part of a whole score, with the score inside.

   EACH RING IS A SHARE OF ITS OWN MAXIMUM, on a pinned 0–100 scale, so a ring
   three-quarters closed means that area earned three-quarters of its points
   whatever its weight — the weights are in the legend beside it, as points.
   The figure in the middle is the caller's: this draws the rings, the hero
   states the number. `aria-hidden` on the drawing; the legend says it in words.

   THE SIZE IS A CSS VARIABLE, NOT A PROP, so the caller can change it at a breakpoint
   (`max-sm:[--ring:112px]`). It was a `size` prop written into an inline style, which no
   media query can override: on a 412px phone the 148px ring left no room beside it for
   the score's words, they wrapped under it, and the card took a whole screen.
--------------------------------------------------------------------------- */

export type Ring = { key: string; label: string; share: number; color: string };

export function ScoreRings({ rings, className, children }: {
  rings: Ring[]; className?: string; children?: ReactNode;
}) {
  const config = Object.fromEntries(rings.map((r) => [r.key, {
    label: r.label, colors: { light: [r.color], dark: [r.color] },
  }])) satisfies ChartConfig;
  return (
    <div className={cn("relative size-[var(--ring)] shrink-0 [--ring:148px]", className)}>
      <div className="absolute inset-0" aria-hidden>
        <EvilRadialChart
          data={rings.map((r) => ({ name: r.key, value: Math.max(0, Math.min(100, r.share * 100)) }))}
          config={config} nameKey="name" max={100}
          innerRadius="56%" outerRadius="100%"
          className="aspect-square h-full w-full"
        >
          <RadialBar dataKey="value" barSize={8} cornerRadius={6} showBackground />
        </EvilRadialChart>
      </div>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        {children}
      </div>
    </div>
  );
}
