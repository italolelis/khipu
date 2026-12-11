"use client";
import { useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { Modal } from "@/components/ui/modal";
import { Dt } from "@/components/ui/date-text";
import { WithAmounts } from "@/components/ui/money";
import { usePrivacy } from "@/components/ui/privacy";
import { TONE_TEXT, type Tone } from "@/components/ui/tone";
import { ScoreRings } from "@/components/charts/ScoreRings";
import {
  band, BAND_LABEL, type AreaId, type Band, type HealthScore,
} from "@/lib/health-score";
import { spanOf } from "@/lib/overview-period";
import type { Overview } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   The financial health score, beside the overview's lead figure, and its working.

   THE SCORE IS BESIDE LEFT OVER, NOT ITS HEADLINE (#105, ADR-0039). It was the
   page's hero; the page now leads with what was given no job (`./MoneyFlow.tsx`)
   and reads the score beside it, because the summary and the figure are read
   together. It stays the number inside three rings — one per area, each closed
   as far as that area earned its points — with the band in Khipu's own words and
   how it moved, and its working is one click away: all nine checks, each saying
   what it found and what full marks needs. It is an `h2` and its figure is
   `score-value`, not `hero-value`: the page has one hero figure and one `h1`, and
   it is Left over. Net worth left this card for the one that shows what is owned.

   `lib/health-score.ts` is the formula; this file only draws it.
--------------------------------------------------------------------------- */

const BAND_TONE: Record<Band, Tone> = { strong: "pos", steady: "default", fragile: "warn", "at-risk": "neg" };
/* A ring's colour says how that area is doing, from the same four bands. */
const BAND_VAR: Record<Band, string> = {
  strong: "var(--pos)", steady: "var(--chart-1)", fragile: "var(--chart-4)", "at-risk": "var(--neg)",
};
const AREA_ORDER: AreaId[] = ["safety", "flow", "investing"];

/** The snapshot to compare against: the newest at least four weeks old. */
function trendOf(health: HealthScore, history: Overview["healthHistory"]) {
  const cutoff = new Date(Date.now() - 28 * 86_400_000).toISOString().slice(0, 10);
  const then = [...history].reverse().find((p) => p.day <= cutoff) ?? history[0];
  if (!then || then.day === new Date().toISOString().slice(0, 10)) return null;
  /* Only like with like: a score out of 85 measurable points then and 100 now
     moved because the app learned more, not because anything changed. */
  if (then.measurable !== health.measurable) return { day: then.day, comparable: false as const };
  return { day: then.day, comparable: true as const, change: health.score - then.score };
}

export function ScoreAside({ data }: { data: Overview }) {
  const h = data.health;
  const b = band(h.score, h.measurable);
  const trend = trendOf(h, data.healthHistory);
  const [open, setOpen] = useState(false);

  return (
    <section data-slot="score" className="flex flex-col gap-3 pt-1">
      {/* WHICH MONTHS, BECAUSE THEY ARE NOT THE TIMEFRAME'S (#113 review). The score's flow checks read
          the closed year of `lib/baseline` and never the picked window, while the Left over beside
          it follows the picker, so with "Last 3 months" chosen the card held two figures over
          different months and said so nowhere. ON THE HEADING'S OWN LINE, so it costs a phone no
          height (the overview's phone budget is measured and was already over). Absent when nothing
          has closed. */}
      <div className="flex flex-wrap items-baseline gap-x-2.5">
        <h2 className="text-[12px] font-medium text-muted-foreground">Financial health</h2>
        {data.year && data.year.ids.length > 0 && (
          <p data-slot="score-window" className="text-[11.5px] leading-none text-muted-foreground/80">
            {spanOf(data.year.ids)} · not the timeframe
          </p>
        )}
      </div>
      {/* AT PHONE WIDTH THE RING AND ITS WORDS SIT SIDE BY SIDE, with a smaller ring: at 148px the
          words' 220px minimum wrapped them under it and the card took a screen, pushing the stat
          row below the fold. From `sm` up it is the layout it was. */}
      <div className="flex items-center gap-x-4 sm:flex-wrap sm:gap-x-7 sm:gap-y-4">
        {/* The score is a button: its working opens from it. */}
        <button type="button" onClick={() => setOpen(true)} aria-label={`Financial health ${h.score} of ${h.measurable} — see what it is made of`}
          className="rounded-full outline-offset-4 transition-transform hover:scale-[1.02]">
        <ScoreRings
          className="max-sm:[--ring:112px]"
          rings={AREA_ORDER.map((id) => {
            const a = h.areas.find((x) => x.id === id)!;
            const ab = band(a.points, a.measurable);
            return {
              key: id, label: a.label,
              share: a.measurable > 0 ? a.points / a.measurable : 0,
              color: ab ? BAND_VAR[ab] : "var(--muted-foreground)",
            };
          })}
        >
          <span data-slot="score-value" className="font-display text-[46px] leading-none font-semibold tracking-tight tnum max-sm:text-[34px]">
            {h.score}
          </span>
          <span className="mt-0.5 text-[11px] text-muted-foreground">of {h.measurable}</span>
        </ScoreRings>
        </button>

        <div className="flex min-w-0 flex-1 flex-col gap-2.5 sm:min-w-[220px]">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            {b && <span className={cn("text-[20px] font-semibold", TONE_TEXT[BAND_TONE[b]])}>{BAND_LABEL[b]}</span>}
            {trend === null ? (
              <span className="text-[12.5px] text-muted-foreground">first score — the trend starts today</span>
            ) : !trend.comparable ? (
              <span className="text-[12.5px] text-muted-foreground">
                not comparable with <Dt iso={trend.day} /> — fewer checks could be scored then
              </span>
            ) : (
              <span className={cn("inline-flex items-baseline gap-1 text-[13px] tnum",
                TONE_TEXT[trend.change > 0 ? "pos" : trend.change < 0 ? "neg" : "muted"])}>
                {trend.change > 0 ? <ArrowUp className="size-3 self-center" aria-hidden />
                  : trend.change < 0 ? <ArrowDown className="size-3 self-center" aria-hidden /> : null}
                {trend.change === 0 ? "unchanged" : `${Math.abs(trend.change)} points`}
                <span className="text-muted-foreground">since <Dt iso={trend.day} /></span>
              </span>
            )}
          </div>

          <ul data-slot="score-areas" className="flex flex-col gap-1">
            {AREA_ORDER.map((id) => {
              const a = h.areas.find((x) => x.id === id)!;
              const ab = band(a.points, a.measurable);
              return (
                <li key={id} className="flex items-center gap-2 text-[12.5px]">
                  <span className="size-2 shrink-0 rounded-full" style={{ background: ab ? BAND_VAR[ab] : "var(--muted-foreground)" }} aria-hidden />
                  <span className="w-28 text-muted-foreground max-sm:w-24">{a.label}</span>
                  <span className="font-semibold tnum">{a.points}</span>
                  <span className="text-muted-foreground tnum">/ {a.measurable === a.max ? a.max : `${a.measurable} of ${a.max}`}</span>
                </li>
              );
            })}
          </ul>

          <button type="button" onClick={() => setOpen(true)}
            className="inline-flex w-fit items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground">
            See what it&apos;s made of <ChevronRight className="size-3" aria-hidden />
          </button>
        </div>
      </div>
      {open && (
        <Modal wide label="What the financial health score is made of" title="What the score is made of"
          description={h.measurable < 100
            ? `${h.score} of ${h.measurable} measurable points — ${100 - h.measurable} could not be scored yet.`
            : `${h.score} of 100 points. Each check scores partly, and says what would earn the rest.`}
          onClose={() => setOpen(false)}>
          <ScoreChecks health={h} />
        </Modal>
      )}
    </section>
  );
}

/** All nine checks, by area: what each found, its points, and what full marks needs. */
export function ScoreChecks({ health: h }: { health: HealthScore }) {
  /* A TOOLTIP CANNOT HOLD A MARKER, and the formula's sentences quote amounts. So
     with privacy on, a full-marks row keeps its sentence for the screen reader
     (the `sr-only` span below) and loses the hover copy, which is a screen. */
  const blurred = usePrivacy();
  return (
      <div data-slot="score-checks" className="grid gap-5 md:grid-cols-3">
        {AREA_ORDER.map((id) => {
          const a = h.areas.find((x) => x.id === id)!;
          return (
            <div key={id} className="flex flex-col gap-2.5">
              <div className="flex items-baseline justify-between border-b border-border pb-1.5 text-[12px]">
                <span className="font-semibold">{a.label}</span>
                <span className="tnum text-muted-foreground">{a.points} / {a.max}</span>
              </div>
              {h.checks.filter((x) => x.area === id).map((x) => {
                /* WHAT IS FINE IS ONE LINE; WHAT IS NOT SAYS WHY AND WHAT TO DO.
                   Every check printing its finding put a hundred words on the
                   first screen, most of them confirming things that need nothing.
                   A check at full marks keeps its finding as the row's tooltip and
                   for a screen reader — still on the page, no longer in the way. */
                const full = x.points !== undefined && x.points === x.max;
                const detail = x.points === undefined ? x.withheld : x.found;
                return (
                  <div key={x.id} data-check={x.id} title={full && !blurred ? detail : undefined}
                    className="flex flex-col gap-0.5 text-[12px] leading-snug">
                    <div className="flex items-baseline gap-2">
                      <span className="font-medium">{x.label}</span>
                      <span className={cn("ml-auto tnum", x.points === undefined ? TONE_TEXT.muted
                        : TONE_TEXT[full ? "pos" : x.points === 0 ? "neg" : "warn"])}>
                        {x.points === undefined ? "–" : x.points} / {x.max}
                      </span>
                    </div>
                    <span className={full ? "sr-only" : "text-muted-foreground"}>{detail && <WithAmounts text={detail} />}</span>
                    {x.next && <span className="text-foreground/80">→ <WithAmounts text={x.next} /></span>}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
  );
}
