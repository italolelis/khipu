"use client";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { Modal } from "@/components/ui/modal";
import { Dt } from "@/components/ui/date-text";
import { WithAmounts } from "@/components/ui/money";
import { usePrivacy } from "@/components/ui/privacy";
import { TONE_TEXT, type Tone } from "@/components/ui/tone";
import {
  band, BAND_LABEL, type AreaId, type Band, type HealthScore,
} from "@/lib/health-score";
import { spanOf } from "@/lib/overview-period";
import type { Overview } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   The financial health score, beside the overview's lead figure, and its working.

   THE SCORE IS BESIDE LEFT OVER, NOT ITS HEADLINE (#105, ADR-0039). It is an `h2` and
   its figure is `score-value`, not `hero-value`: the page has one hero figure and one
   `h1`, and it is Left over.

   THREE BARS, NOT THREE RINGS (ADR-0048). The areas were concentric rings, each closed as
   far as it had earned its points, and a ring's length is its angle times its radius: the
   outer one looked fuller than the inner at the same share. Three bars on one scale are
   compared at a glance, and each prints its points beside it. They are ink, because how
   well an area is doing is said by its length and its number, and by the band in words.

   ITS WORKING IS ONE CLICK AWAY: all nine checks, each saying what it found and what full
   marks needs. `lib/health-score.ts` is the formula; this file only draws it.
--------------------------------------------------------------------------- */

const BAND_TONE: Record<Band, Tone> = { strong: "default", steady: "default", fragile: "warn", "at-risk": "neg" };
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

export function ScoreAside({ data, sameWindow = true }: {
  data: Overview;
  /** The page's timeframe is the score's own year. When it is not, the card says which months it reads. */
  sameWindow?: boolean;
}) {
  const h = data.health;
  const b = band(h.score, h.measurable);
  const trend = trendOf(h, data.healthHistory);
  const [open, setOpen] = useState(false);

  return (
    <section data-slot="score" className="flex flex-col gap-2">
      <h2 className="text-xl font-medium">Financial health</h2>
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span data-slot="score-value" className="text-2xl font-semibold">{h.score}</span>
        <span className="text-base text-muted-foreground">
          of {h.measurable}{b && <>, <span className={TONE_TEXT[BAND_TONE[b]]}>{BAND_LABEL[b].toLowerCase()}</span></>}
        </span>
      </p>
      <ul data-slot="score-areas" className="flex flex-col gap-1">
        {AREA_ORDER.map((id) => {
          const a = h.areas.find((x) => x.id === id)!;
          return (
            <li key={id} className="grid grid-cols-[104px_minmax(0,1fr)_auto] items-center gap-3 text-base">
              <span>{a.label}</span>
              <span aria-hidden className="h-2 overflow-hidden rounded-[4px] bg-border">
                <span className="block h-full rounded-[4px] bg-foreground"
                  style={{ width: `${a.measurable > 0 ? (a.points / a.measurable) * 100 : 0}%` }} />
              </span>
              <span className="min-w-14 text-right tnum text-muted-foreground">
                {a.points} / {a.measurable === a.max ? a.max : `${a.measurable} of ${a.max}`}
              </span>
            </li>
          );
        })}
      </ul>
      {/* WHICH MONTHS, WHEN THEY ARE NOT THE TIMEFRAME'S (#113 review). The score's flow checks
          read the closed year of `lib/baseline` and never the picked window, so with "Last 3
          months" chosen the page holds two figures over different months. Said only then: with
          the year picked, as the page opens, both are the same months. */}
      {!sameWindow && data.year && data.year.ids.length > 0 && (
        <p data-slot="score-window" className="text-sm text-muted-foreground">
          Always over {spanOf(data.year.ids)}, whatever months are picked.
        </p>
      )}
      <p className="flex flex-wrap items-baseline gap-x-3 text-sm text-muted-foreground">
        <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog"
          className="cursor-pointer text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground">
          What it is made of
        </button>
        {trend !== null && (!trend.comparable ? (
          <span>Not comparable with <Dt iso={trend.day} />: fewer checks could be scored then.</span>
        ) : (
          <span>
            {trend.change === 0 ? "Unchanged" : `${trend.change > 0 ? "Up" : "Down"} ${Math.abs(trend.change)}`}
            {" "}since <Dt iso={trend.day} />
          </span>
        ))}
      </p>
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
              <div className="flex items-baseline justify-between border-b border-border pb-1.5 text-sm">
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
                    className="flex flex-col gap-0.5 text-sm">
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
