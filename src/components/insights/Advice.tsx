"use client";
import { useState } from "react";
import { PieChart, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { WithAmounts } from "@/components/ui/money";
import { ExpandableRow } from "@/components/ui/section";
import { HORIZON_TONE, TONE_TEXT } from "@/components/ui/tone";
import type { AdviceAction, CachedAdvice, Finding } from "@/lib/ai/advice";
import { cn } from "@/lib/utils";

/**
 * Severity drives colour, and "healthy" is a first-class outcome — a review
 * that can only ever report problems teaches you to discount it.
 */
const SEVERITY: Record<Finding["severity"], { color: string }> = {
  critical: { color: "var(--neg)" },
  notable: { color: "var(--chart-4)" },
  minor: { color: "var(--chart-1)" },
  healthy: { color: "var(--pos)" },
};

const ORDER: Finding["severity"][] = ["critical", "notable", "minor", "healthy"];

/* ---------------------------------------------------------------------------
   The plan the model wrote, and the holdings read folded into the same call.

   BELOW THE FIGURES AND SHUT BY DEFAULT, which is the rule and not a taste.
   The card once opened the page, on the argument that someone opening a
   finance app wants to know what to do and the numbers are how they check it
   afterwards. Measured, it put 240 words in front of the reader before a
   single figure about their own money; NN/g's eye-tracking puts 65% of
   above-fold attention in the top half of the first viewport, and their own
   testing of AI output found people "did not have the patience to read through
   everything". Every comparable either buries it or refuses to generate it.

   PRESENTATIONAL. It used to own the cached state, the transition and the
   Rethink button, and render itself as a `Section`. Since the portfolio review
   folded in, that button rewrites every word a model wrote on the route — so it
   belongs to the page, not to one block of three. `views/Insights.tsx` holds
   the state and draws the control beside the figure; this draws the answer, and
   the helpers below give the group heading its summary and counts.
--------------------------------------------------------------------------- */

export function usePlanActions(cached: CachedAdvice | null) {
  return planParts(cached);
}

/** What the group's heading shows: how much there is, and how old it is. */
export function planParts(cached: CachedAdvice | null) {
  const actionCount = cached?.advice?.actions?.length ?? 0;
  const urgent = (cached?.advice?.actions ?? []).filter((a) => a.horizon === "now").length;
  const review = cached?.advice?.portfolio;
  /* Keep each finding paired with its verdict through the sort, which is by
     severity rather than by the order the model happened to emit them in. */
  const findings = (review?.findings ?? [])
    .map((f, i) => ({ f, v: cached?.verdicts?.[i] }))
    .sort((a, b) => ORDER.indexOf(a.f.severity) - ORDER.indexOf(b.f.severity));
  return { actionCount, urgent, review, findings, worst: findings[0]?.f.severity };
}

/**
 * The one line worth reading when the plan is shut, in priority order.
 *
 * THE CAVEAT OUTRANKS THE HEADLINE. A stale headline describes figures that
 * have moved, so leading with it would be the page asserting something it has
 * just disclaimed. It is still one click down, where the body prints it.
 */
export function planSummary(cached: CachedAdvice | null, aiConnected: boolean): string {
  if (cached) {
    return cached.stale
      ? "Your figures have changed since this was written. It may describe a position "
        + "you no longer hold — rethink it before acting."
      : cached.advice.headline;
  }
  return aiConnected
    ? "No plan yet. Generate one and the model will order these findings, merge the ones "
      + "that are really the same problem, and say what to do first."
    : "Connect OpenRouter in Settings to turn the findings below into an ordered plan.";
}

export function Advice({ cached, error }: {
  cached: CachedAdvice | null;
  error: string | null;
}) {
  const { review, findings, worst } = planParts(cached);

  return (
    <>
      {error && <p className="text-[12.5px] text-[var(--neg)]">{error}</p>}

      {cached && (
        <>
          {/* ALWAYS, NOW THAT `summary` GOES WHEN THE SECTION OPENS. The header
              carries the headline shut and the body carries it open, so it is
              on screen in both states and never twice at once. */}
          <p className="text-[14px] leading-relaxed font-medium"><WithAmounts text={cached.advice.headline} /></p>

          {/* ALL OF THEM SHUT, INCLUDING THE FIRST.
              It used to open action one, on the argument that there is always a
              next thing and making the reader click to see it would be coy.
              That was written while this whole section was shut inside the
              overview, where the two disclosures cost nothing until both were
              opened. Here the section opens with the page, so action one's two
              paragraphs land above the fold — measured at 1440x900 they are
              most of the 83 words that took this route from 160 to 243.

              AND THE HEADLINE ALREADY IS THE ANSWER. "Emergency fund is X short
              of your target, and idle cash is costing you Y a year — both
              fixable this week" sits directly above,
              with five titled actions and their impacts under it. Nothing is
              coy about a list that states its own conclusion first. */}
          <ol className="flex flex-col gap-2.5">
            {cached.advice.actions.map((a, i) => (
              <li key={i}>
                <ActionRow action={a} index={i} />
              </li>
            ))}
          </ol>

          {/* THE HOLDINGS REVIEW, FROM THE SAME CALL. It used to be a second
              `Assist` on `/portfolio` with its own prompt, its own model lane
              and no cache — every press billed again for an unchanged
              portfolio. It is one answer now, and it sits BELOW the plan
              because the plan is what to do and this is what the holdings are.

              SHUT BY DEFAULT AND SUMMARISED ON THE OUTSIDE. Five findings at
              four lines each is most of a screen, which is the shape NN/g's
              testing of AI output calls overwhelming. An empty `assessment`
              means no holdings were sent, and the block is absent rather than
              saying so — there is nothing to report and the absence is not a
              claim about a portfolio. */}
          {review?.assessment && (
            <details className="rounded-lg border border-border px-4 py-3">
              <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-[12px] font-semibold">
                <PieChart className="size-3.5 text-[var(--brand)]" aria-hidden />
                The portfolio
                {review.findings.length > 0 && (
                  <span className="font-normal text-muted-foreground">
                    {review.findings.length} finding{review.findings.length === 1 ? "" : "s"}
                    {worst && <> · <span style={{ color: SEVERITY[worst].color }}>{worst}</span></>}
                  </span>
                )}
              </summary>

              <p className="mt-2.5 text-[12.5px] leading-relaxed"><WithAmounts text={review.assessment} /></p>

              <ol className="mt-2.5 flex flex-col gap-2">
                {findings.map(({ f, v }, i) => (
                  <li key={i} className="rounded-lg bg-surface-2 px-3.5 py-3">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ background: SEVERITY[f.severity].color }}
                        aria-hidden
                      />
                      <span className="text-[13px] font-semibold"><WithAmounts text={f.title} /></span>
                      <span className="text-[11px] text-muted-foreground">{f.severity}</span>
                    </div>
                    <p className="mt-1 text-[12.5px] leading-relaxed"><WithAmounts text={f.observation} /></p>
                    <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
                      <WithAmounts text={f.implication} />
                    </p>
                    {f.suggestion && (
                      <p className="mt-1 text-[12.5px] leading-relaxed">
                        <span className="font-medium">What could change: </span><WithAmounts text={f.suggestion} />
                      </p>
                    )}
                    {f.basedOn.length > 0 && (
                      <p className="mt-1 font-mono text-[11px] text-muted-foreground/80">
                        Based on: <WithAmounts text={f.basedOn.join(" · ")} />
                      </p>
                    )}
                    {/* THE UNGROUNDED-FIGURE WARNING, which is the whole reason
                        the verdicts are stored beside the payload. A finding
                        citing a number we did not send is the one failure mode
                        that makes a review actively harmful. */}
                    {v && !v.ok && (
                      <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--chart-4)]">
                        ⚠ <WithAmounts text={v.reason} />
                      </p>
                    )}
                  </li>
                ))}
              </ol>

              {review.dataGaps.length > 0 && (
                <div className="mt-2.5">
                  <p className="text-[12px] font-semibold">Limits of this analysis</p>
                  <ul className="mt-1 flex flex-col gap-1">
                    {review.dataGaps.map((g, i) => (
                      <li key={i} className="text-[12px] leading-relaxed text-muted-foreground">— <WithAmounts text={g} /></li>
                    ))}
                  </ul>
                </div>
              )}
            </details>
          )}

          {cached.advice.watchOut.length > 0 && (
            <div className="rounded-lg border border-border px-4 py-3">
              <p className="flex items-center gap-1.5 text-[12px] font-semibold">
                <TriangleAlert className="size-3.5 text-[var(--chart-4)]" aria-hidden />
                Worth keeping an eye on
              </p>
              <ul className="mt-1.5 flex flex-col gap-1">
                {cached.advice.watchOut.map((w, i) => (
                  <li key={i} className="text-[12px] leading-relaxed text-muted-foreground">— <WithAmounts text={w} /></li>
                ))}
              </ul>
            </div>
          )}

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Model-written from figures computed on this machine. Not financial, tax or legal
            advice{cached.costUsd
              /* WHAT THE CALL COST stays readable with privacy on: the API bill,
                 not the reader's money (`lib/privacy-exempt.ts`). */
              ? <span data-privacy-exempt="ai-spend">{` · $${cached.costUsd.toFixed(4)}`}</span>
              : null}.
          </p>
        </>
      )}
    </>
  );
}

/**
 * One step of the plan.
 *
 * The first opens by default — there is always a next thing, and making the
 * reader click to find out what it is would be coy.
 */
function ActionRow({ action: a, index, defaultOpen }: {
  action: AdviceAction; index: number; defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  // Only a real monetary impact gets the money colour. Prose rendered in green
  // reads as a saving that is not there.
  const monetary = /[€$£¥]|\ba year\b|\bper year\b/.test(a.impact);

  return (
    <ExpandableRow
      testId="advice-action"
      open={open} onToggle={() => setOpen((v) => !v)}
      title={
        <span className="flex items-baseline gap-2">
          <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground text-[10.5px] font-semibold text-background">
            {index + 1}
          </span>
          <WithAmounts text={a.title} />
        </span>
      }
      badges={
        <>
          <span className={cn("text-[11.5px] font-semibold first-letter:uppercase", TONE_TEXT[HORIZON_TONE[a.horizon] ?? "muted"])}>
            {a.horizon}
          </span>
          <Badge variant="outline" className="font-normal">{a.effort}</Badge>
        </>
      }
      trailing={
        <span className={cn(
          "max-w-[16rem] text-[12px] font-semibold tnum",
          monetary ? "text-[var(--pos)]" : "text-muted-foreground",
        )}>
          <WithAmounts text={a.impact} />
        </span>
      }
    >
      <p className="text-[12.5px] leading-relaxed text-muted-foreground"><WithAmounts text={a.why} /></p>
      <p className="text-[12.5px] leading-relaxed"><WithAmounts text={a.how} /></p>
    </ExpandableRow>
  );
}
